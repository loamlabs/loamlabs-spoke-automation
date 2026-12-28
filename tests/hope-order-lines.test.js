// HOPE-ORDER-LINES: the Hope DH steel body and the Hook Flange front spacer kit, in the builder email and the order sheet only. The order note (customer-read) does not change.
import './helpers/rims-assessed.mjs'; // DOUBLE-SQUARE
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runWebhook, createMock } from './helpers/webhook-harness.mjs';
import { preconfiguredOrder, preconfiguredMock, preconfiguredBuild } from './helpers/preconfigured-order.mjs';
import { hopeDhOrder, hopeOrderLines, hopeSheetChecks } from '../_lib/order-lines.js';
import { buildOrderSheet } from '../_lib/order-sheet.js';

const INDEX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'api', 'index.js');
const run = (order) => runWebhook(INDEX, 'orders/create', order, { mock: createMock(preconfiguredMock()) });
const html = (r) => r.emails.map((e) => e.html).join('\n');

const hub = (title, holes, color, spacing, vendor = 'Hope') => ({ title, vendor, variantTitle: `${holes} / ${color} / ${spacing}`,
  selectedOptions: [{ name: 'Spoke Count', value: holes }, { name: 'Color', value: color }, { name: 'Hub Spacing', value: spacing }] });
const rear = (spacing, body, extra = {}) => ({ components: { rearHub: { ...hub('Hope Pro5 Rear Hub - 6-Bolt', '32h', 'Black', spacing), ...extra }, rearComponentFreehub: { variantTitle: body } } });
const front = (spacing, title = 'Hope Pro5 Hook Flange Front Hub - Centerlock') => ({ components: { frontHub: hub(title, '28h', 'Black', spacing) } });
const STEEL = 'Shimano HG STEEL body (Hope code ends ST), not the aluminium HG body';
const KIT = 'Order the Hook Flange front hub PLUS the 15mm spacer kit HUB489';
const code = (c) => `Hope hub part code: ${c} (rebuilt, check against Hope's order page)`;

test('DH + HG is the steel body with the rebuilt code; DH + XD stays XD; DH 150 and 157', () => {
  assert.deepEqual(hopeDhOrder(rear('12x148mm (DH)', 'HG')), { freehub: STEEL, code: 'RHP5DH32N148ST' });
  assert.deepEqual(hopeDhOrder(rear('12x150mm (DH)', 'XD')), { freehub: 'XD (code ends XD)', code: 'RHP5DH32N150XD' });
  assert.deepEqual(hopeDhOrder(rear('12x157mm (DH)', 'XD')), { freehub: 'XD (code ends XD)', code: 'RHP5DH32N157XD' });
  assert.deepEqual(hopeOrderLines(rear('12x148mm (DH)', 'HG'), 'rear'), [code('RHP5DH32N148ST')]);
});

test('no change: non-DH Pro 5, another maker, a missing option, an empty recipe; no code for holes Hope does not sell', () => {
  for (const r of [rear('12x148mm (Boost)', 'XD'), rear('12x148mm (DH)', 'HG', { vendor: 'Test Brand' }), rear('12x148mm (DH)', 'MS'), rear('', 'HG'), rear('12x148mm (DH)', ''),
    { components: { rearHub: { vendor: 'Hope' } } }, {}, null]) {
    assert.equal(hopeDhOrder(r), null); assert.deepEqual(hopeOrderLines(r, 'rear'), []); assert.deepEqual(hopeOrderLines(r, 'front'), []);
  }
  const noColor = rear('12x148mm (DH)', 'HG', { selectedOptions: [], variantTitle: '32h / 12x148mm (DH)' });
  assert.deepEqual(hopeDhOrder(noColor), { freehub: STEEL, code: null });
  assert.equal(hopeDhOrder(rear('12x148mm (DH)', 'HG', { selectedOptions: [], variantTitle: '28h / Black / 12x148mm (DH)' })).code, null);
});

test('Hook Flange front: 15mm axle adds the HUB489 line, 12mm axle adds nothing, other fronts add nothing', () => {
  for (const s of ['15x110mm', '15x100mm']) assert.deepEqual(hopeOrderLines(front(s), 'front'), [KIT], s);
  for (const s of ['12x110mm', '12x100mm']) assert.deepEqual(hopeOrderLines(front(s), 'front'), [], s);
  assert.deepEqual(hopeOrderLines(front('15x110mm', 'Hope Pro5 Front Hub - Centerlock'), 'front'), []);
  const titleOnly = { components: { frontHub: { vendor: 'Hope', title: 'Hope Pro5 Hook Flange Front Hub - Centerlock - 15x110mm', variantTitle: '28h / Black' } } };
  assert.deepEqual(hopeOrderLines(titleOnly, 'front'), [KIT]);
});

const hopeBuild = () => {
  const b = preconfiguredBuild();
  Object.assign(b.components.frontHub, hub('Hope Pro5 Hook Flange Front Hub - Centerlock', '24h', 'Black', '15x110mm'));
  Object.assign(b.components.rearHub, hub('Hope Pro5 Rear Hub - 6-Bolt', '32h', 'Black', '12x148mm (DH)'));
  b.components.rearComponentFreehub = { variantId: 'gid://shopify/ProductVariant/9199', title: 'Hope Pro5 Aluminum Freehub', variantTitle: 'HG', price: 0 };
  return b;
};

test('webhook: the email carries the steel body, the code and the kit; the order note and the stock are unchanged', async () => {
  const r = await run(preconfiguredOrder({ rule: null, build: hopeBuild() }));
  const other = hopeBuild(); other.components.frontHub.vendor = 'Test Brand'; other.components.rearHub.vendor = 'Test Brand';
  const plain = await run(preconfiguredOrder({ rule: null, build: other }));
  const h = html(r);
  assert.ok(h.includes(`<tr><td>Freehub body</td><td>${STEEL}</td></tr>`));
  assert.ok(h.includes(`<strong>${KIT}</strong>`)); assert.ok(h.includes('RHP5DH32N148ST'));
  assert.equal(/STEEL|HUB489|RHP5/.test(r.note), false); assert.ok(r.note.includes('  Freehub body: Shimano HG\n'));
  assert.equal(r.note, plain.note); assert.deepEqual(r.inventoryAdjustments, plain.inventoryAdjustments); assert.equal(r.emails[0].subject, plain.emails[0].subject);
  assert.equal(/STEEL|HUB489|RHP5/.test(html(plain)), false);
});

test('order sheet: the same text in orderChecks, and nothing for a non-Hope build', () => {
  const sheet = buildOrderSheet({ orderData: preconfiguredOrder({ rule: null, build: hopeBuild() }), env: {} });
  assert.deepEqual(sheet.orderChecks, [`Front hub: ${KIT}`, `Rear hub: Freehub body: ${STEEL}`, `Rear hub: ${code('RHP5DH32N148ST')}`]);
  assert.deepEqual(hopeSheetChecks(hopeBuild()), sheet.orderChecks);
  assert.deepEqual(buildOrderSheet({ orderData: preconfiguredOrder({ rule: null }), env: {} }).orderChecks, []);
});
