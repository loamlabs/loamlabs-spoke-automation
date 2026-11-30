// SPOKE NUMBERING, TRUDI ORDER (version 3, Jerry Nov 29 2026, the numbering of his TRUDI truing station). Run with: npm test
//   HIGH-tension side toward you, valve at the bottom: the first spoke LEFT of the valve is spoke 1 (a LOW-tension spoke); spoke 2 is the next one clockwise (further left), a HIGH-tension spoke;
//   odd = low tension, even = high tension; the spoke RIGHT of the valve is the LAST number (24 on a 24h wheel). High tension side: front = rotor side, rear = drive side.
// The tests read the finished picture of the high-tension face (the mirrored picture the Studio and the email draw), find the spokes left and right of the valve there, and compare with the numbers.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NUMBERING, NUMBERING_JERRY, NUMBERING_TRUDI, numberSpokes, numberingFor } from '../_lib/spoke-numbering.js';
import { geometry } from '../_lib/studio-geometry.js';
import { wheelSvg } from '../_lib/wheel-svg.js';
import { buildOrderSheet } from '../_lib/order-sheet.js';
import { loadSample } from './helpers/webhook-harness.mjs';
import { findSystemBuildRecipe, systemWheels } from '../_lib/system-build.js';
import { findStandardStudioRecipe, standardWheels } from '../_lib/standard-build.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const J = (x) => JSON.parse(JSON.stringify(x));
const order1466 = () => JSON.parse(fs.readFileSync(path.join(here, 'fixtures', 'order-1466.json'), 'utf8'));
const FX = JSON.parse(fs.readFileSync(path.join(here, 'fixtures', 'order-1479-studio.json'), 'utf8'));
const HIGH = { front: 'rotor', rear: 'drive' };
const SIZE = 600, C0 = SIZE / 2;

// the 1:1 and 2:1 wheels of every System and Standard sample order, as the pipeline draws them
const wheels = [];
for (const [kind, dir] of [['system', 'system'], ['standard', 'standard']]) {
  const names = fs.readdirSync(path.join(root, 'samples', dir)).filter((f) => (kind === 'standard' ? /^std-.*\.json$/ : /\.json$/).test(f)).map((f) => f.replace(/\.json$/, ''));
  const seen = new Set();
  for (const name of names) {
    const order = loadSample(kind, name);
    const ws = kind === 'system' ? systemWheels(findSystemBuildRecipe(order).recipe, null, order) : standardWheels(findStandardStudioRecipe(order).recipe, new Map(Object.entries(order._sample.metafields)), order);
    for (const w of ws) {
      const id = `${kind} ${w.position} ${w.config.rimHoles}h ${w.config.drive.n}/${w.config.rotor.n} ${w.config.drive.cross}/${w.config.rotor.cross}`;
      if (seen.has(id)) continue; seen.add(id);
      const geom = geometry(w.standard === true ? { autoValvePhase: true, wheels: { [w.position]: w.config } } : { wheels: { [w.position]: w.config } })[w.position];
      wheels.push({ id, kind, position: w.position, config: w.config, geom, standard: w.standard === true });
    }
  }
}
// order #1479
const g1479 = J(geometry(J(FX.cfg)));
for (const position of ['front', 'rear']) wheels.push({ id: `#1479 ${position} 24h`, kind: 'order', position, config: FX.cfg.wheels[position], geom: g1479[position], standard: true, colors: { drive: FX.studio.spokes[position].drive, rotor: FX.studio.spokes[position].rotor } });

const numbered = (w, numbering) => numberSpokes({ position: w.position, geom: w.geom, colors: w.colors || { drive: [], rotor: [] }, numbering });
const byKey = (list) => new Map(list.map((s) => [s.side + ':' + s.k, s]));

// the picture of the HIGH-tension face: for every drawn spoke, which hub hole it is and where its rim end is (left / right of the valve, how far round)
function highFacePicture(w) {
  const pov = HIGH[w.position], svg = wheelSvg({ config: w.config, geom: w.geom, colorsHex: { drive: [], rotor: [] }, hubHex: '#222222', pov, sides: ['drive', 'rotor'], size: SIZE, position: w.position, interlace: w.standard });
  const out = [];
  const drawn = (p) => (pov === 'rotor' ? p.rim : (360 - p.rim) % 360);
  const angDiff = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
  for (const m of svg.matchAll(/<g data-side="(drive|rotor)">([\s\S]*?)<\/g>/g)) {
    for (const l of m[2].matchAll(/<line x1="([-\d.]+)" y1="([-\d.]+)" x2="([-\d.]+)" y2="([-\d.]+)" stroke="#8e939a"[^>]*\/><line/g)) {
      const x2 = +l[3], y2 = +l[4], dir = ((Math.atan2(x2 - C0, -(y2 - C0)) * 180 / Math.PI) + 360) % 360;
      const k = w.geom[m[1]].map((p, i) => ({ i, d: angDiff(drawn(p), dir) })).sort((a, b) => a.d - b.d)[0].i;
      out.push({ side: m[1], k, x2, y2, dir });
    }
  }
  return out;
}

test('order #1479, the worked example: the two black spokes get TRUDI numbers 1 and 24 (front: drive 1, rotor 24; rear: rotor 1, drive 24); version 1 and 2 gave 1 and 2', () => {
  for (const position of ['front', 'rear']) {
    const w = wheels.find((x) => x.id === `#1479 ${position} 24h`);
    const black = (numbering) => numbered(w, numbering).filter((s) => s.color === 'Black').map((s) => `${s.side}:${s.k}=${s.number}`).sort();
    const t = black(NUMBERING_TRUDI);
    assert.deepEqual(t, position === 'front' ? ['drive:8=1', 'rotor:3=24'] : ['drive:8=24', 'rotor:3=1'], position + ' TRUDI');
    assert.deepEqual(black(NUMBERING), position === 'front' ? ['drive:8=1', 'rotor:3=2'] : ['drive:8=2', 'rotor:3=1'], position + ' version 1');
    assert.deepEqual(black(NUMBERING_JERRY), black(NUMBERING), position + ' version 2 is the same two spokes as version 1');
    // and in the picture of the high-tension face: spoke 1 is the spoke just LEFT of the valve, spoke 24 the spoke just RIGHT of it
    const pic = highFacePicture(w), num = byKey(numbered(w, NUMBERING_TRUDI));
    const left = pic.filter((s) => s.x2 < C0 && s.y2 > C0).sort((a, b) => Math.abs(a.dir - 180) - Math.abs(b.dir - 180))[0];
    const right = pic.filter((s) => s.x2 > C0 && s.y2 > C0).sort((a, b) => Math.abs(a.dir - 180) - Math.abs(b.dir - 180))[0];
    assert.equal(num.get(left.side + ':' + left.k).number, 1, position + ': first spoke left of the valve');
    assert.equal(num.get(right.side + ':' + right.k).number, 24, position + ': spoke right of the valve');
    assert.equal(num.get(left.side + ':' + left.k).high, false, 'spoke 1 is a low-tension spoke'); assert.equal(num.get(right.side + ':' + right.k).high, true, 'spoke 24 is a high-tension spoke');
  }
});

test('every 1:1 sample wheel (24 / 28 / 32 / 36 holes, System and Standard, front and rear): numbers 1..N once each, odd = low tension, even = high tension, and in the picture of the high-tension face they run clockwise (leftwards from the valve) 1, 2, 3 ... N', () => {
  let n = 0, firstLeftIsLow = 0, shifted = [];
  for (const w of wheels) {
    if (w.geom.drive.length !== w.geom.rotor.length) continue;
    const list = numbered(w, NUMBERING_TRUDI), N = list.length, hi = HIGH[w.position];
    assert.deepEqual(list.map((s) => s.number).sort((a, b) => a - b), Array.from({ length: N }, (_, i) => i + 1), `${w.id}: 1..N once each`);
    for (const s of list) assert.equal(s.number % 2 === 1, s.side !== hi, `${w.id}: spoke ${s.number} (${s.side}) odd = low, even = high`);
    // the picture of the high face: sorted clockwise from the valve (leftwards, up and over) the numbers go up by one
    const pic = highFacePicture(w), num = byKey(list);
    pic.forEach((s) => { s.d = ((s.dir - 180) % 360 + 360) % 360; s.n = num.get(s.side + ':' + s.k).number; });
    pic.sort((a, b) => a.d - b.d);
    const first = pic[0], last = pic[pic.length - 1];
    if (first.n === 1) firstLeftIsLow++; else shifted.push(w.id);
    // consecutive numbers round the rim, starting at spoke 1 (the first LOW spoke clockwise from the valve)
    const start = pic.findIndex((s) => s.n === 1);
    for (let c = 0; c < pic.length; c++) assert.equal(pic[(start + c) % pic.length].n, c + 1, `${w.id}: spoke ${c + 1} follows spoke ${c}`);
    assert.equal(last.n === N || shifted.includes(w.id), true, `${w.id}: the spoke right of the valve is the last number`);
    n++;
  }
  assert.ok(n >= 10, 'wheels checked: ' + n);
  assert.ok(firstLeftIsLow >= 9, `wheels where the first spoke left of the valve is spoke 1: ${firstLeftIsLow}`);
  // the wheel where the Studio's valve phase puts a HIGH spoke left of the valve (36h Standard rear): spoke 1 is the first LOW spoke clockwise, the high spoke left of the valve is the last number
  assert.ok(shifted.length <= 2, 'wheels where the literal rule cannot hold: ' + shifted.join(', '));
});

test('the TRUDI order against version 2 on the same spokes: spoke 1 is the same spoke, and every other spoke is counted the other way round (TRUDI = N + 2 - v2), on every wheel whose first spoke left of the valve is low', () => {
  let n = 0;
  for (const w of wheels) {
    if (w.geom.drive.length !== w.geom.rotor.length) continue;
    const t = byKey(numbered(w, NUMBERING_TRUDI)), v2 = numbered(w, NUMBERING_JERRY), N = v2.length;
    const first = [...t.values()].find((s) => s.number === 1), firstV2 = v2.find((s) => s.number === 1);
    const pic = highFacePicture(w).map((q) => ({ ...q, d: ((q.dir - 180) % 360 + 360) % 360 })).sort((x, y) => x.d - y.d);
    if (pic[0].side === HIGH[w.position]) continue; // the shifted wheel (a HIGH spoke is the first one left of the valve, see above): version 2 is not comparable there
    assert.equal(first.side + first.k, firstV2.side + firstV2.k, `${w.id}: spoke 1 is the same spoke`);
    for (const s of v2) assert.equal(t.get(s.side + ':' + s.k).number, s.number === 1 ? 1 : N + 2 - s.number, `${w.id} ${s.side} k${s.k}`);
    n++;
  }
  assert.ok(n >= 9, 'wheels compared: ' + n);
});

test('2:1 wheels (Solix 24h, unequal sides, the valve sits between two high-tension spokes) are NOT decided by the rule: each side keeps its own 1, 2, 3 ... exactly as version 1', () => {
  let n = 0;
  for (const w of wheels) {
    if (w.geom.drive.length === w.geom.rotor.length) continue;
    const a = numbered(w, NUMBERING_TRUDI), b = numbered(w, NUMBERING);
    assert.deepEqual(a.map((s) => [s.side, s.k, s.number, s.text]), b.map((s) => [s.side, s.k, s.number, s.text]), w.id);
    n++;
  }
  assert.ok(n >= 2, '2:1 wheels checked: ' + n);
});

test('settings and sheet: version 3 is the default, the rule sentence says what Jerry said, version 1 and 2 are untouched, SPOKE_NUMBERING_TRUDI=off brings version 1 back', () => {
  assert.equal(numberingFor({}), NUMBERING_TRUDI); assert.equal(NUMBERING_TRUDI.version, 3); assert.equal(NUMBERING_TRUDI.convention, 'trudi');
  assert.equal(numberingFor({ SPOKE_NUMBERING_TRUDI: ' OFF ' }), NUMBERING); assert.equal(numberingFor({ SPOKE_NUMBERING_TRUDI: 'no' }), NUMBERING_TRUDI);
  assert.match(NUMBERING_TRUDI.rule, /first spoke to the LEFT of the valve is spoke 1/); assert.match(NUMBERING_TRUDI.rule, /RIGHT of the valve is the last number \(24 on a 24h wheel\)/);
  assert.match(NUMBERING_TRUDI.rule, /Odd numbers are low-tension spokes, even numbers are high-tension spokes/);
  assert.equal(NUMBERING.version, 1); assert.equal(NUMBERING_JERRY.version, 2);
  const s = buildOrderSheet({ orderData: order1466(), calculatedAt: '2026-11-12T12:00:00.000Z' });
  assert.equal(s.numberingVersion, 3); assert.equal(s.numbering.label, 'numbering version 3, TRUDI order'); assert.equal(s.numbering.rule, NUMBERING_TRUDI.rule);
  for (const w of s.wheels) {
    const nums = w.spokes.map((p) => p.number).sort((a, b) => a - b); assert.deepEqual(nums, Array.from({ length: nums.length }, (_, i) => i + 1), `${w.position}: 1..N`);
    for (const p of w.spokes) assert.equal(p.number % 2 === 1, !p.high, `${w.position}: odd = low, even = high`);
    for (const side of ['drive', 'rotor']) { const ns = w.lists[side].map((i) => i.number); assert.deepEqual(ns, [...ns].sort((a, b) => a - b), `${w.position} ${side} list in number order`); }
  }
  const old = buildOrderSheet({ orderData: order1466(), calculatedAt: '2026-11-12T12:00:00.000Z', env: { SPOKE_NUMBERING_TRUDI: 'off' } });
  assert.equal(old.numberingVersion, 1);
  // only the numbers, the numbering header and the order the lists are in differ: same spokes, colors, sides, lengths
  for (let i = 0; i < s.wheels.length; i++) {
    assert.deepEqual(s.wheels[i].spokes.map((p) => [p.side, p.k, p.color, p.high]).sort(), old.wheels[i].spokes.map((p) => [p.side, p.k, p.color, p.high]).sort());
    assert.deepEqual({ ...s.wheels[i], spokes: null, lists: null }, { ...old.wheels[i], spokes: null, lists: null });
  }
});
