// DOUBLE-SQUARE: "do not use double square nipples" on orders. Mock orders only; Shopify and Resend are mocked. This file does NOT import helpers/rims-assessed.mjs (the real rule).
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runWebhook, createMock } from './helpers/webhook-harness.mjs';
import { preconfiguredOrder, preconfiguredMock, preconfiguredBuild, preconfiguredMetafields, PRE } from './helpers/preconfigured-order.mjs';
import { doubleSquareInfo, DOUBLE_SQUARE_MIN_DEPTH_MM, tagDoubleSquare, addDoubleSquareBanner } from '../_lib/double-square.js';
import { buildOrderSheet } from '../_lib/order-sheet.js';

const INDEX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'api', 'index.js');
const SUBJECT = 'Spoke Calculation Complete for Order #90301';

// front / rear = { status, depth, washer, policy } of the store rim product
function metafields(front = {}, rear = {}) {
  const mf = preconfiguredMetafields();
  for (const [id, r] of [[PRE.frontRim, front], [PRE.rearRim, rear]]) {
    mf[id] = { ...mf[id], nipple_washer_thickness: r.washer || '0.0', rim_washer_policy: r.policy || 'Not Compatible',
      ...(r.status === undefined ? {} : { double_square_status: r.status }), ...(r.depth === undefined ? {} : { rim_depth_mm: r.depth }) };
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

const DUALLY = { status: 'NO', depth: '18.0' };
const noLine = (w, title, depth = '18 mm', min = '21 mm') => `DO NOT USE DOUBLE SQUARE NIPPLES on this build: ${w} rim ${title} is too shallow (${depth}; double square needs ${min} or more with this rim's washers).`;
const F = 'Test Rim 40 GR 700c Carbon Rim', R = 'Test Rim 44 GR 700c Carbon Rim';

test('the number is in one place', () => assert.equal(DOUBLE_SQUARE_MIN_DEPTH_MM, 21));

test('NO front and rear (Dually-like)', () => expect('NO front and rear', mockOrder({ front: DUALLY, rear: DUALLY }),
  { lines: [noLine('Front', F), noLine('Rear', R)], prefix: '[NO DOUBLE SQUARE] ', tags: ['no-double-square'] }));

test('NO rear only', () => expect('NO rear only', mockOrder({ front: { status: 'OK', depth: '30' }, rear: DUALLY }),
  { lines: [noLine('Rear', R)], prefix: '[NO DOUBLE SQUARE] ', tags: ['no-double-square'] }));

test('the washer thickness lowers the depth needed', () => expect('NO with washers', mockOrder({ front: { status: 'NO', depth: '17.0', washer: '0.6', policy: 'Mandatory' }, rear: { status: 'OK' } }),
  { lines: [noLine('Front', F, '17 mm', '20.4 mm')], prefix: '[NO DOUBLE SQUARE] ', tags: ['no-double-square'] }));

test('CHECK', () => expect('CHECK', mockOrder({ front: { status: 'CHECK', depth: '20' }, rear: { status: 'OK' } }),
  { lines: [`CHECK before using double square nipples: Front rim ${F} (20 mm) is close to the limit. Test one nipple first.`], prefix: '[CHECK DOUBLE SQUARE] ', tags: ['check-double-square'] }));

test('blank = not assessed', () => expect('blank', mockOrder({ front: { status: 'OK' }, rear: {} }),
  { lines: [`CHECK before using double square nipples: Rear rim ${R}: rim not assessed for double square yet.`], prefix: '[CHECK DOUBLE SQUARE] ', tags: ['check-double-square'] }));

test('OK: no banner, no prefix, no tag', () => expect('OK', mockOrder({ front: { status: 'OK', depth: '30' }, rear: { status: 'ok' } }), { lines: [], prefix: '', tags: [] }));

test('NO and CHECK together: NO first, its prefix, both tags', () => expect('mixed NO + CHECK', mockOrder({ front: { status: 'CHECK', depth: '20' }, rear: DUALLY }),
  { lines: [noLine('Rear', R), `CHECK before using double square nipples: Front rim ${F} (20 mm) is close to the limit. Test one nipple first.`], prefix: '[NO DOUBLE SQUARE] ', tags: ['no-double-square', 'check-double-square'] }));

test('a rim marked NO that is deep enough on paper does not claim it is too shallow', () => {
  const o = mockOrder({ front: { status: 'NO', depth: '22' }, rear: { status: 'OK' } });
  assert.deepEqual(doubleSquareInfo(o.order, o.data).lines, [`DO NOT USE DOUBLE SQUARE NIPPLES on this build: Front rim ${F} is marked NO for double square (22 mm).`]);
});

test('own rim without depth (what orders carry today)', () => expect('own rim, no depth', mockOrder({ build: ownBuild(), extraLines: [ownLine()], rear: { status: 'OK' } }),
  { lines: ['Front wheel: OWN RIM: depth unknown. Measure before using double square nipples.'], prefix: '[CHECK DOUBLE SQUARE] ', tags: ['check-double-square'] }));

test('own rim with a shallow depth', () => expect('own rim, 18 mm', mockOrder({ build: ownBuild(), extraLines: [ownLine([{ name: 'Rim depth (mm)', value: '18' }])], rear: { status: 'OK' } }),
  { lines: ["DO NOT USE DOUBLE SQUARE NIPPLES on this build: Front rim (customer's own) is too shallow (18 mm; double square needs 21 mm or more)."], prefix: '[NO DOUBLE SQUARE] ', tags: ['no-double-square'] }));

test('own rim deep enough, with and without washer thickness', () => {
  for (const props of [[{ name: 'Rim depth (mm)', value: '21' }], [{ name: 'Rim depth (mm)', value: '20' }, { name: 'Washer thickness (mm)', value: '1' }]]) {
    const o = mockOrder({ build: ownBuild(), extraLines: [ownLine(props)], rear: { status: 'OK' } });
    assert.equal(doubleSquareInfo(o.order, o.data), null);
  }
});

test('no rims at all, and a single front wheel', () => {
  assert.equal(doubleSquareInfo({ line_items: [{ title: 'Sapim spokes', quantity: 4, properties: [] }] }, new Map()), null);
  const b = preconfiguredBuild(); b.buildType = 'Front';
  const o = mockOrder({ build: b, front: { status: 'OK' }, rear: DUALLY });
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
