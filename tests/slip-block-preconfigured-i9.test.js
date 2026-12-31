// SLIP-BLOCK 2: the customer block for preconfigured builds and I9 System orders. Real api/index.js, Shopify and Resend mocked (no network).
import './helpers/rims-assessed.mjs'; // DOUBLE-SQUARE
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runWebhook, createMock, loadSample } from './helpers/webhook-harness.mjs';
import { preconfiguredOrder, preconfiguredMock, preconfiguredMetafields, PRE } from './helpers/preconfigured-order.mjs';
import { chartOrder } from './helpers/chart-order.mjs';
import { order1466 } from './helpers/spares-order.mjs';
import { resetSystemDedupe } from '../_lib/system-dedupe.js';
import { SLIP_START, SLIP_END, NOTE_LIMIT } from '../_lib/slip-block.js';

const INDEX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'api', 'index.js');
const PRODUCT = 'Test Brand 40|44 GR Carbon Gravel Wheelset';
const mockOf = (tweaks = {}) => createMock({ ...preconfiguredMock(), ...tweaks });
const run = (order, topic = 'orders/create', mock = mockOf()) => runWebhook(INDEX, topic, order, { mock });
const sys = async (order, mock) => { resetSystemDedupe(); return runWebhook(INDEX, 'orders/create', order, mock ? { mock } : {}); };
const blockOf = (note) => { const i = note.indexOf(SLIP_START); return i < 0 ? '' : note.slice(i); };
const FORBIDDEN = /\bERD\b|Tension|ALERT|Policy|override|Raw|tracked|stocked|Adjusted|DEDUCTED|WARNING|CHECK|Rule:|BUNDLE|INSERTS|PAINTED|TO PULL|AUTOMATED|estimate/i;
// #1466: a real multi-color order shape; the chart order: one color, a rim of I9's chart
const FUSE = /const FUSE_I9 = '?(\d+)/.exec(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'estimated-lengths.test.js'), 'utf8'));
const oneColor = () => chartOrder({ front: { rim: FUSE[1], holes: 32 }, rear: { rim: FUSE[1], holes: 32 }, orderNumber: 95005 });
const SYSTEM_SAMPLES = [['one color', oneColor], ['multi-color', order1466]];

test('preconfigured wheelset: product name first, then both wheels; bench text above is unchanged', async () => {
  const r = await run(preconfiguredOrder());
  const block = blockOf(r.fullNote);
  assert.equal(r.fullNote, `${r.note}\n\n${block}`);
  assert.ok(block.startsWith(`${SLIP_START}\nYOUR WHEEL BUILD\n\n${PRODUCT}\n\nFRONT WHEEL\nRim: `), block);
  assert.equal((block.match(/^Spoke lengths: Left \d+ mm, Right \d+ mm$/gm) || []).length, 2);
  assert.equal(FORBIDDEN.test(block), false);
  assert.ok(r.note.includes('Rule: '));
});

test('preconfigured with no calculable length: the block stays, without that wheel\'s lacing and length lines', async () => {
  const mf = preconfiguredMetafields(); delete mf[PRE.frontRim].rim_erd;
  const order = preconfiguredOrder();
  const build = order.line_items[0].properties.find((p) => p.name === '_build');
  const b = JSON.parse(build.value); delete b.components.frontRim.rim_erd; build.value = JSON.stringify(b);
  const block = blockOf((await run(order, 'orders/create', mockOf({ metafields: mf }))).fullNote);
  const front = block.split('REAR WHEEL')[0];
  assert.ok(front.includes(PRODUCT) && front.includes('Rim: Test Rim 40 GR 700c') && front.includes('Hub: '), block);
  assert.equal(/Lacing|Spoke lengths/.test(front), false);
  assert.ok(block.split('REAR WHEEL')[1].includes('Spoke lengths: '));
});

test('preconfigured: redelivery adds no second block, cancel restock is the same, a delivered report is left alone', async () => {
  const mock = mockOf();
  const order = preconfiguredOrder();
  const created = await run(order, 'orders/create', mock);
  assert.equal((await run(order, 'orders/create', mock)).fullNote.split(SLIP_START).length - 1, 1);
  const cancel = async (note) => (await run({ ...preconfiguredOrder(), note }, 'orders/cancelled')).inventoryAdjustments.map((a) => [a.changes[0].inventoryItemId, a.changes[0].delta]).sort();
  const withBlock = await cancel(created.fullNote);
  assert.ok(withBlock.length > 0);
  assert.deepEqual(withBlock, await cancel(created.note));
  const old = preconfiguredOrder(); old.note = 'AUTOMATED SPOKE CALCULATION & INVENTORY\nold';
  assert.equal((await run(old)).fullNote.includes(SLIP_START), false);
});

test('I9 System, one color and multi-color: colors and the lengths of the note, no nipple or lacing line', async () => {
  for (const [name, make] of SYSTEM_SAMPLES) {
    const r = await sys(make());
    const block = blockOf(r.fullNote);
    console.log(block);
    assert.equal(r.fullNote, `${r.note}\n\n${block}`, name);
    assert.ok(block.includes('FRONT WHEEL') && block.includes('REAR WHEEL') && /Spoke lengths: /.test(block) && block.endsWith(SLIP_END), name);
    assert.equal(/Nipples|Lacing/.test(block), false);
    assert.equal(FORBIDDEN.test(block), false, name);
    for (const [, left, right] of block.matchAll(/Spoke lengths: Left (\d+(?:\.\d+)?) mm, Right (\d+(?:\.\d+)?) mm/g)) {
      assert.ok(r.note.includes(`Rotor side  ${left} mm:`) && r.note.includes(`Drive side  ${right} mm:`), name);
    }
  }
});

test('I9 System: a wheel without a length in the note keeps the full note', async () => {
  assert.equal((await sys(loadSample('system', 'hydra2-wheelset-32f-32r'))).fullNote.includes(SLIP_START), false);
});

test('I9 System: a redelivery writes one block; a delivered System note and a too long note get none', async () => {
  const mock = createMock();
  const order = oneColor();
  resetSystemDedupe();
  const first = await runWebhook(INDEX, 'orders/create', order, { mock });
  resetSystemDedupe();
  const again = await runWebhook(INDEX, 'orders/create', order, { mock });
  assert.equal(again.fullNote.split(SLIP_START).length - 1, 1);
  assert.equal(again.fullNote, first.fullNote);
  const old = await sys({ ...order, note: first.note });
  assert.equal(old.fullNote.split(SLIP_START).length - 1, 0);
  const long = await sys({ ...order, note: 'x'.repeat(NOTE_LIMIT - first.note.length - 100) });
  assert.equal(long.fullNote.includes(SLIP_START), false);
});
