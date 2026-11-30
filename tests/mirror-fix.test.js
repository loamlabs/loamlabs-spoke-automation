// Spoke Color Studio mirror fix (Jerry's real order #1479, Nov 2026): the PICTURES are drawn left to right the other way round, nothing else changes.
// Run with: npm test   (or node --test tests/mirror-fix.test.js)
//   1. position: the near-side spoke next to the valve that Jerry starts with is RIGHT of the stem on every face of every wheel (order #1479 as the worked example)
//   2. pure reflection: against the picture code before the fix (git, MIRROR_BEFORE_REF) every spoke line is x -> width - x, everything else identical
//   3. data unchanged: geometry() equals the geometry saved from the real order (and the theme's), the spoke numbers equal the numbers before the fix (version 1 and 2)
//   4. arrows unchanged (drive face clockwise, rotor face counter-clockwise), FINAL_CROSS_TOP unchanged
//   5. the numbering rule sentences say RIGHT (the real wheel) and no longer say LEFT
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { geometry } from '../_lib/studio-geometry.js';
import { wheelSvg, FINAL_CROSS_TOP } from '../_lib/wheel-svg.js';
import { numberSpokes, NUMBERING, NUMBERING_JERRY } from '../_lib/spoke-numbering.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const MIRROR_BEFORE_REF = '36bfc67'; // origin/main when the fix was made: the picture code and the numbering code as they were
const FX = JSON.parse(fs.readFileSync(path.join(here, 'fixtures', 'order-1479-studio.json'), 'utf8'));
const J = (x) => JSON.parse(JSON.stringify(x));
const HEX = { Silver: '#c3c8cf', Black: '#1d1f23', Red: '#d0262b', Blue: '#1f5fbf' };

// the code before the fix, from git, with its relative imports pointed at this checkout's _lib so it runs from a temp folder
async function before() {
  let tmp;
  try {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mirror-before-'));
    const lib = (f) => pathToFileURL(path.join(root, '_lib', f)).href;
    const show = (f) => execFileSync('git', ['show', `${MIRROR_BEFORE_REF}:_lib/${f}`], { cwd: root, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 }).toString().split('\r\n').join('\n');
    fs.writeFileSync(path.join(tmp, 'package.json'), '{"type":"module"}');
    fs.writeFileSync(path.join(tmp, 'wheel-svg.js'), show('wheel-svg.js').replace(/from '\.\/([\w-]+\.js)'/g, (m, f) => `from '${lib(f)}'`));
    fs.writeFileSync(path.join(tmp, 'spoke-numbering.js'), show('spoke-numbering.js'));
    const svg = await import(pathToFileURL(path.join(tmp, 'wheel-svg.js')).href), num = await import(pathToFileURL(path.join(tmp, 'spoke-numbering.js')).href);
    return { wheelSvg: svg.wheelSvg, numberSpokes: num.numberSpokes, NUMBERING: num.NUMBERING, NUMBERING_JERRY: num.NUMBERING_JERRY, cleanup: () => fs.rmSync(tmp, { recursive: true, force: true }) };
  } catch (e) { if (tmp) fs.rmSync(tmp, { recursive: true, force: true }); return null; }
}

const wheel = (n, nd, cd, nr, cr) => ({ hubColor: 'Silver', erd: 590, rimHoles: n, drive: { n: nd, pcd: 56, cross: cd }, rotor: { n: nr, pcd: 56, cross: cr }, sideLabels: { drive: 'Right side', rotor: 'Left side' } });
const SAMPLES = {
  '24h 2x': { f: wheel(24, 12, 2, 12, 2), r: wheel(24, 12, 2, 12, 2) },
  '28h 3x': { f: wheel(28, 14, 3, 14, 3), r: wheel(28, 14, 3, 14, 3) },
  '32h 3x': { f: wheel(32, 16, 3, 16, 3), r: wheel(32, 16, 3, 16, 3) },
  '36h 4x': { f: wheel(36, 18, 4, 18, 4), r: wheel(36, 18, 4, 18, 4) },
  '24h 2:1': { f: wheel(24, 8, 1.4, 16, 3.5), r: wheel(24, 16, 3.5, 8, 1.4) }
};
const colorsFor = (cfgW) => { const names = ['Silver', 'Black', 'Red', 'Blue']; return { drive: Array.from({ length: cfgW.drive.n }, (_, k) => HEX[names[k % 4]]), rotor: Array.from({ length: cfgW.rotor.n }, (_, k) => HEX[names[(k + 2) % 4]]) }; };
const render = (svgFn, cfgW, g, colorsHex, pov, size = 600) => svgFn({ config: cfgW, geom: g, colorsHex, hubHex: '#222222', pov, sides: ['drive', 'rotor'], size });
const widthOf = (svg) => +/<svg[^>]* width="([\d.]+)"/.exec(svg)[1];
// the core line of each spoke by side (the line after the thin edge line), with its stroke
const spokes = (svg) => {
  const out = [];
  for (const g of svg.matchAll(/<g data-side="(drive|rotor)">([\s\S]*?)<\/g>/g)) {
    for (const m of g[2].matchAll(/<line x1="([-\d.]+)" y1="([-\d.]+)" x2="([-\d.]+)" y2="([-\d.]+)" stroke="#8e939a"[^>]*\/><line x1="([-\d.]+)" y1="([-\d.]+)" x2="([-\d.]+)" y2="([-\d.]+)" stroke="(#[0-9a-fA-F]{6})"/g)) {
      out.push({ side: g[1], x1: +m[1], y1: +m[2], x2: +m[3], y2: +m[4], stroke: m[9].toLowerCase() });
    }
  }
  return out;
};
const reflectLines = (svg) => { const W = widthOf(svg); return svg.replace(/(<line x1=")([-\d.]+)(" y1="[-\d.]+" x2=")([-\d.]+)(")/g, (m, a, x1, b, x2, c) => `${a}${(W - +x1).toFixed(2)}${b}${(W - +x2).toFixed(2)}${c}`); };
const tok = (s) => s.split(/(-?\d+\.?\d*)/);

test('FINAL_CROSS_TOP is left exactly as it was', () => { assert.equal(FINAL_CROSS_TOP, 'trailing'); });

test('geometry() of order #1479 equals the geometry saved from the order (and from the theme): the data under the pictures did not move', () => {
  assert.deepEqual(J(geometry(J(FX.cfg))), FX.geometryBefore);
});

test('order #1479: each wheel has two Black spokes (drive k=8 rim 187.5, rotor k=3 rim 172.5); near-side black is RIGHT of the valve and far-side black LEFT on both faces of both wheels', () => {
  const g = J(geometry(J(FX.cfg)));
  for (const pos of ['front', 'rear']) {
    assert.equal(FX.studio.spokes[pos].drive[8], 'Black'); assert.equal(FX.studio.spokes[pos].rotor[3], 'Black');
    const colorsHex = { drive: FX.studio.spokes[pos].drive.map((n) => HEX[n]), rotor: FX.studio.spokes[pos].rotor.map((n) => HEX[n]) };
    for (const pov of ['rotor', 'drive']) {
      const svg = render(wheelSvg, FX.cfg.wheels[pos], g[pos], colorsHex, pov), c = widthOf(svg) / 2, blacks = spokes(svg).filter((s) => s.stroke === '#1d1f23');
      assert.equal(blacks.length, 2, `${pos} ${pov}: two black spokes`);
      const near = blacks.find((s) => s.side === pov), far = blacks.find((s) => s.side !== pov);
      assert.ok(near.x2 > c && near.y2 > c, `${pos} ${pov} face: near black right of the valve (${near.x2}, ${near.y2})`);
      assert.ok(far.x2 < c && far.y2 > c, `${pos} ${pov} face: far black left of the valve (${far.x2})`);
    }
  }
});

test('position on every sample: a spoke is drawn right of the centre line exactly when its stored rim angle says so (rotor face: sin > 0, drive face: sin < 0), and keeps its color', () => {
  let n = 0;
  for (const [name, w] of Object.entries(SAMPLES)) {
    const g = J(geometry({ autoValvePhase: true, wheels: { front: w.f, rear: w.r } }));
    for (const [pos, cfgW] of [['front', w.f], ['rear', w.r]]) {
      const colorsHex = colorsFor(cfgW);
      for (const pov of ['drive', 'rotor']) {
        const svg = render(wheelSvg, cfgW, g[pos], colorsHex, pov), c = widthOf(svg) / 2, list = spokes(svg);
        for (const side of ['drive', 'rotor']) {
          const mine = list.filter((s) => s.side === side);
          assert.equal(mine.length, g[pos][side].length, `${name} ${pos} ${pov} ${side}`);
          const byColorCount = (arr) => arr.reduce((m, h) => (m[h] = (m[h] || 0) + 1, m), {});
          assert.deepEqual(byColorCount(mine.map((s) => s.stroke)), byColorCount(colorsHex[side].map((h) => h.toLowerCase())), `${name} ${pos} ${pov} ${side}: same colors`);
          // each stored rim angle must be drawn on the side of the centre line the mirrored rule says: match drawn ends to stored angles by distance
          const want = g[pos][side].map((p) => ({ right: pov === 'rotor' ? Math.sin(p.rim * Math.PI / 180) > 1e-6 : Math.sin(p.rim * Math.PI / 180) < -1e-6, left: pov === 'rotor' ? Math.sin(p.rim * Math.PI / 180) < -1e-6 : Math.sin(p.rim * Math.PI / 180) > 1e-6 }));
          assert.equal(mine.filter((s) => s.x2 > c + 1e-6).length, want.filter((q) => q.right).length, `${name} ${pos} ${pov} ${side}: spokes right of the valve`);
          assert.equal(mine.filter((s) => s.x2 < c - 1e-6).length, want.filter((q) => q.left).length, `${name} ${pos} ${pov} ${side}: spokes left of the valve`);
          n += mine.length;
        }
      }
    }
  }
  assert.ok(n > 500, 'checked ' + n + ' spokes');
});

test('pure reflection: against the picture code before the fix every spoke line is x -> width - x and everything else (rim, hub, valve, arrow, colors, order) is identical, 24 / 28 / 32 / 36 holes, 2:1, both faces', async (t) => {
  const old = await before();
  if (!old) { t.skip(`commit ${MIRROR_BEFORE_REF} is not available in this checkout`); return; }
  try {
    let images = 0, lines = 0;
    const all = { ...SAMPLES, '1479': { f: FX.cfg.wheels.front, r: FX.cfg.wheels.rear } };
    for (const [name, w] of Object.entries(all)) {
      const g = J(geometry({ autoValvePhase: true, wheels: { front: w.f, rear: w.r } }));
      for (const [pos, cfgW] of [['front', w.f], ['rear', w.r]]) for (const pov of ['drive', 'rotor']) for (const size of [240, 600]) {
        const colorsHex = name === '1479' ? { drive: FX.studio.spokes[pos].drive.map((x) => HEX[x]), rotor: FX.studio.spokes[pos].rotor.map((x) => HEX[x]) } : colorsFor(cfgW);
        const a = render(old.wheelSvg, cfgW, g[pos], colorsHex, pov, size), b = render(wheelSvg, cfgW, g[pos], colorsHex, pov, size);
        const exp = tok(reflectLines(a)), got = tok(b);
        assert.equal(got.length, exp.length, `${name} ${pos} ${pov} ${size}: same structure`);
        for (let j = 0; j < exp.length; j += 2) assert.equal(got[j], exp[j], `${name} ${pos} ${pov} ${size}: same text`);
        for (let j = 1; j < exp.length; j += 2) assert.ok(Math.abs(+exp[j] - +got[j]) <= 0.011, `${name} ${pos} ${pov} ${size}: number ${exp[j]} vs ${got[j]}`);
        images++; lines += spokes(b).length;
      }
    }
    assert.ok(images >= 48 && lines > 1000, `images ${images}, spokes ${lines}`);
  } finally { old.cleanup(); }
});

test('the spoke numbers are exactly what they were (version 1 and version 2) for every sample and order #1479; only the rule sentences changed', async (t) => {
  const old = await before();
  if (!old) { t.skip(`commit ${MIRROR_BEFORE_REF} is not available in this checkout`); return; }
  try {
    let n = 0;
    const all = { ...SAMPLES, '1479': { f: FX.cfg.wheels.front, r: FX.cfg.wheels.rear } };
    for (const [name, w] of Object.entries(all)) {
      const g = J(geometry({ autoValvePhase: true, wheels: { front: w.f, rear: w.r } }));
      for (const pos of ['front', 'rear']) {
        const colors = { drive: g[pos].drive.map((_, k) => 'c' + k), rotor: g[pos].rotor.map((_, k) => 'c' + k) };
        assert.deepEqual(numberSpokes({ position: pos, geom: g[pos], colors }), old.numberSpokes({ position: pos, geom: g[pos], colors }), `${name} ${pos} v1`);
        assert.deepEqual(numberSpokes({ position: pos, geom: g[pos], colors, numbering: NUMBERING_JERRY }), old.numberSpokes({ position: pos, geom: g[pos], colors, numbering: old.NUMBERING_JERRY }), `${name} ${pos} v2`);
        n++;
      }
    }
    assert.ok(n >= 12);
    // the settings objects differ in the rule text only
    const strip = (o) => ({ ...o, rule: undefined });
    assert.deepEqual(strip(NUMBERING), strip(old.NUMBERING)); assert.deepEqual(strip(NUMBERING_JERRY), strip(old.NUMBERING_JERRY));
    assert.notEqual(NUMBERING.rule, old.NUMBERING.rule); assert.notEqual(NUMBERING_JERRY.rule, old.NUMBERING_JERRY.rule);
  } finally { old.cleanup(); }
  // worked example, order #1479 (spoke 1 and spoke 2 are the two black spokes that flank the valve)
  const g = J(geometry(J(FX.cfg)));
  const black = (pos) => { const colors = { drive: FX.studio.spokes[pos].drive, rotor: FX.studio.spokes[pos].rotor }; return numberSpokes({ position: pos, geom: g[pos], colors }).filter((s) => s.color === 'Black').map((s) => `${s.side}:${s.k}=${s.number}`); };
  assert.deepEqual(black('front').sort(), ['drive:8=1', 'rotor:3=2']);
  assert.deepEqual(black('rear').sort(), ['drive:8=2', 'rotor:3=1']);
});

test('arrows: the drive face toward you shows a clockwise arrow, the rotor face a counter-clockwise arrow, as before', () => {
  const g = J(geometry(J(FX.cfg)));
  for (const pos of ['front', 'rear']) {
    const colorsHex = { drive: FX.studio.spokes[pos].drive.map((n) => HEX[n]), rotor: FX.studio.spokes[pos].rotor.map((n) => HEX[n]) };
    assert.match(render(wheelSvg, FX.cfg.wheels[pos], g[pos], colorsHex, 'drive'), /data-roll="cw"/);
    assert.match(render(wheelSvg, FX.cfg.wheels[pos], g[pos], colorsHex, 'rotor'), /data-roll="ccw"/);
  }
});

test('the numbering rule sentences say what the real wheel shows: first spoke to the RIGHT of the valve, counter-clockwise on the high-tension side; no "left of the valve" is left', () => {
  for (const rule of [NUMBERING.rule, NUMBERING_JERRY.rule]) { assert.match(rule, /right of the valve/); assert.doesNotMatch(rule, /left of the valve/i); }
  assert.match(NUMBERING.rule, /counter-clockwise as seen from that side/);
  assert.match(NUMBERING_JERRY.rule, /spoke 2 is the first spoke to the right of the valve, then 4, 6, 8 \.\.\. counter-clockwise/);
});
