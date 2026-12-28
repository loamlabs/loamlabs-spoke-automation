// DOUBLE-SQUARE: "do not use double square nipples" on orders. Mock orders only; Shopify and Resend are mocked. This file does NOT import helpers/rims-assessed.mjs (the real rule).
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runWebhook, createMock } from './helpers/webhook-harness.mjs';
import { preconfiguredOrder, preconfiguredMock, preconfiguredBuild, preconfiguredMetafields, PRE } from './helpers/preconfigured-order.mjs';
import { doubleSquareInfo, DOUBLE_SQUARE_NIPPLE_HEIGHT_MM, DOUBLE_SQUARE_MARGIN_MM, DOUBLE_SQUARE_UNKNOWN_CHECK_BELOW_TOTAL_MM, tagDoubleSquare, addDoubleSquareBanner } from '../_lib/double-square.js';
import { buildOrderSheet } from '../_lib/order-sheet.js';

const INDEX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'api', 'index.js');
const SUBJECT = 'Spoke Calculation Complete for Order #90301';

// front / rear = { inner, total, override, washer, policy } of the store rim product
function metafields(front = {}, rear = {}) {
  const mf = preconfiguredMetafields();
  for (const [id, r] of [[PRE.frontRim, front], [PRE.rearRim, rear]]) {
    mf[id] = { ...mf[id], nipple_washer_thickness: r.washer || '0.0', rim_washer_policy: r.policy || 'Not Compatible',
      ...(r.override === undefined ? {} : { double_square_override: r.override }), ...(r.inner === undefined ? {} : { rim_inner_depth_mm: r.inner }), ...(r.total === undefined ? {} : { rim_depth_mm: r.total }) };
  }
  return mf;
}
function mockOrder({ front, rear, build = preconfiguredBuild(), extraLines = [] } = {}) {
  const order = preconfiguredOrder({ build }); order.line_items.push(...extraLines);
  return { order, mock: preconfiguredMock(metafields(front, rear)), data: new Map(Object.entries(metafields(front, rear))) };
}
const ownBuild = (extra = {}) => {
  const b = preconfiguredBuild();
  b.components.frontRim = { ...b.components.frontRim, title: 'Your Own Rim', vendor: 'Your Own Component', ...extra };
  b.customerSupplied.front.rim = true;
  return b;
};
const ownLine = (props = []) => ({ id: 15200, title: 'Your Own Rim', variant_title: '700c / 24h', quantity: 1, price: '1.00', properties: [{ name: '_BuildID', value: '900001' }, { name: 'Wheel', value: 'Front' }, ...props] });

async function run(o) {
  const tagged = [];
  const mock = createMock(o.mock), inner = mock.fetch;
  mock.fetch = async (url, init) => {
    if (String(init && init.body).includes('doubleSquareTag')) { tagged.push(JSON.parse(init.body).variables); return { ok: true, status: 200, json: async () => ({ data: { tagsAdd: { userErrors: [] } } }), text: async () => '' }; }
    return inner(url, init);
  };
  const r = await runWebhook(INDEX, 'orders/create', o.order, { mock });
  assert.equal(r.status, 200);
  assert.equal(r.emails.length, 1, 'one internal email, no customer email');
  return { ...r, tagged, subject: r.emails[0].subject, html: r.emails[0].html };
}
const show = (name, info, subject) => { if (process.env.SHOW_DOUBLE_SQUARE) console.log(`\n== ${name}\nsubject: ${subject}\ntags: ${info ? info.tags.join(', ') : '(none)'}\n${info ? info.lines.join('\n') : '(no banner)'}`); };

async function expect(name, o, { lines, prefix, tags }) {
  const info = doubleSquareInfo(o.order, o.data);
  assert.deepEqual(info ? info.lines : [], lines);
  const r = await run(o);
  show(name, info, r.subject);
  assert.equal(r.subject.replace('ACTION REQUIRED: ', ''), prefix + SUBJECT);
  assert.ok(r.subject.startsWith(prefix));
  assert.deepEqual(r.tagged, tags.length ? [{ id: o.order.admin_graphql_api_id, tags }] : []);
  for (const line of lines) assert.ok(r.html.includes(line.replace(/&/g, '&amp;')), line);
  if (lines.length) assert.match(r.html.slice(r.html.indexOf('<div class="container">')), /^<div class="container"><div style="[^"]*"><p style="[^"]*"><strong>(DO NOT USE|CHECK before|Front wheel:)/, 'the banner is the first thing in the email');
  else assert.equal(/double square/i.test(r.html), false);
  assert.equal(/double.square/i.test(r.note), false, 'never the order note (the customer reads it)');
  assert.deepEqual(buildOrderSheet({ orderData: o.order, componentData: o.data, env: {} }).orderChecks.filter((t) => /double square/i.test(t)), lines);
  return r;
}

const SHALLOW = { inner: '7.0' }, GOOD = { inner: '14.0' };
const F = 'Test Rim 40 GR 700c Carbon Rim', R = 'Test Rim 44 GR 700c Carbon Rim';
const noLine = (w, title, inner = '7 mm', need = '8 mm', washer = '0 mm') => `DO NOT USE DOUBLE SQUARE NIPPLES: ${w} rim ${title}: room inside the rim is ${inner}, double square needs ${need} (8 mm nipple + ${washer} washer).`;
const checkLine = (who, reason) => `CHECK before using double square nipples: ${who} (${reason}). Test one nipple first.`;
const OWN_UNKNOWN = 'Front wheel: OWN RIM: inner depth unknown. Measure before using double square nipples.';
const NO = { prefix: '[NO DOUBLE SQUARE] ', tags: ['no-double-square'] }, CHECK = { prefix: '[CHECK DOUBLE SQUARE] ', tags: ['check-double-square'] }, NONE = { prefix: '', tags: [] };

test('the three numbers are in one place', () => assert.deepEqual([DOUBLE_SQUARE_NIPPLE_HEIGHT_MM, DOUBLE_SQUARE_MARGIN_MM, DOUBLE_SQUARE_UNKNOWN_CHECK_BELOW_TOTAL_MM], [8, 2, 22]));

test('NO front and rear', () => expect('NO front and rear', mockOrder({ front: SHALLOW, rear: SHALLOW }), { lines: [noLine('Front', F), noLine('Rear', R)], ...NO }));

test('NO rear only', () => expect('NO rear only', mockOrder({ front: GOOD, rear: SHALLOW }), { lines: [noLine('Rear', R)], ...NO }));

test('CHECK (tight)', () => expect('CHECK tight', mockOrder({ front: { inner: '9.5' }, rear: GOOD }), { lines: [checkLine(`Front rim ${F}`, 'tight, 1.5 mm spare')], ...CHECK }));

test('CHECK (inner depth blank)', () => expect('CHECK blank', mockOrder({ front: GOOD, rear: {} }), { lines: [checkLine(`Rear rim ${R}`, 'inner depth not on file')], ...CHECK }));

test('inner blank, total height 18 mm: still CHECK', () => expect('CHECK blank, total 18', mockOrder({ front: GOOD, rear: { total: '18.0' } }), { lines: [checkLine(`Rear rim ${R}`, 'inner depth not on file')], ...CHECK }));

test('inner blank, total height 22 mm or more: no alert', () => expect('blank, total 22 and 30', mockOrder({ front: { total: '22' }, rear: { total: '30.0' } }), { lines: [], ...NONE }));

test('a measured inner depth wins over a deep total height; override beats a blank', () => {
  const lines = (front, rear) => { const o = mockOrder({ front, rear }); return doubleSquareInfo(o.order, o.data).lines; };
  assert.deepEqual(lines({ inner: '7', total: '40' }, GOOD), [noLine('Front', F)]);
  assert.deepEqual(lines({ total: '40', override: 'NO' }, GOOD), [`DO NOT USE DOUBLE SQUARE NIPPLES: Front rim ${F}: this rim is marked NO in the store.`]);
});

test('override NO beats a deep inner depth', () => expect('override NO', mockOrder({ front: { ...GOOD, override: 'NO' }, rear: GOOD }),
  { lines: [`DO NOT USE DOUBLE SQUARE NIPPLES: Front rim ${F}: this rim is marked NO in the store.`], ...NO }));

test('override OK silences a shallow and a blank rim', () => expect('override OK', mockOrder({ front: { ...SHALLOW, override: 'OK' }, rear: { override: 'ok' } }), { lines: [], ...NONE }));

test('OK: no banner, no prefix, no tag (10 mm with no washer is the OK line)', () => expect('OK', mockOrder({ front: { inner: '10.0' }, rear: GOOD }), { lines: [], ...NONE }));

test('washer rim: the washer is added to the need', () => expect('washer rim', mockOrder({ front: { inner: '8.4', washer: '0.6', policy: 'Mandatory' }, rear: { inner: '10.4', washer: '0.6', policy: 'Optional' } }),
  { lines: [noLine('Front', F, '8.4 mm', '8.6 mm', '0.6 mm'), checkLine(`Rear rim ${R}`, 'tight, 1.8 mm spare')], prefix: NO.prefix, tags: ['no-double-square', 'check-double-square'] }));

test('a washer value on a rim that takes no washers is not added', () => {
  const o = mockOrder({ front: { inner: '10.0', washer: '0.6', policy: 'Not Compatible' }, rear: GOOD });
  assert.equal(doubleSquareInfo(o.order, o.data), null);
});

test('own rim as orders carry it today (nothing about depth)', () => expect('own rim', mockOrder({ build: ownBuild(), extraLines: [ownLine()], rear: GOOD }), { lines: [OWN_UNKNOWN], ...CHECK }));

test('own rim: a total rim height is never treated as inner depth', () => {
  const o = mockOrder({ build: ownBuild(), extraLines: [ownLine([{ name: 'Rim depth (mm)', value: '30' }])], rear: GOOD });
  assert.deepEqual(doubleSquareInfo(o.order, o.data).lines, [`${OWN_UNKNOWN} (The order gives a total rim height of 30 mm, which is not the inner depth.)`]);
});

test('own rim with an inner depth box filled: the same rule applies', () => {
  const info = (props) => { const o = mockOrder({ build: ownBuild(), extraLines: [ownLine(props)], rear: GOOD }); return doubleSquareInfo(o.order, o.data); };
  assert.equal(info([{ name: 'Inner depth (mm)', value: '12' }]), null);
  assert.deepEqual(info([{ name: 'Inner depth (mm)', value: '8.5' }, { name: 'Washer thickness (mm)', value: '1' }]).lines,
    ["DO NOT USE DOUBLE SQUARE NIPPLES: Front rim (customer's own): room inside the rim is 8.5 mm, double square needs 9 mm (8 mm nipple + 1 mm washer)."]);
});

test('no rims at all, and a single front wheel', () => {
  show('no rims', null, SUBJECT);
  assert.equal(doubleSquareInfo({ line_items: [{ title: 'Sapim spokes', quantity: 4, properties: [] }] }, new Map()), null);
  const b = preconfiguredBuild(); b.buildType = 'Front';
  const o = mockOrder({ build: b, front: GOOD, rear: SHALLOW });
  assert.equal(doubleSquareInfo(o.order, o.data), null, 'a rear rim left over in a front-only build is not read');
});

test('the tag failing does not stop anything', async () => {
  const info = { tags: ['no-double-square'] }, order = { admin_graphql_api_id: 'gid://shopify/Order/1' };
  assert.equal(await tagDoubleSquare(order, info, async () => { throw new Error('down'); }), false);
  assert.equal(await tagDoubleSquare(order, info, async () => ({ tagsAdd: { userErrors: [{ message: 'no' }] } })), false);
  assert.equal(await tagDoubleSquare(order, info, async () => ({ tagsAdd: { userErrors: [] } })), true);
});

test('a rim title is escaped in the banner', () => {
  assert.ok(addDoubleSquareBanner('<div class="container"></div>', { status: 'NO', lines: ['<b> $& rim'] }).includes('&lt;b&gt; $&amp; rim'));
});
