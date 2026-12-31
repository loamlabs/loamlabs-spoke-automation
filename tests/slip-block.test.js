// SLIP-BLOCK: the short customer block at the end of the order note. Real api/index.js with Shopify and Resend mocked (no network). The note above the block must not change.
import './helpers/rims-assessed.mjs'; // DOUBLE-SQUARE
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runWebhook, createMock } from './helpers/webhook-harness.mjs';
import { preconfiguredOrder, preconfiguredMock, preconfiguredBuild, preconfiguredMetafields, PRE } from './helpers/preconfigured-order.mjs';
import { slipBlock, withSlipBlock, rimText, hubText, SLIP_START, SLIP_END, NOTE_LIMIT } from '../_lib/slip-block.js';

const INDEX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'api', 'index.js');
const custom = (build = preconfiguredBuild(), note = null) => { const o = preconfiguredOrder({ build, rule: null }); o.note = note; return o; };
const mockOf = (tweaks = {}) => createMock({ ...preconfiguredMock(), variantColors: ['Black', 'Black Berd', 'White Berd'], variantLengths: [240, 320], ...tweaks });
const run = (order, topic = 'orders/create', mock = mockOf()) => runWebhook(INDEX, topic, order, { mock });
const blockOf = (note) => { const i = note.indexOf(SLIP_START); return i < 0 ? '' : note.slice(i); };
const FORBIDDEN = /\bERD\b|Tension|ALERT|Policy|override|Raw|tracked|stocked|Adjusted|DEDUCTED|WARNING|CHECK|Rule|BUNDLE|INSERTS|PAINTED|TO PULL|AUTOMATED/i;
const berd = (b) => { for (const k of ['frontSpokes', 'rearSpokes']) b.components[k] = { ...b.components[k], title: 'Berd PolyLight Spokes', vendor: 'Berd', selectedOptions: [{ name: 'Color', value: 'White Berd' }, { name: 'Length', value: '-' }] }; return b; };

test('wheel set: the block is last in the note, says the final lengths and crosses, and the text above it is unchanged', async () => {
  const r = await run(custom(preconfiguredBuild(), 'Please ship Friday'));
  assert.equal(r.fullNote, `${r.note}\n\n${blockOf(r.fullNote)}`);
  assert.ok(r.note.startsWith('Please ship Friday\n\n'));
  assert.equal(blockOf(r.fullNote), `${SLIP_START}\nYOUR WHEEL BUILD\n\nFRONT WHEEL\nRim: Test Rim 40 GR 700c\nHub: Test Hub 240 SP, Centerlock, 12x100mm, Black, 24h\nSpokes: Test Spoke CX Straight Pull, Black\nNipples: Test Aluminum, Black\nLacing: 2-Cross\nSpoke lengths: Left 280 mm, Right 282 mm\n\nREAR WHEEL\nRim: Test Rim 44 GR 700c\nHub: Test Hub 240 EXP SP, Centerlock, 12x142mm, Black, 24h\nSpokes: Test Spoke CX Straight Pull, Black\nNipples: Test Aluminum, Black\nLacing: 2-Cross\nSpoke lengths: Left 276 mm, Right 274 mm\n${SLIP_END}`);
  assert.equal(FORBIDDEN.test(blockOf(r.fullNote)), false);
});

test('single front and single rear wheel: one section', async () => {
  for (const [type, head, other] of [['Front', 'FRONT WHEEL', 'REAR WHEEL'], ['Rear', 'REAR WHEEL', 'FRONT WHEEL']]) {
    const b = preconfiguredBuild(); b.buildType = type;
    const block = blockOf((await run(custom(b))).fullNote);
    assert.ok(block.includes(head), type); assert.equal(block.includes(other), false, type);
  }
});

test('Berd: "Berd PolyLight, White", no insert line, no raw lengths', async () => {
  const r = await run(custom(berd(preconfiguredBuild())));
  const block = blockOf(r.fullNote);
  assert.equal((block.match(/^Spokes: Berd PolyLight, White$/gm) || []).length, 2);
  assert.equal(FORBIDDEN.test(block), false);
  assert.ok(r.note.includes('Raw BERD'), 'the bench text is still there');
});

test('left and right crosses differ; radial reads 0-Cross', () => {
  const wheel = (crossPattern) => ({ calculationSuccessful: true, crossPattern, inputs: { rim: 'Rim A - 29"' }, inventory: { left: { length: 290 }, right: { length: 292 } } });
  const recipe = { buildType: 'Front', components: { frontHub: { title: 'Hub B Front Hub', variantTitle: '28h' } } };
  assert.ok(slipBlock({ recipe, report: { front: wheel({ left: 2, right: 3 }) } }).includes('\nLacing: Left 2-Cross, Right 3-Cross\n'));
  assert.ok(slipBlock({ recipe, report: { front: wheel({ left: 0, right: 0 }) } }).includes('\nLacing: 0-Cross\n'));
});

test('multi-color Studio wheel: colors with counts per side, never the paint or pull instructions', () => {
  const recipe = { buildType: 'Front', components: { frontSpokes: { title: 'Berd PolyLight Spokes' }, frontNipples: { title: 'Sapim Aluminum Nipples', variantTitle: 'Black' } } };
  const wheel = { calculationSuccessful: true, crossPattern: 2, inputs: { rim: 'Rim A' }, inventory: { left: { length: 271 }, right: { length: 275 } } };
  const drive = [{ color: 'Robin Red', n: 8 }, { color: 'White Berd', n: 4 }], rotor = [{ color: 'Black Berd', n: 12 }];
  const studio = [{ position: 'front', sideLabels: { drive: 'Right side', rotor: 'Left side' }, counts: { drive, rotor, all: [...drive, ...rotor] }, nipples: null }];
  const block = slipBlock({ recipe, report: { front: wheel }, studio, studioKeyed: true });
  assert.ok(block.includes('Spokes: Berd PolyLight\nRight side colors: 8 Robin Red, 4 White\nLeft side colors: 12 Black\nNipples: Sapim Aluminum, Black'));
  assert.equal(FORBIDDEN.test(block), false);
  assert.equal(slipBlock({ recipe, report: { front: wheel }, studio: null, studioKeyed: true }), '', 'colors unknown: no block');
});

test('customer\'s own hub: only what the shop supplies, no lacing or lengths for that wheel', async () => {
  const b = preconfiguredBuild(); b.components.frontHub = { ...b.components.frontHub, title: 'Your Own Hub' };
  const block = blockOf((await run(custom(b))).fullNote);
  const front = block.split('REAR WHEEL')[0];
  assert.ok(front.includes('Rim: Test Rim 40 GR 700c') && front.includes('Spokes: '));
  assert.equal(/Hub:|Lacing|Spoke lengths/.test(front), false);
  assert.ok(block.split('REAR WHEEL')[1].includes('Spoke lengths: Left 276 mm, Right 274 mm'));
});

test('no block: preconfigured, a wheel that could not be calculated, a second wheel or quantity 2', async () => {
  const pre = await run(preconfiguredOrder());
  assert.equal(pre.fullNote.includes(SLIP_START), false);
  const mf = preconfiguredMetafields(); delete mf[PRE.frontRim];
  assert.equal((await run(custom(), 'orders/create', mockOf({ metafields: mf }))).fullNote.includes(SLIP_START), false);
  const two = custom(); two.line_items[0].quantity = 2;
  assert.equal((await run(two)).fullNote.includes(SLIP_START), false);
});

test('a delivered note that already holds a report, an old one or a marker is not given a block', async () => {
  for (const old of ['AUTOMATED SPOKE CALCULATION & INVENTORY\nold text', `x\n\n${SLIP_START}\nold\n${SLIP_END}`]) {
    const r = await run(custom(preconfiguredBuild(), old));
    assert.equal(r.fullNote.split(SLIP_START).length - 1, old.includes(SLIP_START) ? 1 : 0);
  }
  assert.equal(withSlipBlock('n', 'b', 'customer words'), 'n\n\nb');
  assert.equal(withSlipBlock('n'.repeat(NOTE_LIMIT - 2), 'bb', null), 'n'.repeat(NOTE_LIMIT - 2), 'a note that would not fit is written without the block');
});

test('cancel restock is the same with a block on the note', async () => {
  const created = await run(custom());
  assert.ok(created.fullNote.includes(SLIP_START));
  const cancel = async (note) => (await run({ ...custom(), note }, 'orders/cancelled')).inventoryAdjustments.map((a) => [a.changes[0].inventoryItemId, a.changes[0].delta]).sort();
  const withBlock = await cancel(created.fullNote);
  assert.equal(withBlock.length, 4);
  assert.deepEqual(withBlock, await cancel(created.note));
});

test('a redelivered Studio-keyed or plain webhook writes no second block', async () => {
  const mock = mockOf();
  const order = custom();
  await run(order, 'orders/create', mock);
  const again = await run(order, 'orders/create', mock);
  assert.equal(again.fullNote.split(SLIP_START).length - 1, 1);
});

test('rim and hub wording', () => {
  assert.equal(rimText('Reserve 48 GR 700c Carbon Rim - 700c'), 'Reserve 48 GR 700c');
  assert.equal(rimText('Reserve 30 HD Carbon Rim - 29" - Silver'), 'Reserve 30 HD - 29" - Silver');
  assert.equal(hubText('DT Swiss 180 EXP SP Rear Hub - Centerlock', '24h / Black / 12x142mm'), 'DT Swiss 180 EXP SP, Centerlock, 12x142mm, Black, 24h');
});
