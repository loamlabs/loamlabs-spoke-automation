// KEY SPOKE valve phase (Jerry, Nov 30 2026): with the HIGH-tension side toward you and the valve at the bottom, the spoke RIGHT of the valve is a HIGH-tension spoke (his key spoke) and the spoke LEFT of it a LOW-tension
// spoke, on every wheel whatever the hole count (front: rotor is high, rear: drive). Run with: npm test
// 1. the vendored geometry obeys it for every 1:1 wheel 16 to 48 holes; 2. only the wheels that broke it changed (16, 20, 24, 28, 32, 40, 48 holes: byte-identical geometry and pictures);
// 3. TRUDI numbering then follows the literal rule with no fallback (spoke 1 left of the valve, the last number right of it), read on the finished picture; 4. same geometry as the theme (branch studio-valve-phase).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { geometry } from '../_lib/studio-geometry.js';
import { wheelSvg } from '../_lib/wheel-svg.js';
import { numberSpokes, NUMBERING_TRUDI } from '../_lib/spoke-numbering.js';
import { themeSource, loadStudio, themeSkipReason } from './helpers/theme-studio.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const BEFORE_REF = '45d46c2'; // studio-numbering head: the geometry before the valve phase fix
const J = (x) => JSON.parse(JSON.stringify(x));
const mod360 = (a) => ((a % 360) + 360) % 360;
const W = (n, c) => ({ hubColor: 'Silver', erd: 590, rimHoles: n, drive: { n: n / 2, pcd: 56, cross: c }, rotor: { n: n / 2, pcd: 56, cross: c }, sideLabels: { drive: 'Right side', rotor: 'Left side' } });
const COUNTS = [16, 18, 20, 22, 24, 26, 28, 30, 32, 34, 36, 38, 40, 42, 44, 46, 48];
const NEVER_CHANGE = [16, 20, 24, 28, 32, 40, 48];
const obeys = (g, pos) => {
  const hi = pos === 'front' ? 'rotor' : 'drive'; let first = null, last = null;
  for (const side of ['drive', 'rotor']) for (const p of g[side]) { const a = hi === 'rotor' ? p.rim : 360 - p.rim, d = mod360(a - 180); if (!first || d < first.d) first = { d, side }; if (!last || d > last.d) last = { d, side }; }
  return last.side === hi && first.side !== hi;
};
const cfgOf = (pos, c, N, auto) => ({ ...(auto ? { autoValvePhase: true } : {}), wheels: { [pos]: W(N, c) } });

async function before() {
  let tmp;
  try {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'valve-before-'));
    fs.writeFileSync(path.join(tmp, 'package.json'), '{"type":"module"}');
    fs.writeFileSync(path.join(tmp, 'studio-geometry.js'), execFileSync('git', ['show', `${BEFORE_REF}:_lib/studio-geometry.js`], { cwd: root, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 }));
    const m = await import(pathToFileURL(path.join(tmp, 'studio-geometry.js')).href);
    return { geometry: m.geometry, cleanup: () => fs.rmSync(tmp, { recursive: true, force: true }) };
  } catch (e) { if (tmp) fs.rmSync(tmp, { recursive: true, force: true }); return null; }
}

test('every 1:1 wheel, 16 to 48 holes, 0 to 4 crosses, front and rear, Standard and System: the key spoke is right of the valve on the high-tension face', () => {
  let n = 0;
  for (const N of COUNTS) for (const c of [0, 1, 2, 3, 4]) for (const pos of ['front', 'rear']) for (const auto of [true, false]) { assert.ok(obeys(J(geometry(cfgOf(pos, c, N, auto)))[pos], pos), `${N}h ${c}x ${pos} ${auto ? 'Standard' : 'System'}`); n++; }
  assert.equal(n, COUNTS.length * 20);
});

test('only the wheels that broke the rule changed: all of 16, 20, 24, 28, 32, 40, 48 holes have byte-identical geometry to before; the 36h Standard wheel and the 2-more-than-a-multiple-of-4 counts were fixed', async (t) => {
  const old = await before();
  if (!old) { t.skip(`commit ${BEFORE_REF} is not available in this checkout`); return; }
  try {
    let same = 0, changed = [];
    for (const N of COUNTS) for (const c of [0, 1, 2, 3, 4]) for (const pos of ['front', 'rear']) for (const auto of [true, false]) {
      const cfg = cfgOf(pos, c, N, auto), now = J(geometry(cfg)), was = J(old.geometry(J(cfg)));
      if (JSON.stringify(now) === JSON.stringify(was)) { same++; assert.ok(obeys(was[pos], pos)); } else { changed.push(`${N}h ${c}x ${pos} ${auto ? 'std' : 'sys'}`); assert.equal(obeys(was[pos], pos), false, `${N}h ${c}x ${pos}: changed although it obeyed`); assert.ok(!NEVER_CHANGE.includes(N), `${N}h changed`); }
    }
    assert.ok(changed.some((x) => x.startsWith('36h')) && changed.length > 50 && same > 200, `changed ${changed.length}, unchanged ${same}`);
    // the 2:1 Solix wheels are not touched
    for (const [pos, w] of [['front', { ...W(24, 1.4), drive: { n: 8, pcd: 56, cross: 1.4 }, rotor: { n: 16, pcd: 56, cross: 3.5 } }], ['rear', { ...W(24, 3.5), drive: { n: 16, pcd: 56, cross: 3.5 }, rotor: { n: 8, pcd: 56, cross: 1.4 } }]]) for (const auto of [true, false]) assert.equal(JSON.stringify(geometry({ ...(auto ? { autoValvePhase: true } : {}), wheels: { [pos]: w } })), JSON.stringify(old.geometry({ ...(auto ? { autoValvePhase: true } : {}), wheels: { [pos]: w } })), `solix ${pos} ${auto}`);
  } finally { old.cleanup(); }
});

test('TRUDI numbering on the finished picture of the high-tension face: spoke 1 just LEFT of the valve (a low spoke), the last number just RIGHT of it (a high spoke), odd = low, even = high, on EVERY 1:1 wheel (no fallback needed any more)', () => {
  const SIZE = 600, C0 = SIZE / 2;
  let n = 0;
  for (const N of COUNTS) for (const c of [1, 2, 3, 4]) for (const pos of ['front', 'rear']) {
    const cfgW = W(N, c), g = J(geometry({ autoValvePhase: true, wheels: { [pos]: cfgW } }))[pos], hi = pos === 'front' ? 'rotor' : 'drive';
    const num = new Map(numberSpokes({ position: pos, geom: g, colors: { drive: [], rotor: [] }, numbering: NUMBERING_TRUDI }).map((s) => [s.side + ':' + s.k, s]));
    const svg = wheelSvg({ config: cfgW, geom: g, colorsHex: { drive: [], rotor: [] }, hubHex: '#222222', pov: hi, sides: ['drive', 'rotor'], size: SIZE, position: pos, interlace: true });
    const drawn = (p) => (hi === 'rotor' ? p.rim : (360 - p.rim) % 360), angDiff = (a, b) => Math.abs(((a - b + 540) % 360) - 180), pic = [];
    for (const m of svg.matchAll(/<g data-side="(drive|rotor)">([\s\S]*?)<\/g>/g)) for (const l of m[2].matchAll(/<line x1="([-\d.]+)" y1="([-\d.]+)" x2="([-\d.]+)" y2="([-\d.]+)" stroke="#8e939a"[^>]*\/><line/g)) {
      const dir = ((Math.atan2(+l[3] - C0, -(+l[4] - C0)) * 180 / Math.PI) + 360) % 360, k = g[m[1]].map((p, i) => ({ i, d: angDiff(drawn(p), dir) })).sort((a, b) => a.d - b.d)[0].i;
      pic.push({ side: m[1], k, d: mod360(dir - 180), s: num.get(m[1] + ':' + k) });
    }
    pic.sort((a, b) => a.d - b.d);
    assert.equal(pic[0].s.number, 1, `${N}h ${c}x ${pos}: spoke 1 is the first spoke left of the valve`); assert.equal(pic[0].side === hi, false, 'a low spoke');
    assert.equal(pic[pic.length - 1].s.number, N, `${N}h ${c}x ${pos}: the last number is right of the valve`); assert.equal(pic[pic.length - 1].side, hi, 'a high spoke');
    pic.forEach((p, i) => { assert.equal(p.s.number, i + 1, `${N}h ${c}x ${pos}: spoke ${i + 1}`); assert.equal(p.s.number % 2 === 1, p.side !== hi); });
    n++;
  }
  assert.equal(n, COUNTS.length * 8);
});

test('same geometry as the theme (branch studio-valve-phase, commit b02f252) for every wheel of the sweep', (t) => {
  const reason = themeSkipReason();
  let Studio = null;
  try { const src = themeSource(); if (src && src.ref !== 'worktree') Studio = loadStudio(src); } catch (e) { Studio = null; }
  if (reason || !Studio) { t.skip(reason || 'the theme commit b02f252 is not available here'); return; }
  let n = 0;
  for (const N of COUNTS) for (const c of [0, 1, 2, 3, 4]) for (const pos of ['front', 'rear']) for (const auto of [true, false]) {
    const w = W(N, c), tc = { spokeColors: [{ name: 'Silver', hex: '#c3c8cf' }], hubColors: { front: [{ name: 'Silver', hex: '#c3c8cf' }], rear: [{ name: 'Silver', hex: '#c3c8cf' }] }, ...(auto ? { autoValvePhase: true } : {}), wheels: { [pos]: w } };
    assert.equal(JSON.stringify(geometry({ ...(auto ? { autoValvePhase: true } : {}), wheels: { [pos]: w } })), JSON.stringify(J(Studio.geometry(J(tc)))), `${N}h ${c}x ${pos} ${auto}`);
    n++;
  }
  assert.equal(n, COUNTS.length * 20);
});
