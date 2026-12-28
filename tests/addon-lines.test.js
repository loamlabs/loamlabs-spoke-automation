// ADDON-LINES: optional add-ons show in the builder email and the order sheet, never in the order note.
import './helpers/rims-assessed.mjs'; // DOUBLE-SQUARE
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runWebhook, createMock } from './helpers/webhook-harness.mjs';
import { preconfiguredOrder, preconfiguredMock } from './helpers/preconfigured-order.mjs';
import { addonLines, addAddonSection } from '../_lib/addon-lines.js';
import { buildOrderSheet } from '../_lib/order-sheet.js';

const INDEX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'api', 'index.js');
const run = (order) => runWebhook(INDEX, 'orders/create', order, { mock: createMock(preconfiguredMock()) });
const line = (title, wheel, part, extra = {}) => ({ id: 1, title, variant_title: 'Default Title', quantity: 1, properties: [{ name: 'Wheel', value: wheel }, { name: '_AttachedTo', value: `${part} Add-on` }], ...extra });
const withAddons = () => {
  const o = preconfiguredOrder({ rule: null });
  o.line_items.push(line('Chris King Ceramic Bearings', 'Rear', 'Hub'), line('Chris King RingDrive 36T Upgrade', 'Rear', 'Hub'));
  return o;
};
const TEXT = ['Rear hub: Chris King Ceramic Bearings x1', 'Rear hub: Chris King RingDrive 36T Upgrade x1'];

test('lines: wheel and part, variant named, equal lines summed, other lines ignored, bad input gives nothing', () => {
  assert.deepEqual(addonLines(withAddons()), TEXT);
  assert.deepEqual(addonLines({ line_items: [line('Kit', 'Front', 'Hub', { variant_title: '15mm' }), line('Kit', 'Front', 'Hub', { variant_title: '15mm', quantity: 2 })] }), ['Front hub: Kit (15mm) x3']);
  for (const o of [null, {}, { line_items: [null, { title: 'Rim', properties: [{ name: 'Wheel', value: 'Rear' }] }] }]) assert.deepEqual(addonLines(o), []);
  assert.equal(addAddonSection('<div class="container">x</div>', []), '<div class="container">x</div>');
  assert.ok(addAddonSection('<div class="container">', ['<b>']).includes('<li>&lt;b&gt;</li>'));
});

test('webhook: the email lists the add-ons; note, subject and stock are unchanged', async () => {
  const r = await run(withAddons()), plain = await run(preconfiguredOrder({ rule: null }));
  const html = r.emails.map((e) => e.html).join('\n');
  assert.ok(html.includes('Add-ons to order and fit:'));
  for (const t of TEXT) assert.ok(html.includes(`<li>${t}</li>`), t);
  assert.equal(plain.emails[0].html.includes('Add-ons to order and fit'), false);
  assert.equal(r.note, plain.note); assert.equal(r.emails[0].subject, plain.emails[0].subject); assert.deepEqual(r.inventoryAdjustments, plain.inventoryAdjustments);
});

test('order sheet: the add-ons are in orderChecks', () => {
  assert.deepEqual(buildOrderSheet({ orderData: withAddons(), env: {} }).orderChecks, TEXT.map((t) => `Add-on: ${t}`));
});
