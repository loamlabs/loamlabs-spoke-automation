// SUMMARY-CROSSES: the FINAL SPOKE SUMMARY of the order note says each side's crossing pattern in the wheel header's words. Real api/index.js with Shopify and Resend mocked (no network).
import './helpers/rims-assessed.mjs'; // DOUBLE-SQUARE
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runWebhook, createMock } from './helpers/webhook-harness.mjs';
import { preconfiguredOrder, preconfiguredMock, preconfiguredBuild, preconfiguredMetafields, PRE } from './helpers/preconfigured-order.mjs';
import { formatNote } from '../api/index.js';

const INDEX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'api', 'index.js');
const summary = (note) => note.split('FINAL SPOKE SUMMARY:\n')[1].split('\n-----')[0];
const run = (build, metafields = preconfiguredMetafields()) => runWebhook(INDEX, 'orders/create', preconfiguredOrder({ build }), { mock: createMock({ ...preconfiguredMock(metafields), variantColors: ['Black', 'Black Berd'], variantLengths: [240, 320] }) });
// hubs with no lacing policy of their own: the default rules decide
const noPolicy = () => { const mf = preconfiguredMetafields(); for (const h of [PRE.frontHub, PRE.rearHub]) { delete mf[h].hub_lacing_policy; delete mf[h].hub_manual_cross_value; } return mf; };

test('Berd, 2-cross: both sides of both wheels say (2-Cross), in the same words as the wheel header', async () => {
  const b = preconfiguredBuild();
  for (const k of ['frontSpokes', 'rearSpokes']) b.components[k] = { ...b.components[k], title: 'Berd PolyLight Spokes', vendor: 'Berd', selectedOptions: [{ name: 'Color', value: 'Black Berd' }, { name: 'Length', value: '-' }] };
  const r = await run(b);
  assert.match(summary(r.note), /^FRONT:  L: 12x\d+mm \(2-Cross\)  \|  R: 12x\d+mm \(2-Cross\)\nREAR:  L: 12x\d+mm \(2-Cross\)  \|  R: 12x\d+mm \(2-Cross\)$/);
  assert.equal((r.note.match(/\(L:2-Cross, R:2-Cross\):/g) || []).length, 2);
});

test('rim brake front at 24 holes is radial: the summary says (0-Cross) for the front and (2-Cross) for the rear', async () => {
  const b = preconfiguredBuild(); b.specs = { ...b.specs, brakeStyle: 'Rim Brake' };
  const r = await run(b, noPolicy());
  assert.match(summary(r.note), /^FRONT:  L: 12x\d+mm \(0-Cross\)  \|  R: 12x\d+mm \(0-Cross\)\nREAR:  L: 12x\d+mm \(2-Cross\)  \|  R: 12x\d+mm \(2-Cross\)$/);
});

test('a single front wheel prints one summary line with its crosses', async () => {
  const b = preconfiguredBuild(); b.buildType = 'Front';
  const r = await run(b);
  assert.match(summary(r.note), /^FRONT:  L: 12x280mm \(2-Cross\)  \|  R: 12x282mm \(2-Cross\)$/);
});

test('a wheel on the customer\'s own hub has no lengths and no summary line; the other wheel still says its crosses', async () => {
  const b = preconfiguredBuild(); b.components.frontHub = { ...b.components.frontHub, title: 'Your Own Hub' };
  const r = await run(b);
  assert.match(summary(r.note), /^REAR:  L: 12x276mm \(2-Cross\)  \|  R: 12x274mm \(2-Cross\)$/);
  assert.ok(r.note.includes('FRONT WHEEL:\nCALC FAILED'));
});

// the calculation gives both sides the same number today, so different sides are checked on the note builder itself
const wheel = (crossPattern) => ({ calculationSuccessful: true, crossPattern, alert: null, inputs: { rim: 'R', erd: 600, washerThickness: 0, washerPolicy: 'Optional', finalErd: 600, hub: 'H', spokes: 'S', targetTension: 120 }, lengths: { left: { geo: '289.1', stretch: '0.6', rounded: 290 }, right: { geo: '291.0', stretch: '0.6', rounded: 292 } }, inventory: { left: { length: 290, quantity: 14, status: 'Adjusted' }, right: { length: 292, quantity: 14, status: 'Adjusted' } } });

test('left and right differ: each side says its own number', () => {
  const note = formatNote({ front: wheel({ left: 2, right: 0 }), rear: wheel({ left: 3, right: 2 }) });
  assert.equal(summary(note), 'FRONT:  L: 14x290mm (2-Cross)  |  R: 14x292mm (0-Cross)\nREAR:  L: 14x290mm (3-Cross)  |  R: 14x292mm (2-Cross)');
});

test('a plain number cross value is used for both sides; no value prints the line as before', () => {
  assert.equal(summary(formatNote({ front: wheel(3), rear: null })), 'FRONT:  L: 14x290mm (3-Cross)  |  R: 14x292mm (3-Cross)');
  assert.equal(summary(formatNote({ front: wheel(undefined), rear: null })), 'FRONT:  L: 14x290mm  |  R: 14x292mm');
});
