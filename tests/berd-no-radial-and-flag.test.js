// BERD-NO-RADIAL and BERD-HUB-FLAG (Jerry, Dec 17):
//  1. Berd spokes are never laced radial. Where the engine would lace radial (front rim brake with 24 holes or fewer and no manual cross value, or a manual cross value of 0) and the spokes
//     are Berd, the wheel is laced BERD_NO_RADIAL_CROSS (1) and the length is computed for it. Steel spokes and every other wheel come out exactly as before.
//  2. An optional hub metafield custom.berd_compatible (blank, ok, inserts, no, check) with custom.berd_note: with Berd spokes and `no` or `check` the order says so (note WARNINGS, red box,
//     ACTION REQUIRED subject). With no metafield the code does nothing.
// Run with: npm test   (or node --test tests/berd-no-radial-and-flag.test.js)
import './helpers/rims-assessed.mjs'; // DOUBLE-SQUARE
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runWebhook, createMock } from './helpers/webhook-harness.mjs'; // registers the module loader hooks (resend mock) before api/index.js is imported
import { preconfiguredOrder, preconfiguredMock, preconfiguredBuild, preconfiguredMetafields, PRE } from './helpers/preconfigured-order.mjs';
import { runCalculationEngine } from '../api/index.js';
import { calculateSpokeLength, calculateBerdFinalLength, applyRounding } from '../_lib/calculator.js';
import { BERD_NO_RADIAL_CROSS, berdCross, berdNoRadialAlert, berdFlagInputs, berdFlagNotices, isKnownBerdFlag, isBerdSpokes } from '../_lib/berd-hub-check.js';

const INDEX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'api', 'index.js');

// ---- the pure helpers -------------------------------------------------------------------------------------------------------------------------------
test('the constant: one cross, one named value', () => { assert.equal(BERD_NO_RADIAL_CROSS, 1); });

test('berdCross: Berd turns 0 (and anything not above 0) into the constant; everything else, and every non-Berd wheel, is returned as given', () => {
  assert.equal(berdCross(0, true), 1); assert.equal(berdCross(undefined, true), 1); assert.equal(berdCross(NaN, true), 1);
  for (const c of [1, 2, 2.75, 3]) assert.equal(berdCross(c, true), c);
  for (const c of [0, 2, 3]) assert.equal(berdCross(c, false), c, 'steel spokes untouched, radial stays radial');
  assert.equal(isBerdSpokes({ vendor: 'Berd' }), true); assert.equal(isBerdSpokes({ vendor: 'Sapim' }), false); assert.equal(isBerdSpokes(null), false);
});

test('berdNoRadialAlert wording (no prices, no promises)', () => {
  assert.equal(berdNoRadialAlert('front wheel, rim brake, 24 holes or fewer'), 'Berd spokes are not laced radial: laced 1-cross instead (front wheel, rim brake, 24 holes or fewer).');
});

test('berdFlagInputs: only `no` and `check` (any case, spaces) say anything; blank, ok, inserts, junk, numbers, missing say nothing', () => {
  assert.deepEqual(berdFlagInputs('no', 'In-line bolt holes'), { flag: 'no', note: 'In-line bolt holes' });
  assert.deepEqual(berdFlagInputs(' CHECK ', '  ask   Berd \n first '), { flag: 'check', note: 'ask Berd first' });
  assert.deepEqual(berdFlagInputs('no'), { flag: 'no', note: '' });
  for (const v of [undefined, null, '', ' ', 'ok', 'inserts', 'OK', 'maybe', 'yes', 0, 1, true, {}, []]) assert.equal(berdFlagInputs(v, 'x'), null, `value ${JSON.stringify(v)}`);
  assert.equal(isKnownBerdFlag(null) && isKnownBerdFlag('') && isKnownBerdFlag('ok') && isKnownBerdFlag(' Inserts ') && isKnownBerdFlag('NO') && isKnownBerdFlag('check'), true);
  assert.equal(isKnownBerdFlag('maybe'), false);
});

test('berdFlagNotices: one sentence per flagged calculated wheel, nothing for others or for a failed wheel', () => {
  const rep = { front: { calculationSuccessful: true, inputs: { berdFlag: { flag: 'no', note: 'Bolt holes sit in line with spoke holes.', hub: 'OneUp Front Hub - 6-Bolt' } } },
    rear: { calculationSuccessful: true, inputs: { berdFlag: { flag: 'check', note: '', hub: 'Test Rear' } } } };
  assert.deepEqual(berdFlagNotices(rep), [
    'Front hub OneUp Front Hub - 6-Bolt is flagged as not compatible with Berd spokes. Bolt holes sit in line with spoke holes. Check this wheel with Berd before building it.',
    'Rear hub Test Rear is flagged to be checked with Berd before building with Berd spokes.']);
  assert.deepEqual(berdFlagNotices({ front: { calculationSuccessful: false, error: 'x', inputs: { berdFlag: { flag: 'no', note: '', hub: 'H' } } }, rear: { calculationSuccessful: true, inputs: {} } }), []);
  assert.deepEqual(berdFlagNotices({}), []); assert.deepEqual(berdFlagNotices(null), []);
});

// ---- the engine -----------------------------------------------------------------------------------------------------------------------------------------
// A front rim-brake hub, Classic Flange numbers like a Hope RS4 front, 24 holes, no manual cross value (so the engine's radial rule applies), mock rim ERD 600.
const HUB = { hub_type: 'Classic Flange', hub_flange_diameter_left: '50', hub_flange_diameter_right: '50', hub_flange_offset_left: '28', hub_flange_offset_right: '35', hub_spoke_hole_diameter: '2.6' };
const RIM = { rim_erd: '600', rim_spoke_hole_offset: '0', nipple_washer_thickness: '0', rim_washer_policy: 'Optional' };
function wheel({ vendor = 'Berd', pos = 'front', count = '24h', brake = 'Rim Brake', hub = {}, spokeMeta } = {}) {
  const P = pos;
  const comp = (id, t, v) => ({ variantId: id, productId: 'P' + id, title: t, variantTitle: t, vendor: v, price: 0, selectedOptions: [] });
  const recipe = { step: 3, buildType: pos === 'front' ? 'Front' : 'Rear', ridingStyle: 'gravelroad', spokeInterface: 'standard', system: null, customerSupplied: { front: {}, rear: {} }, specs: { brakeStyle: brake, [`${P}SpokeCount`]: count, freehubType: 'XD' },
    components: { [`${P}Rim`]: comp('R', 'Rim', 'x'), [`${P}Hub`]: comp('H', 'Test Hub', 'Hub Co'), [`${P}Spokes`]: comp('S', vendor === 'Berd' ? 'Berd PolyLight Spokes' : 'Steel Spokes', vendor) }, selectedOptionalAddons: {}, buildId: 'B' };
  const data = new Map([['R', RIM], ['H', { ...HUB, ...hub }], ['S', spokeMeta || (vendor === 'Berd' ? { spoke_model_group: 'Berd PolyLight' } : { spoke_cross_section_area_mm2: '4.0' })]]);
  const log = console.log, warn = console.warn; console.log = () => {}; console.warn = () => {};
  try { const w = runCalculationEngine(recipe, data)[pos]; assert.ok(w && w.calculationSuccessful, w && w.error); return w; } finally { console.log = log; console.warn = warn; }
}
const berdLen = (cross, off, dia = 50) => { const metal = calculateSpokeLength({ hubType: 'Classic Flange', baseCrossPattern: cross, spokeCount: 24, finalErd: 600, hubFlangeDiameter: dia, flangeOffset: off, spOffset: 0, hubSpokeHoleDiameter: 2.6 }); return calculateBerdFinalLength(metal, 'Classic Flange', true, {}); };

test('Berd, front, rim brake, 24h, no manual cross: laced 1-cross (not radial), the length is the 1-cross length, and the lacing line says so', () => {
  const w = wheel();
  assert.deepEqual(w.crossPattern, { left: 1, right: 1 });
  assert.equal(w.alert, 'Berd spokes are not laced radial: laced 1-cross instead (front wheel, rim brake, 24 holes or fewer).');
  // independent check of the length: the engine's own Berd formula at cross 1 (no hub-specific tweak for this hub)
  const metalL = calculateSpokeLength({ hubType: 'Classic Flange', baseCrossPattern: 1, spokeCount: 24, finalErd: 600, hubFlangeDiameter: 50, flangeOffset: 28, spOffset: 0, hubSpokeHoleDiameter: 2.6 });
  const metalR = calculateSpokeLength({ hubType: 'Classic Flange', baseCrossPattern: 1, spokeCount: 24, finalErd: 600, hubFlangeDiameter: 50, flangeOffset: 35, spOffset: 0, hubSpokeHoleDiameter: 2.6 });
  const ctx = { flangeL: 28, flangeR: 35, metalLengthL: metalL, metalLengthR: metalR };
  assert.equal(w.lengths.left.rounded, applyRounding(calculateBerdFinalLength(metalL, 'Classic Flange', true, ctx), 'Berd', false));
  assert.equal(w.lengths.right.rounded, applyRounding(calculateBerdFinalLength(metalR, 'Classic Flange', false, ctx), 'Berd', false));
  // radial would have been shorter
  const radialL = calculateSpokeLength({ hubType: 'Classic Flange', baseCrossPattern: 0, spokeCount: 24, finalErd: 600, hubFlangeDiameter: 50, flangeOffset: 28, spOffset: 0, hubSpokeHoleDiameter: 2.6 });
  assert.ok(metalL > radialL, 'a 1-cross spoke is longer than a radial one');
});

test('steel spokes on the same hub: still radial, same alert, same lengths as before the change', () => {
  const w = wheel({ vendor: 'Sapim' });
  assert.deepEqual(w.crossPattern, { left: 0, right: 0 });
  assert.equal(w.alert, 'Front Rim Brake (<=24h) detected. Defaulting to Radial (0-cross) lacing.');
  assert.deepEqual([w.lengths.left.rounded, w.lengths.right.rounded], [calcSteel(0, 28), calcSteel(0, 35)]);
});
function calcSteel(cross, off) { const g = calculateSpokeLength({ hubType: 'Classic Flange', baseCrossPattern: cross, spokeCount: 24, finalErd: 600, hubFlangeDiameter: 50, flangeOffset: off, spOffset: 0, hubSpokeHoleDiameter: 2.6 }); return applyRounding(g, 'Steel'); }

test('Berd, manual cross value 0 on the hub: also 1-cross, with its own reason; a manual 2.75 (Berd Talon) or 3 is untouched', () => {
  const z = wheel({ hub: { hub_lacing_policy: 'Use Manual Override Field', hub_manual_cross_value: '0' } });
  assert.deepEqual(z.crossPattern, { left: 1, right: 1 }); assert.equal(z.alert, "Berd spokes are not laced radial: laced 1-cross instead (the hub's manual cross value was 0).");
  const t = wheel({ hub: { hub_lacing_policy: 'Use Manual Override Field', hub_manual_cross_value: '2.75', hub_type: 'Hook Flange' }, count: '28h' });
  assert.deepEqual(t.crossPattern, { left: 2.75, right: 2.75 }); assert.equal(t.alert, 'Hub policy override applied. Using 2.75-cross.');
  const three = wheel({ hub: { hub_lacing_policy: 'Use Manual Override Field', hub_manual_cross_value: '3' } });
  assert.deepEqual(three.crossPattern, { left: 3, right: 3 });
  const steelZero = wheel({ vendor: 'Sapim', hub: { hub_lacing_policy: 'Use Manual Override Field', hub_manual_cross_value: '0' } });
  assert.deepEqual(steelZero.crossPattern, { left: 0, right: 0 }, 'steel with a manual 0 stays radial');
});

test('Berd wheels that were never radial are byte-identical to before: rear, front disc, front over 24 holes, the Hook Flange hub with its own cross', () => {
  // these cases never entered the radial rule, so cross and alert are the engine's standard ones (2 below 28 holes, 3 from 28)
  const rear = wheel({ pos: 'rear', brake: 'Rim Brake' }); assert.deepEqual(rear.crossPattern, { left: 2, right: 2 }); assert.equal(rear.alert, null);
  const disc = wheel({ brake: 'Centerlock' }); assert.deepEqual(disc.crossPattern, { left: 2, right: 2 }); assert.equal(disc.alert, null);
  const many = wheel({ count: '28h' }); assert.deepEqual(many.crossPattern, { left: 3, right: 3 }); assert.equal(many.alert, null);
});

test('Berd on 16, 18, 20 holes (Hope RS4, Phil Wood): 1-cross on every one', () => {
  for (const count of ['16h', '18h', '20h', '24h']) { const w = wheel({ count }); assert.deepEqual(w.crossPattern, { left: 1, right: 1 }, count); }
});

// ---- the flag in the engine ------------------------------------------------------------------------------------------------------------------------
test('flag in the engine: with Berd spokes `no` and `check` put berdFlag in the wheel inputs (hub name and note); ok, inserts, blank, junk and no field put nothing; steel spokes never', () => {
  for (const v of ['no', 'check']) { const w = wheel({ hub: { berd_compatible: v, berd_note: 'Reason here' } }); assert.deepEqual(w.inputs.berdFlag, { flag: v, note: 'Reason here', hub: 'Test Hub' }); }
  for (const v of ['ok', 'inserts', '', 'maybe']) assert.equal('berdFlag' in wheel({ hub: { berd_compatible: v, berd_note: 'x' } }).inputs, false, v);
  assert.equal('berdFlag' in wheel().inputs, false, 'no metafield at all');
  assert.equal('berdFlag' in wheel({ vendor: 'Sapim', hub: { berd_compatible: 'no', berd_note: 'x' } }).inputs, false, 'steel spokes: nothing');
});

test('the flag changes no length and no lacing', () => {
  const a = wheel(), b = wheel({ hub: { berd_compatible: 'no', berd_note: 'x' } });
  assert.deepEqual([a.crossPattern, a.alert, a.lengths], [b.crossPattern, b.alert, b.lengths]);
});

// ---- the whole webhook: note WARNINGS, red box, subject --------------------------------------------------------------------------------------------
function berdOrder(hubExtra) {
  const build = preconfiguredBuild(); const berd = { vendor: 'Berd', title: 'Berd PolyLight Spokes', variantTitle: 'Black Berd / -', selectedOptions: [{ name: 'Color', value: 'Black Berd' }, { name: 'Length', value: '-' }] };
  build.components.frontSpokes = { ...build.components.frontSpokes, ...berd }; build.components.rearSpokes = { ...build.components.rearSpokes, ...berd };
  const mf = preconfiguredMetafields(); mf[PRE.spokes] = { ...mf[PRE.spokes], spoke_model_group: 'Berd PolyLight', spoke_hub_interface: 'All', deduct_length_stock: 'No' };
  mf[PRE.frontHub] = { ...mf[PRE.frontHub], ...(hubExtra || {}) };
  return { order: preconfiguredOrder({ build }), mock: preconfiguredMock(mf) };
}
const run = ({ order, mock }) => runWebhook(INDEX, 'orders/create', order, { mock: createMock(mock) });
const html = (r) => r.emails.map((e) => e.html).join('\n');

test('webhook: a Berd order on a hub flagged `no` gets the sentence in the note WARNINGS, the red box on the email and ACTION REQUIRED; lengths unchanged', async () => {
  const base = await run(berdOrder());
  const r = await run(berdOrder({ berd_compatible: 'no', berd_note: 'Bolt holes sit in line with spoke holes' }));
  const S = 'Front hub Test Hub 240 SP Front Hub - Centerlock - 12x100mm is flagged as not compatible with Berd spokes. Bolt holes sit in line with spoke holes. Check this wheel with Berd before building it.';
  assert.equal(r.status, 200);
  assert.ok(r.note.includes(`WARNINGS:\n- ${S}`), 'note WARNINGS');
  assert.ok(html(r).includes(`<strong>Check this order by hand:</strong> ${S}</p>`), 'red box');
  assert.equal(r.emails[0].subject, 'ACTION REQUIRED: Spoke Calculation Complete for Order #90301');
  assert.equal(r.note.replace(/\n\nWARNINGS:\n- .*$/s, ''), base.note, 'apart from the warning the note is the unflagged note');
  assert.deepEqual(r.inventoryAdjustments, base.inventoryAdjustments);
});

test('webhook: `check` says so in its own words; ok, inserts, blank and no metafield give an order byte-identical to the unflagged one', async () => {
  const base = await run(berdOrder());
  assert.equal(/WARNINGS|Check this order by hand/.test(base.note + html(base)), false); assert.equal(/^ACTION REQUIRED/.test(base.emails[0].subject), false);
  const c = await run(berdOrder({ berd_compatible: 'check', berd_note: 'Ask Berd' }));
  assert.ok(c.note.includes('WARNINGS:\n- Front hub Test Hub 240 SP Front Hub - Centerlock - 12x100mm is flagged to be checked with Berd before building with Berd spokes. Ask Berd.'));
  for (const v of ['ok', 'inserts', '']) { const r = await run(berdOrder({ berd_compatible: v, berd_note: 'x' })); assert.equal(r.note, base.note, v); assert.equal(html(r), html(base), v); assert.equal(r.emails[0].subject, base.emails[0].subject, v); }
});

test('webhook: the same flag on a steel-spoke order says nothing', async () => {
  const build = preconfiguredBuild(); const mf = preconfiguredMetafields(); mf[PRE.frontHub] = { ...mf[PRE.frontHub], berd_compatible: 'no', berd_note: 'x' };
  const flagged = await run({ order: preconfiguredOrder({ build }), mock: preconfiguredMock(mf) });
  const plain = await run({ order: preconfiguredOrder({ build: preconfiguredBuild() }), mock: preconfiguredMock() });
  assert.equal(flagged.note, plain.note); assert.equal(html(flagged), html(plain)); assert.equal(flagged.emails[0].subject, plain.emails[0].subject);
});
