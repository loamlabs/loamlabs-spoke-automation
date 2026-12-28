// HOPE-STEEL-ADDON: the free steel HG body add-on on a non-DH Hope Pro 5 rear. Builder email and order sheet only; the order note, the subject and the stock do not change.
import './helpers/rims-assessed.mjs'; // DOUBLE-SQUARE
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runWebhook, createMock } from './helpers/webhook-harness.mjs';
import { preconfiguredOrder, preconfiguredMock, preconfiguredBuild } from './helpers/preconfigured-order.mjs';
import { hopeOrderLines, hopeSheetChecks, hopeSteelInfo, STEEL_ORPHAN } from '../_lib/order-lines.js';
import { addonLines } from '../_lib/addon-lines.js';
import { buildOrderSheet } from '../_lib/order-sheet.js';

const INDEX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'api', 'index.js');
const run = (order) => runWebhook(INDEX, 'orders/create', order, { mock: createMock(preconfiguredMock()) });
const html = (r) => r.emails.map((e) => e.html).join('\n');
const STEEL = 'Shimano HG STEEL body (Hope code ends ST), not the aluminium HG body';
const code = (c) => `Hope hub part code: ${c} (rebuilt, check against Hope's order page)`;
const LOOK = "Hope hub part code: check on Hope's order page";

const rear = (spacing, { holes = '32h', color = 'Black', title = 'Hope Pro5 Rear Hub - 6-Bolt', body = 'HG' } = {}) => ({ components: {
  rearHub: { title, vendor: 'Hope', variantTitle: `${holes} / ${color} / ${spacing}`, selectedOptions: [{ name: 'Spoke Count', value: holes }, { name: 'Color', value: color }, { name: 'Hub Spacing', value: spacing }] },
  rearComponentFreehub: { variantTitle: body } } });
const CL = 'Hope Pro5 Rear Hub - Centerlock', HF = 'Hope Pro5 Hook Flange Rear Hub - Centerlock';

test('codes: SA without the add-on, ST with it; 6-bolt and Centre Lock; 148, 150, 157 SuperBoost', () => {
  for (const [r, stem] of [[rear('12x148mm (Boost)'), 'RHP532N148'], [rear('12x150mm', { holes: '36h', color: 'Purple' }), 'RHP536PU150'],
    [rear('12x157mm (SuperBoost)', { holes: '28h', color: 'Smoke' }), 'RHP528K157SB'], [rear('12x148mm (Boost)', { holes: '24h', title: CL, color: 'Red' }), 'RHP5CL24R148']]) {
    assert.deepEqual(hopeOrderLines(r, 'rear'), [code(`${stem}SA`)]);
    assert.deepEqual(hopeOrderLines(r, 'rear', true), [code(`${stem}ST`)]);
  }
});

test('a code Hope does not list is never printed; HG-R, XD and other makers get no line', () => {
  for (const r of [rear('12x142mm'), rear('10x135mm QR'), rear('12x150mm', { holes: '28h' }), rear('12x148mm (Boost)', { title: HF }), rear('12x150mm', { title: CL }), rear('12x148mm (DH)', { holes: '28h' })]) assert.deepEqual(hopeOrderLines(r, 'rear', true), [LOOK]);
  assert.deepEqual(hopeOrderLines(rear('12x148mm (Boost)', { title: HF, holes: '28h' }), 'rear'), [code('RHP5CLHF28N148SA')]);
  const other = rear('12x148mm (Boost)'); other.components.rearHub.vendor = 'Test Brand';
  for (const r of [rear('12x142mm', { body: 'HG-R' }), rear('12x148mm (Boost)', { body: 'XD' }), other]) assert.deepEqual(hopeOrderLines(r, 'rear', true), []);
});

const hopeBuild = (spacing = '12x148mm (Boost)') => {
  const b = preconfiguredBuild();
  Object.assign(b.components.rearHub, rear(spacing).components.rearHub);
  b.components.rearComponentFreehub = { variantId: 'gid://shopify/ProductVariant/9199', title: 'Hope Pro5 Aluminum Freehub', variantTitle: 'HG', price: 0 };
  return b;
};
const steelLine = (buildId = '900001', extra = []) => ({ id: 15101, title: 'Hope Pro 5 Steel HG Freehub Body (Free Upgrade)', variant_title: null, quantity: 1, price: '0.00',
  properties: [{ name: '_parent_build_id', value: `${buildId}-ACC` }, { name: '_category', value: 'Freehub Body' }, ...extra] });
const order = (build, ...lines) => { const o = preconfiguredOrder({ rule: null, build }); o.line_items.push(...lines); return o; };
const count = (s, t) => s.split(t).length - 1;

test('webhook with the add-on: STEEL body and ST code once, not repeated as an add-on; note, subject and stock unchanged', async () => {
  const r = await run(order(hopeBuild(), steelLine('900001', [{ name: '_AttachedTo', value: 'Rear hub Add-on' }])));
  const plain = await run(order(hopeBuild()));
  const h = html(r), p = html(plain);
  assert.ok(h.includes(`<tr><td>Freehub body</td><td>${STEEL}</td></tr>`)); assert.ok(h.includes('RHP532N148ST'));
  assert.equal(h.includes('Steel HG Freehub Body (Free Upgrade)'), false); assert.equal(h.includes(STEEL_ORPHAN), false);
  assert.ok(p.includes('<tr><td>Freehub body</td><td>Shimano HG</td></tr>')); assert.ok(p.includes('RHP532N148SA')); assert.equal(/STEEL|148ST/.test(p), false);
  assert.equal(r.note, plain.note.replace('Freehub body: Shimano HG\n', 'Freehub body: Shimano HG steel\n')); assert.notEqual(r.note, plain.note); assert.equal(/RHP5/.test(r.note), false);
  assert.equal(r.emails[0].subject, plain.emails[0].subject); assert.deepEqual(r.inventoryAdjustments, plain.inventoryAdjustments);
});

test('add-on with no matching Hope HG rear: red line in email and sheet, subject unchanged', async () => {
  const r = await run(order(preconfiguredBuild(), steelLine())), plain = await run(order(preconfiguredBuild()));
  assert.equal(count(html(r), STEEL_ORPHAN), 1); assert.equal(r.emails[0].subject, plain.emails[0].subject); assert.equal(r.note, plain.note);
  assert.deepEqual(buildOrderSheet({ orderData: order(preconfiguredBuild(), steelLine()), env: {} }).orderChecks, [STEEL_ORPHAN]);
  assert.deepEqual(hopeSteelInfo(order(hopeBuild(), steelLine('555'))).orphan, [STEEL_ORPHAN]); // another build's id
});

test('two wheel builds: each matches its own add-on line; the second build gets its own lines', () => {
  const o = order(hopeBuild(), steelLine('900002'));
  const second = structuredClone(o.line_items[0]);
  second.properties.find((x) => x.name === '_BuildID').value = '900002';
  o.line_items.push(second);
  const info = hopeSteelInfo(o);
  assert.deepEqual(info, { steel: false, orphan: [], extra: [`Wheel build 2, rear hub: Freehub body: ${STEEL}`, `Wheel build 2, rear hub: ${code('RHP532N148ST')}`] });
  assert.deepEqual(hopeSheetChecks(hopeBuild(), o), ['Rear hub: Freehub body: Shimano HG', `Rear hub: ${code('RHP532N148SA')}`, ...info.extra]);
});

test('a front-only build never matches the add-on', () => {
  const b = preconfiguredBuild(); b.buildType = 'Front'; delete b.components.rearHub; delete b.components.rearComponentFreehub;
  assert.deepEqual(hopeSteelInfo(order(b, steelLine())).orphan, [STEEL_ORPHAN]);
});

test('steel body with no wheel build at all: one short internal email', async () => {
  const o = order(hopeBuild(), steelLine()); o.line_items.shift();
  const r = await run(o);
  assert.equal(r.emails.length, 1); assert.ok(html(r).includes(STEEL_ORPHAN)); assert.ok(r.emails[0].subject.startsWith('ACTION REQUIRED: '));
});

test('the steel line is never listed with the other add-ons; its handle marker also counts', () => {
  assert.deepEqual(addonLines(order(hopeBuild(), steelLine('900001', [{ name: '_AttachedTo', value: 'Rear hub Add-on' }]))), []);
  const renamed = { ...steelLine('900001', [{ name: '_product_handle', value: 'hope-pro5-steel-hg-freehub-body' }]), title: 'Renamed' };
  assert.equal(hopeSteelInfo(order(hopeBuild(), renamed)).steel, true);
});

// STEEL-STEP3: the Step 3 hub add-on line carries no _parent_build_id, only the build id, the wheel and _AttachedTo "Hub Add-on".
const step3Line = (buildId = '900001', wheel = 'Rear') => ({ id: 15102, title: 'Hope Pro 5 Steel HG Freehub Body (Free Upgrade)', variant_title: null, quantity: 1, price: '0.00',
  properties: [{ name: '_BuildID', value: buildId }, { name: '_bundle_id', value: buildId }, { name: 'Wheel', value: wheel }, { name: '_AttachedTo', value: 'Hub Add-on' }] });

test('Step 3 add-on line: steel body on the rear hub in email, sheet and note; no orphan, not listed as another add-on', async () => {
  const o = order(hopeBuild(), step3Line()), r = await run(o), plain = await run(order(hopeBuild())), h = html(r);
  assert.ok(h.includes(`<tr><td>Freehub body</td><td>${STEEL}</td></tr>`)); assert.ok(h.includes('RHP532N148ST'));
  assert.equal(h.includes(STEEL_ORPHAN), false); assert.equal(h.includes('Add-ons to order'), false); assert.equal(h.includes('148SA'), false);
  assert.ok(r.note.includes('Freehub body: Shimano HG steel\n'));
  assert.equal(r.note, plain.note.replace('Freehub body: Shimano HG\n', 'Freehub body: Shimano HG steel\n'));
  assert.equal(r.emails.length, plain.emails.length); assert.equal(r.emails[0].subject, plain.emails[0].subject); assert.deepEqual(r.inventoryAdjustments, plain.inventoryAdjustments);
  assert.deepEqual(buildOrderSheet({ orderData: o, env: {} }).orderChecks, [`Rear hub: Freehub body: ${STEEL}`, `Rear hub: ${code('RHP532N148ST')}`]);
  assert.deepEqual(addonLines(o), []);
});

test('Step 3 add-on line of another build, or on a front wheel, is still flagged', () => {
  for (const line of [step3Line('555'), step3Line('900001', 'Front')]) assert.deepEqual(hopeSteelInfo(order(hopeBuild(), line)).orphan, [STEEL_ORPHAN]);
});

// Stand-alone product page: a Hope Pro 5 rear hub bought on its own with the free steel body as a linked add-on.
const loneHubLine = (title = 'Hope Pro5 Rear Hub - 6-Bolt', buildId = 'solo1') => ({ id: 15103, title, vendor: 'Hope', variant_title: '32h / Black / 12x148mm (Boost)', quantity: 1, price: '300.00',
  properties: [{ name: '_BuildID', value: buildId }] });

test('hub only, no wheel build: no steel email and no orphan', async () => {
  for (const line of [step3Line('solo1'), step3Line('solo1', ''), steelLine('solo1')]) {
    const o = order(hopeBuild(), loneHubLine(), line); o.line_items.shift();
    assert.deepEqual(hopeSteelInfo(o).orphan, []);
    assert.equal((await run(o)).emails.length, 0);
  }
});

test('hub only: another maker, an RS4 hub or a bearing kit does not silence the alarm', () => {
  for (const title of ['Test Rear Hub', 'Hope RS4 Rear Hub - Centerlock', 'Hope Pro 5 Rear Ceramic Bearing Upgrade, Hub Body']) {
    const o = order(hopeBuild(), loneHubLine(title), step3Line('solo1')); o.line_items.shift();
    assert.deepEqual(hopeSteelInfo(o).orphan, [STEEL_ORPHAN]);
  }
});

test('wheel build plus a separate Hope rear hub with a steel body: no orphan; the build keeps its own body', async () => {
  const o = order(hopeBuild(), loneHubLine(), step3Line('solo1'));
  const info = hopeSteelInfo(o);
  assert.deepEqual([info.steel, info.orphan], [false, []]);
  const h = html(await run(o));
  assert.equal(h.includes(STEEL_ORPHAN), false); assert.ok(h.includes('RHP532N148SA'));
});

test('wheel build that cannot take the steel body still flags it, separate hub or not; the build\'s own hub line is not a separate hub', () => {
  assert.deepEqual(hopeSteelInfo(order(preconfiguredBuild(), loneHubLine(), step3Line('900001'))).orphan, [STEEL_ORPHAN]);
  assert.deepEqual(hopeSteelInfo(order(preconfiguredBuild(), loneHubLine('Hope Pro5 Rear Hub - 6-Bolt', '900001'), step3Line('555'))).orphan, [STEEL_ORPHAN]);
});
