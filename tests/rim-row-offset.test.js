// RIM-ROW-OFFSET: rims with two rows of spoke holes (WTB KOM Light i76). Product metafield custom.rim_spoke_row_offset (mm, blank = 0) is subtracted
// from BOTH effective flange distances after the asymmetry, like the customer calculator's "Rim Hole Offset (RHO)" box. Hub numbers are store values
// (the length-parity vectors); the expected lengths are the live calculator's own formula (agent-prompts/data/rim_lateral_offset/branch_check.mjs: the
// engine equals it to 0.005 mm on 10 cases x 4 offsets).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runCalculationEngine, formatNote, rowOffsetWarning } from '../api/index.js';

const I9_150 = { hub_type: 'Classic Flange', hub_flange_diameter_left: '59.5', hub_flange_diameter_right: '62.0', hub_flange_offset_left: '41.0', hub_flange_offset_right: '28.0', hub_spoke_hole_diameter: '2.6' }; // I9 Hydra2 Rear 6-Bolt 32h 12x150
const DT240_FRONT = { hub_type: 'Classic Flange', hub_flange_diameter_left: '57.8', hub_flange_diameter_right: '49.4', hub_flange_offset_left: '27.3', hub_flange_offset_right: '41.0', hub_spoke_hole_diameter: '2.55' }; // DT 240 front 6-Bolt 15x110
const BERD_TALON_FRONT = { hub_type: 'Hook Flange', hub_flange_diameter_left: '44.0', hub_flange_diameter_right: '44.0', hub_flange_offset_left: '28.0', hub_flange_offset_right: '40.0', hub_spoke_hole_diameter: '2.6', hub_lacing_policy: 'Use Manual Override Field', hub_manual_cross_value: '3.0' };
const SAPIM = { vendor: 'Sapim', title: 'Sapim Race Spokes- J-Bend', spoke_model_group: 'Sapim Race' };
const BERD = { vendor: 'Berd', title: 'Berd PolyLight Spokes', spoke_model_group: 'Berd PolyLight' };
const rimMeta = (erd, osb, row) => ({ rim_erd: String(erd), rim_spoke_hole_offset: String(osb), rim_washer_policy: 'Optional', nipple_washer_thickness: '0.0', ...(row === undefined ? {} : { rim_spoke_row_offset: row }) });

function run({ position, brakeStyle, spokeCount, hub, rim, spoke }) {
  const P = position;
  const meta = new Map([['rimV', rim], ['hubV', { ...hub }], ['spV', { spoke_model_group: spoke.spoke_model_group }]]);
  const comps = {};
  comps[P + 'Rim'] = { variantId: 'rimV', productId: 'rimP', title: 'WTB KOM Light i76 27.5', variantTitle: '27.5" / ' + spokeCount + 'h / Black', selectedOptions: [] };
  comps[P + 'Hub'] = { variantId: 'hubV', productId: 'hubP', title: 'Test Hub', variantTitle: spokeCount + 'h / Black', selectedOptions: [] };
  comps[P + 'Spokes'] = { variantId: 'spV', productId: 'spP', title: spoke.title, vendor: spoke.vendor, selectedOptions: [] };
  const specs = { brakeStyle }; specs[P + 'SpokeCount'] = spokeCount + 'h';
  const log = console.log; console.log = () => {};
  try { return runCalculationEngine({ step: 3, buildType: P === 'front' ? 'Front' : 'Rear', specs, components: comps }, meta); } finally { console.log = log; }
}
// formatNote needs the inventory part the order path adds after the calculation
const noteOf = (r) => { for (const P of ['front', 'rear']) if (r[P] && r[P].calculationSuccessful) r[P].inventory = { left: { quantity: 16, length: r[P].lengths.left.rounded, status: 'Adjusted' }, right: { quantity: 16, length: r[P].lengths.right.rounded, status: 'Adjusted' } }; return formatNote(r); };
const geo = (r, P) => [Number(r[P].lengths.left.geo), Number(r[P].lengths.right.geo)];
const i76 = (row) => run({ position: 'rear', brakeStyle: '6-Bolt', spokeCount: 32, hub: I9_150, rim: rimMeta(574, 0, row), spoke: SAPIM });

test('i76 example (I9 Hydra2 6-Bolt 32h 12x150, ERD 574): blank and 0 = 278.70 / 276.74, +20.5 = 276.44 / 275.43, -20.5 = 282.43 / 279.54', () => {
  assert.deepEqual(geo(i76(undefined), 'rear'), [278.7, 276.74]);
  assert.deepEqual(geo(i76(''), 'rear'), [278.7, 276.74]);
  assert.deepEqual(geo(i76('0'), 'rear'), [278.7, 276.74]);
  const near = i76('20.5'), far = i76('-20.5');
  assert.deepEqual(geo(near, 'rear'), [276.44, 275.43]);
  assert.deepEqual(geo(far, 'rear'), [282.43, 279.54]);
  assert.deepEqual([near.rear.lengths.left.rounded, near.rear.lengths.right.rounded], [278, 276], 'rounding rule unchanged (up to the even mm)');
  assert.deepEqual([far.rear.lengths.left.rounded, far.rear.lengths.right.rounded], [284, 280]);
});

test('blank or 0 adds nothing to the result (no new input key, note identical)', () => {
  const a = i76(undefined), b = i76('0');
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  assert.ok(!('rimRowOffset' in a.rear.inputs));
  assert.ok(!/Row offset/.test(noteOf(a)));
});

test('Berd branch moves the same way (Berd Talon hook flange front, ERD 600)', () => {
  const berd = (row) => geo(run({ position: 'front', brakeStyle: 'Centerlock', spokeCount: 28, hub: BERD_TALON_FRONT, rim: rimMeta(600, 0, row), spoke: BERD }), 'front');
  assert.deepEqual(berd(undefined), [292.53, 295.31]);
  assert.deepEqual(berd('20.5'), [291.31, 295.64]);
  assert.deepEqual(berd('-20.5'), [295.16, 298.16]);
});

test('a rim with an asymmetry (OSB 5.0) and a row offset gets both: front L + 5 - row, R - 5 - row', () => {
  const both = (row) => run({ position: 'front', brakeStyle: '6-Bolt', spokeCount: 32, hub: DT240_FRONT, rim: rimMeta(600, 5.0, row), spoke: SAPIM });
  assert.deepEqual(geo(both(undefined), 'front'), [290.69, 292.38]);
  assert.deepEqual(geo(both('20.5'), 'front'), [289.14, 290.58]);
  assert.deepEqual(geo(both('-20.5'), 'front'), [293.66, 295.59]);
  // the same lengths as a hub whose flanges are moved by hand: 27.3 + 5 - 20.5 and 41.0 - 5 - 20.5, asymmetry 0, no row offset
  const byHand = run({ position: 'front', brakeStyle: '6-Bolt', spokeCount: 32, hub: { ...DT240_FRONT, hub_flange_offset_left: String(27.3 + 5 - 20.5), hub_flange_offset_right: String(41.0 - 5 - 20.5) }, rim: rimMeta(600, 0), spoke: SAPIM });
  assert.deepEqual(geo(byHand, 'front'), [289.14, 290.58]);
});

test('note and email: "Row offset" line only when not 0; CHECK line when a run is under 5 mm', async () => {
  const near = i76('20.5');
  assert.equal(near.rear.inputs.rimRowOffset, 20.5);
  const note = noteOf(near);
  assert.match(note, /\n {2}Row offset: 20\.5 mm \(each side's spokes to the row on its own side\)\n/);
  assert.ok(!/CHECK:/.test(note), 'runs 20.5 and 7.5 mm: no warning');
  assert.match(noteOf(i76('-20.5')), /Row offset: -20\.5 mm \(each side's spokes to the far row\)/);
  const tight = i76('24');
  assert.match(tight.rear.inputs.rimRowOffsetWarning, /right 4\.0 mm; under 5 mm/);
  assert.match(noteOf(tight), /\n {2}CHECK: the row offset leaves a very short spoke run \(right 4\.0 mm; under 5 mm\)\. Check the hub and the row before building\.\n/);
  assert.deepEqual(rowOffsetWarning(20, 7.5), {});
});

test('whole webhook: a sample Standard order with a row offset on its front rim shows it in the order note and the email; without it, identical to main', async () => {
  const path = await import('node:path'); const { fileURLToPath } = await import('node:url');
  const { runWebhook, createMock, loadMockShopify, loadSample } = await import('./helpers/webhook-harness.mjs');
  const INDEX = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'api', 'index.js');
  const order = loadSample('standard', 'std-steel-wheelset-solid');
  const build = JSON.parse(order.line_items.find((l) => (l.properties || []).some((p) => p.name === '_build')).properties.find((p) => p.name === '_build').value);
  const rimId = build.components.frontRim.variantId;
  const plain = await runWebhook(INDEX, 'orders/create', order, { mock: createMock(loadMockShopify()) });
  const data = loadMockShopify(); data.metafields[rimId] = { ...(data.metafields[rimId] || {}), rim_spoke_row_offset: '20.5' };
  const withRow = await runWebhook(INDEX, 'orders/create', order, { mock: createMock(data) });
  assert.ok(!/Row offset/.test(plain.note) && !plain.emails.some((e) => /Row offset/.test(e.html)));
  assert.match(withRow.note, /FRONT WHEEL[\s\S]*?\n {2}Row offset: 20\.5 mm \(each side's spokes to the row on its own side\)\n/);
  assert.ok(withRow.emails.some((e) => /Row offset: 20\.5 mm/.test(e.html)), 'internal email shows it');
  assert.notEqual(withRow.note, plain.note);
});
