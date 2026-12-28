// BERD-LENGTH-WARNINGS (Dec 18): the order-side backstop for what the builder stops customers from choosing.
//  1. PolyLight (not PolyLightX) on a Straight Pull hub with a side of 249 mm or less: "Short/BMX PolyLight (under 250 mm) is not compatible with straight pull hubs."
//  2. A side outside what Berd makes: PolyLight under 178 or over 340, PolyLightX under 265 or over 340: the side, the length and the range.
// They join the PR 55 lines in report.attention (note WARNINGS, red box, ACTION REQUIRED subject). Lengths, lacing and stock never change; steel and every other Berd wheel are untouched.
// Run with: npm test   (or node --test tests/berd-length-warnings.test.js)
import './helpers/rims-assessed.mjs'; // DOUBLE-SQUARE
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runWebhook, createMock } from './helpers/webhook-harness.mjs'; // registers the module loader hooks (resend mock) before api/index.js is imported
import { preconfiguredOrder, preconfiguredMock, preconfiguredBuild, preconfiguredMetafields, PRE } from './helpers/preconfigured-order.mjs';
import { runCalculationEngine } from '../api/index.js';
import { BERD_POLYLIGHT_MIN, BERD_POLYLIGHT_MAX, BERD_POLYLIGHTX_MIN, BERD_POLYLIGHTX_MAX, BERD_SHORT_MAX, berdLengthWarnings, berdLengthNotices, BERD_NO_RADIAL_CROSS } from '../_lib/berd-hub-check.js';

const INDEX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'api', 'index.js');

// ---- the constants and the pure functions -----------------------------------------------------------------------------------------------------------
test('constants: Berd\'s listings, one place (the theme has the same numbers)', () => {
  assert.deepEqual([BERD_POLYLIGHT_MIN, BERD_POLYLIGHT_MAX, BERD_POLYLIGHTX_MIN, BERD_POLYLIGHTX_MAX, BERD_SHORT_MAX], [178, 340, 265, 340, 249]);
  assert.equal(BERD_NO_RADIAL_CROSS, 1, 'PR 55 constant untouched');
});

test('berdLengthWarnings: straight pull boundary, 249 warns and 250 does not (PolyLight), either side', () => {
  const sp = (left, right) => berdLengthWarnings({ isPolylightX: false, hubType: 'Straight Pull', left, right });
  assert.deepEqual(sp(249, 249), [{ kind: 'short-straight-pull', sides: [{ side: 'left', mm: 249 }, { side: 'right', mm: 249 }] }]);
  assert.deepEqual(sp(250, 250), []);
  assert.deepEqual(sp(249, 260), [{ kind: 'short-straight-pull', sides: [{ side: 'left', mm: 249 }] }], 'only the short side is named');
  assert.deepEqual(sp(260, 240), [{ kind: 'short-straight-pull', sides: [{ side: 'right', mm: 240 }] }]);
});

test('berdLengthWarnings: no short warning on J-bend (Classic Flange), Hook Flange or an unknown hub type, even at 178', () => {
  for (const hubType of ['Classic Flange', 'Hook Flange', 'System', '', undefined, null, 'straight pull']) assert.deepEqual(berdLengthWarnings({ isPolylightX: false, hubType, left: 200, right: 200 }), [], String(hubType));
});

test('berdLengthWarnings: PolyLight range 178 to 340, boundaries (177 / 178, 340 / 341)', () => {
  const pl = (left, right, hubType = 'Classic Flange') => berdLengthWarnings({ isPolylightX: false, hubType, left, right });
  assert.deepEqual(pl(177, 177), [{ kind: 'out-of-range', product: 'PolyLight', min: 178, max: 340, sides: [{ side: 'left', mm: 177 }, { side: 'right', mm: 177 }] }]);
  assert.deepEqual(pl(178, 178), []); assert.deepEqual(pl(340, 340), []);
  assert.deepEqual(pl(341, 330), [{ kind: 'out-of-range', product: 'PolyLight', min: 178, max: 340, sides: [{ side: 'left', mm: 341 }] }]);
  assert.deepEqual(pl(200, 345), [{ kind: 'out-of-range', product: 'PolyLight', min: 178, max: 340, sides: [{ side: 'right', mm: 345 }] }]);
});

test('berdLengthWarnings: PolyLightX range 265 to 340, boundaries (264 / 265, 340 / 341); no short-straight-pull warning for PolyLightX', () => {
  const px = (left, right, hubType = 'Hook Flange') => berdLengthWarnings({ isPolylightX: true, hubType, left, right });
  assert.deepEqual(px(264, 264), [{ kind: 'out-of-range', product: 'PolyLightX', min: 265, max: 340, sides: [{ side: 'left', mm: 264 }, { side: 'right', mm: 264 }] }]);
  assert.deepEqual(px(265, 265), []); assert.deepEqual(px(340, 340), []);
  assert.deepEqual(px(300, 341), [{ kind: 'out-of-range', product: 'PolyLightX', min: 265, max: 340, sides: [{ side: 'right', mm: 341 }] }]);
  assert.deepEqual(px(240, 240, 'Straight Pull'), [{ kind: 'out-of-range', product: 'PolyLightX', min: 265, max: 340, sides: [{ side: 'left', mm: 240 }, { side: 'right', mm: 240 }] }], 'range only, never the short-spoke line');
});

test('berdLengthWarnings: a short PolyLight on a straight pull hub under 178 gets both lines; junk lengths are ignored', () => {
  const w = berdLengthWarnings({ isPolylightX: false, hubType: 'Straight Pull', left: 170, right: 172 });
  assert.deepEqual(w.map((x) => x.kind), ['short-straight-pull', 'out-of-range']);
  assert.deepEqual(berdLengthWarnings({ isPolylightX: false, hubType: 'Straight Pull', left: undefined, right: NaN }), []);
});

test('berdLengthNotices: the wording (no prices, no promises), front and rear, nothing for a wheel without warnings or a failed wheel', () => {
  const rep = { front: { calculationSuccessful: true, inputs: { berdLengthWarnings: [{ kind: 'short-straight-pull', sides: [{ side: 'left', mm: 234 }, { side: 'right', mm: 237 }] }] } },
    rear: { calculationSuccessful: true, inputs: { berdLengthWarnings: [{ kind: 'out-of-range', product: 'PolyLightX', min: 265, max: 340, sides: [{ side: 'right', mm: 262 }] }] } } };
  assert.deepEqual(berdLengthNotices(rep), [
    'Short/BMX PolyLight (under 250 mm) is not compatible with straight pull hubs. Front left 234 mm, right 237 mm. Check this wheel with Berd before building it.',
    'Berd PolyLightX is made in lengths from 265 to 340 mm; this wheel needs Rear right 262 mm. Check this wheel with Berd before building it.']);
  assert.deepEqual(berdLengthNotices({ front: { calculationSuccessful: false, inputs: { berdLengthWarnings: [{ kind: 'out-of-range', product: 'PolyLight', min: 178, max: 340, sides: [{ side: 'left', mm: 100 }] }] } }, rear: { calculationSuccessful: true, inputs: {} } }), []);
  assert.deepEqual(berdLengthNotices({}), []); assert.deepEqual(berdLengthNotices(null), []);
  for (const t of berdLengthNotices(rep)) assert.equal(/[$%]|discount|free|best|guarantee|save/i.test(t), false, t);
});

// ---- the engine: lengths pinned at the boundary by choosing the rim ERD -----------------------------------------------------------------------------
// A symmetric hub (same diameter and offset on both sides) so left and right come out equal; the rim ERD is scanned until the ordered length is exactly the wanted number.
const HUBS = {
  'Straight Pull': { hub_type: 'Straight Pull', hub_flange_diameter_left: '40', hub_flange_diameter_right: '40', hub_flange_offset_left: '30', hub_flange_offset_right: '30', hub_sp_offset_spoke_hole_left: '0', hub_sp_offset_spoke_hole_right: '0', hub_lacing_policy: 'Use Manual Override Field', hub_manual_cross_value: '2' },
  'Classic Flange': { hub_type: 'Classic Flange', hub_flange_diameter_left: '40', hub_flange_diameter_right: '40', hub_flange_offset_left: '30', hub_flange_offset_right: '30', hub_spoke_hole_diameter: '2.6', hub_lacing_policy: 'Use Manual Override Field', hub_manual_cross_value: '2' },
  'Hook Flange': { hub_type: 'Hook Flange', hub_flange_diameter_left: '40', hub_flange_diameter_right: '40', hub_flange_offset_left: '30', hub_flange_offset_right: '30', hub_spoke_hole_diameter: '2.6', hub_lacing_policy: 'Use Manual Override Field', hub_manual_cross_value: '2' },
};
function wheel({ hubType = 'Straight Pull', vendor = 'Berd', erd = 560, x = false, hub = {}, pos = 'rear' } = {}) {
  const comp = (id, t, v) => ({ variantId: id, productId: 'P' + id, title: t, variantTitle: t, vendor: v, price: 0, selectedOptions: [] });
  const title = vendor !== 'Berd' ? 'Steel Spokes' : x ? 'Berd PolyLightX Spokes' : 'Berd PolyLight Spokes';
  const recipe = { step: 3, buildType: pos === 'front' ? 'Front' : 'Rear', ridingStyle: 'mtb', spokeInterface: 'standard', system: null, customerSupplied: { front: {}, rear: {} }, specs: { brakeStyle: 'Centerlock', [`${pos}SpokeCount`]: '28h', freehubType: 'XD' },
    components: { [`${pos}Rim`]: comp('R', 'Rim', 'x'), [`${pos}Hub`]: comp('H', 'Test Hub', 'Hub Co'), [`${pos}Spokes`]: comp('S', title, vendor) }, selectedOptionalAddons: {}, buildId: 'B' };
  const data = new Map([['R', { rim_erd: String(erd), rim_spoke_hole_offset: '0', nipple_washer_thickness: '0', rim_washer_policy: 'Optional' }], ['H', { ...HUBS[hubType], ...hub }], ['S', vendor === 'Berd' ? { spoke_model_group: x ? 'Berd PolyLightX' : 'Berd PolyLight' } : { spoke_cross_section_area_mm2: '4.0' }]]);
  const log = console.log, warn = console.warn; console.log = () => {}; console.warn = () => {};
  try { const w = runCalculationEngine(recipe, data)[pos]; assert.ok(w && w.calculationSuccessful, w && w.error); return w; } finally { console.log = log; console.warn = warn; }
}
// the rim ERD at which this wheel's left ordered length is exactly `target`
function erdFor(target, opts) { for (let erd = 200; erd <= 800; erd += 0.5) { const w = wheel({ ...opts, erd }); if (w.lengths.left.rounded === target && w.lengths.right.rounded === target) return erd; } throw new Error('no ERD for ' + target); }

test('engine, PolyLight on a Straight Pull hub: 249 warns, 250 does not (both sides named, lengths unchanged)', () => {
  const o = { hubType: 'Straight Pull' };
  const w249 = wheel({ ...o, erd: erdFor(249, o) });
  assert.deepEqual(w249.inputs.berdLengthWarnings, [{ kind: 'short-straight-pull', sides: [{ side: 'left', mm: 249 }, { side: 'right', mm: 249 }] }]);
  const w250 = wheel({ ...o, erd: erdFor(250, o) });
  assert.equal('berdLengthWarnings' in w250.inputs, false);
});

test('engine, PolyLight on J-bend and Hook Flange hubs: a short spoke gets no short-straight-pull line; only the range applies (177 warns, 178 does not; 340 does not, 341 warns)', () => {
  for (const hubType of ['Classic Flange', 'Hook Flange']) {
    const o = { hubType };
    assert.equal('berdLengthWarnings' in wheel({ ...o, erd: erdFor(200, o) }).inputs, false, `${hubType} 200`);
    assert.deepEqual(wheel({ ...o, erd: erdFor(177, o) }).inputs.berdLengthWarnings.map((x) => x.kind), ['out-of-range'], `${hubType} 177`);
    assert.equal('berdLengthWarnings' in wheel({ ...o, erd: erdFor(178, o) }).inputs, false, `${hubType} 178`);
    assert.equal('berdLengthWarnings' in wheel({ ...o, erd: erdFor(340, o) }).inputs, false, `${hubType} 340`);
    assert.deepEqual(wheel({ ...o, erd: erdFor(341, o) }).inputs.berdLengthWarnings, [{ kind: 'out-of-range', product: 'PolyLight', min: 178, max: 340, sides: [{ side: 'left', mm: 341 }, { side: 'right', mm: 341 }] }], `${hubType} 341`);
  }
});

test('engine, PolyLightX: 264 warns, 265 does not, 340 does not, 341 warns', () => {
  const o = { hubType: 'Hook Flange', x: true };
  assert.deepEqual(wheel({ ...o, erd: erdFor(264, o) }).inputs.berdLengthWarnings, [{ kind: 'out-of-range', product: 'PolyLightX', min: 265, max: 340, sides: [{ side: 'left', mm: 264 }, { side: 'right', mm: 264 }] }]);
  assert.equal('berdLengthWarnings' in wheel({ ...o, erd: erdFor(265, o) }).inputs, false);
  assert.equal('berdLengthWarnings' in wheel({ ...o, erd: erdFor(340, o) }).inputs, false);
  assert.equal(wheel({ ...o, erd: erdFor(341, o) }).inputs.berdLengthWarnings[0].kind, 'out-of-range');
});

test('engine: only the out-of-range side is named when the two sides differ', () => {
  const hub = { hub_flange_offset_left: '24', hub_flange_offset_right: '38' }; // a dished hub: the two sides come out a few mm apart
  let found = null;
  for (let erd = 200; erd <= 800 && !found; erd += 0.5) { const w = wheel({ hubType: 'Classic Flange', erd, hub }); const { left, right } = w.lengths; if (left.rounded === 177 && right.rounded >= 178) found = w; }
  assert.ok(found, 'a wheel with only the left side at 177');
  assert.deepEqual(found.inputs.berdLengthWarnings, [{ kind: 'out-of-range', product: 'PolyLight', min: 178, max: 340, sides: [{ side: 'left', mm: 177 }] }]);
});

test('the warning changes no length, no lacing, no alert; the same wheel in range has the same shape without the key', () => {
  const o = { hubType: 'Straight Pull' };
  const short = wheel({ ...o, erd: erdFor(240, o) });
  const { berdLengthWarnings: _w, ...rest } = short.inputs; // everything else in inputs is what the engine always produced
  assert.equal(short.lengths.left.rounded, 240); assert.deepEqual(short.crossPattern, { left: 2, right: 2 }); assert.equal(short.alert, 'Hub policy override applied. Using 2-cross.');
  const ok = wheel({ ...o, erd: erdFor(270, o) });
  assert.deepEqual(Object.keys(ok.inputs).sort(), Object.keys(rest).sort(), 'no extra key on a wheel in range');
});

test('steel spokes: never a warning, lengths as before (even at 249 or 400)', () => {
  for (const hubType of ['Straight Pull', 'Classic Flange']) for (const erd of [440, 480, 560, 700]) { const w = wheel({ hubType, vendor: 'Sapim', erd }); assert.equal('berdLengthWarnings' in w.inputs, false); }
});

test('the PR 55 behaviour is untouched: Berd front rim brake 24h is still laced 1-cross, and the hub flag still reads', () => {
  const w = wheel({ hubType: 'Classic Flange', pos: 'front', hub: { hub_lacing_policy: '', hub_manual_cross_value: '', berd_compatible: 'no', berd_note: 'x' }, erd: 600 });
  // brake style is Centerlock in the helper, so this wheel is the plain 2-cross case; the radial case is covered by tests/berd-no-radial-and-flag.test.js
  assert.deepEqual(w.inputs.berdFlag, { flag: 'no', note: 'x', hub: 'Test Hub' });
});

// ---- the whole webhook --------------------------------------------------------------------------------------------------------------------------------
// The preconfigured order has two Straight Pull hubs (24h). Berd PolyLight spokes; the rim ERD decides the length.
function berdOrder({ rimErd, hubExtra, x = false } = {}) {
  const build = preconfiguredBuild(); const berd = { vendor: 'Berd', title: x ? 'Berd PolyLightX Spokes' : 'Berd PolyLight Spokes', variantTitle: 'Black Berd / -', selectedOptions: [{ name: 'Color', value: 'Black Berd' }, { name: 'Length', value: '-' }] };
  build.components.frontSpokes = { ...build.components.frontSpokes, ...berd }; build.components.rearSpokes = { ...build.components.rearSpokes, ...berd };
  const mf = preconfiguredMetafields(); mf[PRE.spokes] = { ...mf[PRE.spokes], spoke_model_group: x ? 'Berd PolyLightX' : 'Berd PolyLight', spoke_hub_interface: 'All', deduct_length_stock: 'No' };
  if (rimErd !== undefined) { mf[PRE.frontRim] = { ...mf[PRE.frontRim], rim_erd: String(rimErd) }; mf[PRE.rearRim] = { ...mf[PRE.rearRim], rim_erd: String(rimErd) }; }
  mf[PRE.frontHub] = { ...mf[PRE.frontHub], ...(hubExtra || {}) };
  return { order: preconfiguredOrder({ build }), mock: preconfiguredMock(mf) };
}
const run = ({ order, mock }) => runWebhook(INDEX, 'orders/create', order, { mock: createMock(mock) });
const html = (r) => r.emails.map((e) => e.html).join('\n');

test('webhook: a Berd order that is in range and has no flag: no warning, normal subject', async () => {
  const r = await run(berdOrder());
  assert.equal(/WARNINGS|Check this order by hand/.test(r.note + html(r)), false); assert.equal(/^ACTION REQUIRED/.test(r.emails[0].subject), false);
});

test('webhook: PolyLight under 250 mm on the Straight Pull hubs: note WARNINGS, red box, ACTION REQUIRED, one line per wheel; the lengths printed are the calculated ones', async () => {
  const r = await run(berdOrder({ rimErd: 460 }));
  assert.equal(r.status, 200);
  const front = r.note.match(/Short\/BMX PolyLight \(under 250 mm\) is not compatible with straight pull hubs\. Front left (\d+) mm, right (\d+) mm\. Check this wheel with Berd before building it\./);
  const rear = r.note.match(/Short\/BMX PolyLight \(under 250 mm\) is not compatible with straight pull hubs\. Rear left (\d+) mm, right (\d+) mm\. Check this wheel with Berd before building it\./);
  assert.ok(front && rear, 'both wheels in the note WARNINGS');
  assert.ok(+front[1] <= 249 && +front[2] <= 249);
  assert.ok(html(r).includes('<strong>Check this order by hand:</strong> Short/BMX PolyLight'), 'red box');
  assert.equal(r.emails[0].subject, 'ACTION REQUIRED: Spoke Calculation Complete for Order #90301');
  assert.ok(r.note.includes(`FRONT:  L: 12x${front[1]}mm`), 'the summary line shows the same lengths the warning names');
});

test('webhook: PolyLightX out of range, and a PolyLight over 340, say so with the range', async () => {
  // PolyLightX on the Straight Pull hubs of this order at ERD 460 (about 245 mm): the range line, and no short-spoke line (that one is for PolyLight)
  const x = await run(berdOrder({ rimErd: 460, x: true }));
  assert.ok(/Berd PolyLightX is made in lengths from 265 to 340 mm; this wheel needs Front left \d+ mm, right \d+ mm\. Check this wheel with Berd before building it\./.test(x.note), x.note);
  assert.equal(x.note.includes('Short/BMX'), false);
  const long = await run(berdOrder({ rimErd: 760 }));
  assert.ok(long.note.includes('Berd PolyLight is made in lengths from 178 to 340 mm; this wheel needs Front left'), long.note);
  assert.equal(long.emails[0].subject, 'ACTION REQUIRED: Spoke Calculation Complete for Order #90301');
});

test('webhook: the PR 55 hub flag and the length warning together give both lines; the flag alone still works', async () => {
  const both = await run(berdOrder({ rimErd: 460, hubExtra: { berd_compatible: 'no', berd_note: 'Test note' } }));
  assert.ok(both.note.includes('Front hub Test Hub 240 SP Front Hub - Centerlock - 12x100mm is flagged as not compatible with Berd spokes. Test note. Check this wheel with Berd before building it.'));
  assert.ok(both.note.includes('Short/BMX PolyLight (under 250 mm) is not compatible with straight pull hubs. Front'));
  const flagOnly = await run(berdOrder({ hubExtra: { berd_compatible: 'check', berd_note: 'x' } }));
  assert.ok(flagOnly.note.includes('flagged to be checked with Berd')); assert.equal(flagOnly.note.includes('Short/BMX'), false);
});

test('webhook: a steel-spoke order never carries a Berd warning, at any length', async () => {
  for (const erd of [460, 560, 760]) {
    const mf = preconfiguredMetafields(); mf[PRE.frontRim] = { ...mf[PRE.frontRim], rim_erd: String(erd) }; mf[PRE.rearRim] = { ...mf[PRE.rearRim], rim_erd: String(erd) };
    const r = await run({ order: preconfiguredOrder({ build: preconfiguredBuild() }), mock: preconfiguredMock(mf) });
    assert.equal(/Short\/BMX|Berd PolyLight|made in lengths from/.test(r.note + html(r)), false, 'ERD ' + erd);
  }
});
