// STEEL-SWAP: the builder now sends ONE freehub line "Hope Pro5 Steel Freehub" (no aluminum line, no old add-on line). _build still lists the steel add-on in selectedOptionalAddons and sets steelSwap.
import './helpers/rims-assessed.mjs'; // DOUBLE-SQUARE
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runWebhook, createMock } from './helpers/webhook-harness.mjs';
import { preconfiguredOrder, preconfiguredMock, preconfiguredBuild } from './helpers/preconfigured-order.mjs';
import { hopeSteelInfo, STEEL_ORPHAN } from '../_lib/order-lines.js';
import { addonLines } from '../_lib/addon-lines.js';
import { buildOrderSheet } from '../_lib/order-sheet.js';

const INDEX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'api', 'index.js');
const run = (order) => runWebhook(INDEX, 'orders/create', order, { mock: createMock(preconfiguredMock()) });
const STEEL = 'Shimano HG STEEL body (Hope code ends ST), not the aluminium HG body';
const count = (s, t) => s.split(t).length - 1;
const BUILD_PROPS = [{ name: '_BuildID', value: '900001' }, { name: '_bundle_id', value: '900001' }, { name: 'Wheel', value: 'Rear' }];

const build = (hubTitle, { swapped = true, spacing = '12x148mm (Boost)', productId = 'gid://shopify/Product/15610273857843' } = {}) => {
  const b = preconfiguredBuild();
  Object.assign(b.components.rearHub, { title: hubTitle, vendor: 'Hope', variantTitle: `32h / Black / ${spacing}`, selectedOptions: [{ name: 'Spoke Count', value: '32h' }, { name: 'Color', value: 'Black' }, { name: 'Hub Spacing', value: spacing }] });
  b.components.rearComponentFreehub = swapped
    ? { variantId: 'gid://shopify/ProductVariant/68609625882931', productId, title: 'Hope Pro5 Steel Freehub', variantTitle: 'HG', name: 'Hope Pro5 Steel Freehub - HG', price: '0.0', steelSwap: true }
    : { variantId: 'gid://shopify/ProductVariant/51752442495283', productId: 'gid://shopify/Product/9716000000000', title: 'Hope Pro5 Aluminum Freehub', variantTitle: 'HG', price: '0.0' };
  if (swapped) b.selectedOptionalAddons = { 'Rear-Hub-steel': { addonProductHandle: 'hope-pro-5-steel-hg-freehub-body', addonVariantId: 'gid://shopify/ProductVariant/68484782752051', baseComponentPosition: 'Rear', baseComponentType: 'Hub' } };
  return b;
};
const order = (b) => {
  const o = preconfiguredOrder({ rule: null, build: b }), c = b.components.rearComponentFreehub;
  o.line_items.push({ id: 15201, title: c.title, variant_title: c.variantTitle, quantity: 1, price: '0.00', properties: [...BUILD_PROPS, { name: 'Component', value: 'Freehub' }] });
  return o;
};

for (const [hubTitle, stem] of [['Hope Pro5 Rear Hub - 6-Bolt', 'RHP532N148'], ['Hope Pro5 Rear Hub - Centerlock', 'RHP5CL32N148']]) {
  test(`steel swap on ${hubTitle}: STEEL once, ST code, no alarm, no add-on; stock and subject as the aluminum order`, async () => {
    const o = order(build(hubTitle)), r = await run(o), plain = await run(order(build(hubTitle, { swapped: false }))), h = r.emails.map((e) => e.html).join('\n');
    assert.equal(count(h, `<tr><td>Freehub body</td><td>${STEEL}</td></tr>`), 1); assert.equal(count(h, STEEL), 1);
    assert.equal(count(h, `${stem}ST`), 1); assert.equal(h.includes(`${stem}SA`), false);
    assert.equal(h.includes(STEEL_ORPHAN), false); assert.equal(/no matching/i.test(h), false); assert.equal(h.includes('Add-ons to order'), false);
    assert.equal(count(r.note, 'Freehub body: Shimano HG steel\n'), 1); assert.equal(/RHP5/.test(r.note), false);
    assert.equal(r.note, plain.note.replace('Freehub body: Shimano HG\n', 'Freehub body: Shimano HG steel\n'));
    assert.equal(r.emails.length, plain.emails.length); assert.equal(r.emails[0].subject, plain.emails[0].subject); assert.deepEqual(r.inventoryAdjustments, plain.inventoryAdjustments);
    assert.deepEqual(buildOrderSheet({ orderData: o, env: {} }).orderChecks, [`Rear hub: Freehub body: ${STEEL}`, `Rear hub: Hope hub part code: ${stem}ST (rebuilt, check against Hope's order page)`]);
    assert.deepEqual(hopeSteelInfo(o).orphan, []); assert.deepEqual(addonLines(o), []);
  });
}

test('the product id alone, or the product title alone, is enough', () => {
  const byId = build('Hope Pro5 Rear Hub - 6-Bolt'); byId.components.rearComponentFreehub.title = 'Renamed';
  for (const b of [byId, build('Hope Pro5 Rear Hub - 6-Bolt', { productId: undefined })]) assert.equal(buildOrderSheet({ orderData: order(b), env: {} }).orderChecks[0], `Rear hub: Freehub body: ${STEEL}`);
});

test('a preconfigured build without a freehub line keeps the old add-on line: still steel once, no alarm', () => {
  const o = preconfiguredOrder({ rule: null, build: build('Hope Pro5 Rear Hub - 6-Bolt') });
  o.line_items.push({ id: 15102, title: 'Hope Pro 5 Steel HG Freehub Body (Free Upgrade)', variant_title: null, quantity: 1, price: '0.00', properties: [...BUILD_PROPS, { name: '_AttachedTo', value: 'Hub Add-on' }] });
  assert.equal(count(buildOrderSheet({ orderData: o, env: {} }).orderChecks.join('\n'), STEEL), 1);
  assert.deepEqual(hopeSteelInfo(o).orphan, []); assert.deepEqual(addonLines(o), []);
});

test('a DH hub, whose own body is the Steel Freehub product, keeps its order note', async () => {
  const b = build('Hope Pro5 Rear Hub - 6-Bolt', { spacing: '12x157mm (DH)' }); delete b.components.rearComponentFreehub.steelSwap; b.selectedOptionalAddons = {};
  const r = await run(order(b));
  assert.ok(r.note.includes('Freehub body: Shimano HG\n')); assert.equal(r.note.includes('HG steel'), false);
});
