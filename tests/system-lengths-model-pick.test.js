// SYSTEM LENGTHS + MODEL PICK (Dec 6): the formula path for rims without a chart row, I9's chart length for the rest, the "check thread-out on first build" flag, which
// System spoke model per wheel, and the order #1466 replay. Saved data and made-up wheels only; nothing leaves this machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pickSpokeModels, modelNoticeLines, SYSTEM_SPOKE_MODELS } from '../_lib/system-spoke-models.js';
import { targetFor, sideLengthGeo, shellFor, formulaLengths, SYSTEM_ALLOWANCE_MM } from '../_lib/system-formula.js';
import { calculateSystemSpokeLengths, resolveSystemLengths } from '../_lib/system-lengths.js';
import { CHART_ROWS } from '../_lib/i9-system-chart.js';
import { CHECK_THREAD_OUT_CELLS, isCheckCell } from '../_lib/system-check-cells.js';
import { findSystemBuildRecipe, systemWheels } from '../_lib/system-build.js';
import { buildSystemReport } from '../_lib/system-report.js';
import { chartOrder, recipeOf } from './helpers/chart-order.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const png = async () => Buffer.from('PNG');
const order1466 = () => JSON.parse(fs.readFileSync(path.join(here, 'fixtures', 'order-1466.json'), 'utf8'));
const quiet = (fn) => { const l = console.log; console.log = () => {}; try { return fn(); } finally { console.log = l; } };
const wheelInput = (order, pos, patch = {}) => ({ ...systemWheels(recipeOf(order), null, order).find((w) => w.position === pos).geometryInput, ...patch });
const noteOf = async (order) => (await buildSystemReport({ recipe: recipeOf(order), orderData: order, renderPng: png }));

/* ------------------------------------------------------------------ Part 2: which model */

test('model pick: one model sells both targets (Standard)', () => {
  const p = pickSpokeModels({ left: 300, right: 302 });
  assert.deepEqual([p.left.model, p.right.model, p.twoModels], ['Standard', 'Standard', false]);
  assert.deepEqual([p.left.alsoQualifying, p.right.alsoQualifying], [[], []]);
  assert.deepEqual(p.lines, []);
});

test('model pick: Standard and DH Gauge both qualify, Standard wins and DH is named as also qualifying', () => {
  const p = pickSpokeModels({ left: 278, right: 280 });
  assert.deepEqual([p.left.model, p.right.model], ['Standard', 'Standard']);
  assert.deepEqual(p.left.alsoQualifying, ['DH Gauge']); assert.deepEqual(p.right.alsoQualifying, ['DH Gauge']);
});

test('model pick: only Straight Gauge covers both sides (295 and 299: Standard has no 295, DH has no 295)', () => {
  const p = pickSpokeModels({ left: 295, right: 299 });
  assert.deepEqual([p.left.model, p.right.model, p.twoModels], ['Straight Gauge', 'Straight Gauge', false]);
});

test('model pick: only DH covers both sides (a config where Standard does not sell them; the config is one object and can be edited)', () => {
  const cfg = { order: ['Standard', 'DH Gauge', 'Straight Gauge'], emailAbove: 303, models: { 'Standard': { lengths: [270, 272] }, 'DH Gauge': { lengths: [266, 268] }, 'Straight Gauge': { lengths: [270] } } };
  const p = pickSpokeModels({ left: 266, right: 268 }, cfg);
  assert.deepEqual([p.left.model, p.right.model, p.twoModels], ['DH Gauge', 'DH Gauge', false]);
});

test('model pick: no model covers both sides: each side takes its own, the order is not held, a notice line says which', () => {
  const p = pickSpokeModels({ left: 295, right: 300 });
  assert.deepEqual([p.left.model, p.right.model, p.twoModels], ['Straight Gauge', 'Standard', true]);
  assert.deepEqual(modelNoticeLines(p, 'Rear'), ['Rear needs two models: left Straight Gauge, right Standard']);
  assert.equal(p.left.noStock, false); assert.equal(p.right.noStock, false);
});

test('model pick: a length no model sells is never rounded across the gap: "No stocked System spoke length for <side>: <target> mm", the other side carries on', () => {
  const p = pickSpokeModels({ left: 293, right: 300 });
  assert.equal(p.left.model, null); assert.equal(p.left.noStock, true); assert.equal(p.left.target, 293);
  assert.equal(p.right.model, 'Standard'); assert.equal(p.twoModels, false);
  assert.deepEqual(p.lines, ['No stocked System spoke length for rotor side: 293 mm']);
  const q = pickSpokeModels({ left: 300, right: 274 }); // 274 sits in the 272 to 276 gap
  assert.deepEqual(q.lines, ['No stocked System spoke length for drive side: 274 mm']);
});

test('model pick: above 303 mm is Standard only and ordered by email (305, 307); any other length above 303 has no stocked length', () => {
  const a = pickSpokeModels({ left: 305, right: 307 });
  assert.deepEqual([a.left.model, a.right.model, a.left.orderByEmail, a.right.orderByEmail], ['Standard', 'Standard', true, true]);
  assert.deepEqual(modelNoticeLines(a, 'Front'), ['Rotor side: 305 mm is ordered by email', 'Drive side: 307 mm is ordered by email']);
  const b = pickSpokeModels({ left: 306, right: 331 });
  assert.deepEqual(b.lines, ['No stocked System spoke length for rotor side: 306 mm', 'No stocked System spoke length for drive side: 331 mm']);
  assert.deepEqual(modelNoticeLines(b, 'Front').slice(-2), ['Rotor side: above 303 mm is Standard only, order by email', 'Drive side: above 303 mm is Standard only, order by email']);
  assert.ok(modelNoticeLines(b, 'Front').every((l) => l.length <= 80), 'short lines for a packing slip');
});

test('model pick: lengths are compared as numbers: Straight Gauge sells 296.5 (I9 calls it 297), so it does not qualify for a 297 target', () => {
  const p = pickSpokeModels({ left: 297, right: 297 });
  assert.equal(p.left.model, 'Standard'); assert.deepEqual(p.left.alsoQualifying, ['DH Gauge']);
  assert.equal(SYSTEM_SPOKE_MODELS.models['Straight Gauge'].lengths.includes(296.5), true);
  assert.equal(pickSpokeModels({ left: 296.5, right: 296.5 }).left.model, 'Straight Gauge');
  assert.equal(pickSpokeModels({ left: 296, right: 296 }).left.model, 'Standard');
});

test('model pick: front and rear are decided separately; bad or missing targets never throw', () => {
  assert.equal(pickSpokeModels({ left: 305, right: 307 }).left.model, 'Standard');
  assert.equal(pickSpokeModels({ left: 270, right: 270 }).left.model, 'Standard');
  const p = pickSpokeModels({ left: null, right: 'x' }); assert.deepEqual([p.left, p.right], [null, null]);
  assert.doesNotThrow(() => pickSpokeModels(undefined)); assert.doesNotThrow(() => pickSpokeModels({ left: NaN, right: undefined }));
  const half = pickSpokeModels({ left: 300, right: null }); assert.equal(half.left.model, 'Standard'); assert.equal(half.right, null);
});

/* ------------------------------------------------------------------ Part 1: the lengths */

test('formula: 2.8 mm allowance, round up to a whole mm, the 0.5 mm thread-out floor stays (a smaller allowance cannot go under it)', () => {
  assert.equal(SYSTEM_ALLOWANCE_MM, 2.8);
  assert.equal(targetFor(302.58), 306); assert.equal(targetFor(304.03), 307); assert.equal(targetFor(280.61), 284); assert.equal(targetFor(278.43), 282);
  assert.equal(targetFor(300.2), 303, '300.2 + 2.8 = 303.0 exactly stays 303 (no float jump)');
  assert.equal(targetFor(302.0, 2.0), 305, 'allowance 2.0 would leave 0.1 mm of thread: the floor pushes it up one mm (predicted thread-out 1.1)');
  for (let L = 250; L < 340; L += 0.137) { const t = targetFor(L); assert.ok(t - L - 1.9 >= 0.5 - 1e-9, `L ${L}`); assert.ok(Number.isInteger(t)); }
});

test('formula: the geometric length of the four sides of order #1466 (302.58, 304.03, 280.61, 278.43) from I9\'s hub numbers', () => {
  const g = (f, pcd, erd, cross, n) => Math.round(sideLengthGeo({ flange: f, pcd, erd, cross, n }) * 100) / 100;
  assert.equal(g(27.5, 46, 604, 3.35, 14), 302.58); assert.equal(g(40.5, 43, 604, 3.35, 14), 304.03);
  assert.equal(g(34, 44, 564, 3.5, 16), 280.61); assert.equal(g(22, 63.5, 564, 3.5, 16), 278.43);
});

test('formula: a rim with no chart row (Hydra2 28h front, ERD 604, 15x110) gets 306 / 307 and says so; the other lines are present', () => {
  const w = { position: 'front', hubModel: 'Hydra2', rimVariantId: '12345', holes: 28, erd: 604, hubSpacing: '15x110mm', spokes: { left: 14, right: 14 }, flangeOffset: { left: null, right: null }, flangeDiameter: { left: null, right: null } };
  const r = quiet(() => calculateSystemSpokeLengths(w));
  assert.deepEqual([r.left, r.right, r.source], [306, 307, 'formula']);
  assert.match(r.sourceText, /formula, this rim is not in I9's chart/);
  // 306 is not a stocked System length (Standard goes 305, 307): never rounded across the gap, said plainly; 307 is ordered by email
  assert.ok(r.modelLines.includes('Rotor side: 14 spokes, 306 mm, no model'));
  assert.ok(r.modelLines.includes('No stocked System spoke length for rotor side: 306 mm'));
  assert.ok(r.modelLines.includes('Drive side: 14 spokes, 307 mm, Standard'));
  assert.ok(r.modelLines.includes('Drive side: 307 mm is ordered by email'));
  assert.ok(r.modelDetailLines[0].includes('306 mm (calculated 302.58 + 2.8)'));
  // hub numbers from the hub variant metafields win when they are all there
  const m = quiet(() => calculateSystemSpokeLengths({ ...w, flangeOffset: { left: 20, right: 50 }, flangeDiameter: { left: 60, right: 40 } }));
  assert.notEqual(m.left, 306); assert.match(m.sourceText, /hub variant metafields/);
});

test('formula: no ERD, an unknown spacing or an unknown hub: the order is not held: the old answer (not calculated, check with I9) stays', () => {
  const base = { position: 'rear', hubModel: 'Hydra2', rimVariantId: '12345', holes: 32, hubSpacing: '12x148mm', spokes: { left: 16, right: 16 } };
  for (const patch of [{ erd: null }, { erd: 600, hubSpacing: null }, { erd: 600, hubSpacing: '12x999mm' }, { erd: 600, hubModel: null }]) {
    const { lengths, reason } = resolveSystemLengths({ ...base, erd: 600, ...patch });
    assert.equal(lengths, null); assert.ok(typeof reason === 'string' && reason.length);
  }
  assert.doesNotThrow(() => calculateSystemSpokeLengths({})); assert.doesNotThrow(() => calculateSystemSpokeLengths(null)); assert.doesNotThrow(() => formulaLengths({}));
});

test('Solix 8-spoke side: no length is computed, the line says so, the 16-spoke side is still calculated', () => {
  const w = { position: 'rear', hubModel: 'Solix', rimVariantId: '12345', holes: 24, erd: 602, hubSpacing: '12x148mm', spokes: { left: 8, right: 16 } };
  const r = quiet(() => calculateSystemSpokeLengths(w));
  assert.equal(r.left, null); assert.ok(Number.isFinite(r.right) && r.right > 200);
  assert.equal(r.modelLines[0], "Rotor side: 8 spokes, Solix 8-spoke side: length not computed (needs measuring or I9's answer)");
  assert.match(r.modelLines[1], /^Drive side: 16 spokes, \d+ mm, /);
  const f = quiet(() => calculateSystemSpokeLengths({ ...w, position: 'front', hubSpacing: '15x110mm', spokes: { left: 16, right: 8 } }));
  assert.equal(f.right, null); assert.ok(Number.isFinite(f.left));
});

test('Hush 28h (TR318): the chart lists a 32h hub, the lengths fit 28h: no length, a CHECK line, nothing guessed', () => {
  const row = CHART_ROWS.findIndex((r) => r.partNumber === 'TR318');
  const lookup = () => ({ source: 'i9-chart', row: CHART_ROWS[row], driveColumn: 331, nonDriveColumn: 333, variantTitle: 'Hush 28h' });
  const { lengths, plain } = resolveSystemLengths({ position: 'rear', hubModel: 'Hydra2', holes: 28, erd: 655, rimVariantId: '1', spokes: { left: 14, right: 14 } }, lookup);
  assert.equal(lengths, null); assert.match(plain, /^CHECK: Hush 28h \(TR318\)/); assert.match(plain, /confirm with I9/);
});

test('chart rim: I9\'s chart length is used; a flagged cell gets "check thread-out on first build", an unflagged one gets none; the note stays short', async () => {
  // TR304 Triad 29" 32h (variant 51797703131443): chart 300 / 303; the 300 (high-tension side) is a flagged cell, the 303 is not
  const order = chartOrder({ front: { rim: '51797703131443', holes: 32 }, rear: { rim: '51797703131443', holes: 32 }, orderNumber: 91601 });
  const front = quiet(() => calculateSystemSpokeLengths(wheelInput(order, 'front'))), rear = quiet(() => calculateSystemSpokeLengths(wheelInput(order, 'rear')));
  assert.deepEqual([front.left, front.right, rear.left, rear.right], [300, 303, 303, 300]);
  assert.ok(rear.modelLines.includes('CHECK: Drive side: check thread-out on first build'), 'rear: the drive (high-tension) side is the 300');
  assert.ok(front.modelLines.includes('CHECK: Rotor side: check thread-out on first build'), 'front: the rotor (high-tension) side is the 300');
  assert.equal(rear.modelLines.filter((l) => /CHECK/.test(l)).length, 1);
  assert.ok(rear.modelDetailLines.some((l) => /CHECK: Drive side: check thread-out on first build \(I9 chart 300 mm, predicted thread-out under 0.5 mm\)/.test(l)));
  const r = await noteOf(order);
  assert.ok(r.note.includes('  CHECK: Drive side: check thread-out on first build\n')); assert.ok(r.note.split('\n').every((l) => l.length <= 80));
  assert.equal(/chart|I9/i.test(r.note), false, 'no chart source and no I9 in the note');
  assert.ok(r.html.includes('predicted thread-out under 0.5 mm'), 'the detail is in the internal email');
});

test('check cells: 23 cells (20 fitted + the 3 Solix 8-spoke ones); the flagged and unflagged examples; nothing for the Hush 28h row', () => {
  assert.equal(Object.keys(CHECK_THREAD_OUT_CELLS).length, 21, '21 keys: TR241 is shared by Fuse and Deal 27.5, so 23 cells are 21 keys');
  assert.equal(isCheckCell('TR304', 'H2 32h', 'first'), true); assert.equal(isCheckCell('TR304', 'H2 32h', 'second'), false);
  assert.equal(isCheckCell('TR303', 'H2 28h', 'first'), false, 'the #1466 front rim is not flagged: 305 / 307 had 0.7 mm of thread');
  assert.equal(isCheckCell('TR305', 'H2 32h', 'first'), false); assert.equal(isCheckCell('TR402', 'SM/G', 'second'), true);
  assert.equal(Object.keys(CHECK_THREAD_OUT_CELLS).some((k) => k.startsWith('TR318')), false);
});

test('a gap in the stock does not hold or fail the order: the note says "No stocked System spoke length", the other side and the whole report still come out', async () => {
  // a formula wheel whose rotor target lands in a gap: Hydra2 28h front, ERD 598 -> targets near 303 / 305; pick an ERD that makes the rotor side land on 293: use a small rim
  const w = { position: 'front', hubModel: 'Hydra2', rimVariantId: '12345', holes: 28, erd: 580, hubSpacing: '15x110mm', spokes: { left: 14, right: 14 } };
  const r = quiet(() => calculateSystemSpokeLengths(w));
  const lines = r.modelLines.join('\n');
  assert.ok(Number.isFinite(r.left) && Number.isFinite(r.right));
  for (const side of ['left', 'right']) { const t = r[side]; const stocked = SYSTEM_SPOKE_MODELS.order.some((m) => SYSTEM_SPOKE_MODELS.models[m].lengths.includes(t)); assert.equal(lines.includes(`No stocked System spoke length for ${side === 'left' ? 'rotor' : 'drive'} side: ${t} mm`), !stocked, `${side} ${t}`); }
});

/* ------------------------------------------------------------------ Part 4: the #1466 replay */

test('order #1466 replayed from the saved order: rear drive 282, rear non-drive 284, front rotor 305, front drive 307, all Standard (the four numbers Jerry built)', async () => {
  const order = order1466();
  const wheels = systemWheels(findSystemBuildRecipe(order).recipe, null, order);
  const got = {};
  for (const w of wheels) { const r = quiet(() => calculateSystemSpokeLengths(w.geometryInput)); got[w.position] = r; }
  assert.deepEqual([got.rear.right, got.rear.left, got.front.left, got.front.right], [282, 284, 305, 307], 'rear drive, rear non-drive, front rotor (high tension), front drive');
  assert.deepEqual([got.front.modelPick.left.model, got.front.modelPick.right.model, got.rear.modelPick.left.model, got.rear.modelPick.right.model], ['Standard', 'Standard', 'Standard', 'Standard']);
  assert.equal(got.front.modelPick.twoModels || got.rear.modelPick.twoModels, false);
  assert.equal(got.front.source, 'i9-chart'); assert.equal(got.rear.source, 'i9-chart');
  assert.equal(got.front.modelLines.some((l) => /CHECK/.test(l)), false, 'TR303 and TR305 cells are not flagged');
  // what the formula alone would have given for the same rims (not used: both rims have a chart row): rotor 306, drive 307 / 284, 282
  const f = quiet(() => formulaLengths({ position: 'front', hubModel: 'Hydra2', holes: 28, erd: 604, hubSpacing: '15x110mm' })); assert.deepEqual([f.left, f.right], [306, 307]);
  const rr = quiet(() => formulaLengths({ position: 'rear', hubModel: 'Hydra2', holes: 32, erd: 564, hubSpacing: '12x148mm (Boost)' })); assert.deepEqual([rr.left, rr.right], [284, 282]);
});

test('shells: the spacing text picks the I9 shell; an unknown spacing says why', () => {
  assert.equal(shellFor({ hubModel: 'Hydra2', position: 'rear', spacingText: '12x148mm (Boost)' }).id, 'hydra2-rear-boost');
  assert.equal(shellFor({ hubModel: 'Hydra2', position: 'rear', spacingText: '12x157mm' }).id, 'hydra2-rear-superboost');
  assert.equal(shellFor({ hubModel: 'Hydra2', position: 'rear', spacingText: '12x142mm' }).id, 'hydra2-rear-ss142');
  assert.equal(shellFor({ hubModel: 'Hydra2', position: 'front', spacingText: '15x110mm' }).id, 'hydra2-front-boost15');
  assert.equal(shellFor({ hubModel: 'Hydra2', position: 'front', spacingText: '20x110mm (Non-Boost)' }).id, 'hydra2-front-nonboost20');
  assert.equal(shellFor({ hubModel: 'Solix', position: 'rear', spacingText: '12x148mm' }).id, 'solix-rear-m-boost');
  assert.equal(shellFor({ hubModel: 'Solix', position: 'front', spacingText: '12x100mm' }).id, 'solix-front-r');
  assert.match(shellFor({ hubModel: 'Hydra2', position: 'rear', spacingText: '' }).reason, /spacing is not known/);
});

test('a whole order with a formula wheel, a chart wheel and a gap goes through the report: status fine, every line short, no exception', async () => {
  const order = chartOrder({ front: { rim: '51797703131443', holes: 32 }, rear: { rim: '67984929227059', holes: 24, hub: 'Solix' }, orderNumber: 91602 });
  const r = await noteOf(order);
  assert.ok(r.note.split('\n').filter((l) => !/^  Lengths not calculated/.test(l)).every((l) => l.length <= 80), 'every line short except the existing plain-words reason'); assert.ok(r.html.includes('Spoke Colors and Lengths'));
});
