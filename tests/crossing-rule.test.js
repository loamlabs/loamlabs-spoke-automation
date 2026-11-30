// CROSSING RULE (Jerry, Nov 29 2026): who is on top at each cross, in the build-sheet and email pictures (_lib/wheel-svg.js), the same rule as the Studio (assets/spoke-studio.js).
// Run with: npm test   (or node --test tests/crossing-rule.test.js)
//   KEY SPOKE of a side = seen from that side's OWN face, valve at 6 o'clock, the spoke nearest the valve on its right; KEY GROUP = the spokes with its sweep. HIGH tension side: front = rotor, rear = drive.
//   INTERLACED (Standard, 2 or more crosses): high side key group BELOW on every earlier cross and ON TOP at the last cross (outermost ring, nearest the rim);
//                                             low side key group ABOVE on every earlier cross and BELOW at the last cross.
//   NOT interlaced (System, and a 1-cross wheel): high side key group BELOW at every cross, low side key group ABOVE.
//   The far side of an all-spokes picture is seen from the other face: every over/under reversed.
// The tests read the finished SVG, work out for every crossing which spoke is on top (paint order plus the last-cross patches, group data-weave) and compare with the rule written out again here.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { geometry } from '../_lib/studio-geometry.js';
import { wheelSvg, weavePlan, FINAL_CROSS_TOP } from '../_lib/wheel-svg.js';
import { loadSample } from './helpers/webhook-harness.mjs';
import { findSystemBuildRecipe, systemWheels } from '../_lib/system-build.js';
import { findStandardStudioRecipe, standardWheels } from '../_lib/standard-build.js';
import { renderWheelImages } from '../_lib/system-report.js';
import { themeSource, loadStudio, themeSkipReason } from './helpers/theme-studio.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const J = (x) => JSON.parse(JSON.stringify(x));
const SIZE = 600, C0 = SIZE / 2, RIMR = SIZE * 0.464 - SIZE * 0.028 - 1;
const W = (n, nd, cd, nr, cr) => ({ hubColor: 'Silver', erd: 590, rimHoles: n, drive: { n: nd, pcd: 56, cross: cd }, rotor: { n: nr, pcd: 56, cross: cr }, sideLabels: { drive: 'Right side', rotor: 'Left side' } });
const SAMPLES = {
  '24h 1x': [W(24, 12, 1, 12, 1), W(24, 12, 1, 12, 1)], '24h 2x': [W(24, 12, 2, 12, 2), W(24, 12, 2, 12, 2)], '28h 3x': [W(28, 14, 3, 14, 3), W(28, 14, 3, 14, 3)],
  '32h 2x': [W(32, 16, 2, 16, 2), W(32, 16, 2, 16, 2)], '32h 3x': [W(32, 16, 3, 16, 3), W(32, 16, 3, 16, 3)], '36h 3x': [W(36, 18, 3, 18, 3), W(36, 18, 3, 18, 3)],
  '36h 4x': [W(36, 18, 4, 18, 4), W(36, 18, 4, 18, 4)], '32h radial': [W(32, 16, 0, 16, 0), W(32, 16, 0, 16, 0)], '24h 2:1': [W(24, 8, 1.4, 16, 3.5), W(24, 16, 3.5, 8, 1.4)]
};
const draw = (cfgW, g, pos, pov, interlace, extra) => wheelSvg({ config: cfgW, geom: g, colorsHex: { drive: [], rotor: [] }, hubHex: '#222222', pov, sides: ['drive', 'rotor'], size: SIZE, position: pos, interlace, ...(extra || {}) });

// the picture's spokes (paint order) and patches per side
function parse(svg) {
  const out = {};
  for (const m of svg.matchAll(/<g data-side="(drive|rotor)">([\s\S]*?)<\/g>/g)) {
    out[m[1]] = { spokes: [...m[2].matchAll(/<line x1="([-\d.]+)" y1="([-\d.]+)" x2="([-\d.]+)" y2="([-\d.]+)" stroke="#8e939a"[^>]*\/><line x1="([-\d.]+)" y1="([-\d.]+)" x2="([-\d.]+)" y2="([-\d.]+)" stroke="(#[0-9a-fA-F]{6})"/g)].map((l) => ({ x1: +l[1], y1: +l[2], x2: +l[3], y2: +l[4] })), patches: [] };
  }
  for (const m of svg.matchAll(/<g data-weave="(drive|rotor)">([\s\S]*?)<\/g>/g)) {
    const pairs = [...m[2].matchAll(/<line x1="([-\d.]+)" y1="([-\d.]+)" x2="([-\d.]+)" y2="([-\d.]+)" data-wv="1" stroke="#8e939a"[^>]*\/><line x1="([-\d.]+)" y1="([-\d.]+)" x2="([-\d.]+)" y2="([-\d.]+)" data-wv="1" stroke="(#[0-9a-fA-F]{6})"/g)];
    out[m[1]].patches = pairs.map((l) => ({ x1: +l[1], y1: +l[2], x2: +l[3], y2: +l[4] }));
  }
  return out;
}
function cross(a, b) {
  const d = (a.x2 - a.x1) * (b.y2 - b.y1) - (a.y2 - a.y1) * (b.x2 - b.x1); if (Math.abs(d) < 1e-9) return null;
  const t = ((b.x1 - a.x1) * (b.y2 - b.y1) - (b.y1 - a.y1) * (b.x2 - b.x1)) / d, u = ((b.x1 - a.x1) * (a.y2 - a.y1) - (b.y1 - a.y1) * (a.x2 - a.x1)) / d;
  if (t <= 0.001 || t >= 0.999 || u <= 0.001 || u >= 0.999) return null;
  return { x: a.x1 + t * (a.x2 - a.x1), y: a.y1 + t * (a.y2 - a.y1) };
}
const onSegment = (pt, s, slack) => { const dx = s.x2 - s.x1, dy = s.y2 - s.y1, len = Math.hypot(dx, dy), t = ((pt.x - s.x1) * dx + (pt.y - s.y1) * dy) / (len * len), dist = Math.abs((pt.x - s.x1) * dy - (pt.y - s.y1) * dx) / len; return dist < slack && t >= -0.001 && t <= 1.001; };
function expectedKeyTop({ side, pos, pov, interlace, ring, rings }) {
  const high = side === (pos === 'front' ? 'rotor' : 'drive'), far = side !== pov, weave = interlace && rings >= 2;
  const own = weave ? (high ? ring === 0 : ring !== 0) : !high;
  return own !== far;
}
let crossings = 0, patchesSeen = 0;
function check(name, cfgW, g, pos, pov, interlace) {
  const pic = parse(draw(cfgW, g, pos, pov, interlace));
  for (const side of ['drive', 'rotor']) {
    const sp = pic[side].spokes, pt = pic[side].patches, st = g[side];
    assert.equal(sp.length, st.length, `${name} ${pos} ${pov} ${side}: every spoke drawn once`);
    // which drawn spoke is which hub hole: matched by the direction of the rim end (rotor face as stored, drive face reflected, since the mirror fix)
    const dirOf = (q) => ((Math.atan2(q.x2 - C0, -(q.y2 - C0)) * 180 / Math.PI) + 360) % 360, angDiff = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
    const drawnAngle = (p) => (pov === 'rotor' ? p.rim : (360 - p.rim) % 360);
    const sweepOf = sp.map((q) => st.map((p, k) => ({ k, d: angDiff(drawnAngle(p), dirOf(q)) })).sort((a, b) => a.d - b.d)[0]).map((m) => st[m.k].sweep);
    let best = -1, bestA = -1; st.forEach((p, k) => { const a = side === 'rotor' ? p.rim : (360 - p.rim) % 360; if (a < 180 - 1e-6 && a > bestA) { bestA = a; best = k; } });
    const keyS = st[best].sweep;
    const xs = [];
    for (let i = 0; i < sp.length; i++) for (let j = i + 1; j < sp.length; j++) { if (sweepOf[i] === sweepOf[j]) continue; const p = cross(sp[i], sp[j]); if (p) xs.push({ i, j, x: p.x, y: p.y, r: Math.hypot(p.x - C0, p.y - C0) }); }
    xs.sort((a, b) => b.r - a.r);
    let rings = 0, last = null; xs.forEach((q) => { if (last === null || last - q.r > 0.002 * RIMR) rings++; q.ring = rings - 1; last = q.r; });
    for (const q of xs) {
      const covering = pt.filter((s) => onSegment(q, s, 0.1));
      let top;
      if (covering.length) { assert.equal(covering.length, 1, `${name}: one patch per crossing`); const mid = { x: (covering[0].x1 + covering[0].x2) / 2, y: (covering[0].y1 + covering[0].y2) / 2 }; top = onSegment(mid, sp[q.i], 0.1) ? q.i : q.j; patchesSeen++; }
      else top = q.i > q.j ? q.i : q.j;
      assert.equal(sweepOf[top] === keyS, expectedKeyTop({ side, pos, pov, interlace, ring: q.ring, rings }), `${name} ${pos} ${pov} face, ${side} (${interlace ? 'interlaced' : 'plain'}), ring ${q.ring} of ${rings}: key group on top?`);
      crossings++;
    }
    const wantPatches = interlace && rings >= 2 ? xs.filter((q) => q.ring === 0).length : 0;
    assert.equal(pt.length, wantPatches, `${name} ${pos} ${pov} ${side}: number of last-cross patches`);
  }
}

test('crossing rule in the email / sheet pictures: every crossing of every side of every sample has the right spoke on top (front and rear, both faces, interlaced and not)', () => {
  for (const [name, [f, r]] of Object.entries(SAMPLES)) {
    const g = J(geometry({ autoValvePhase: true, wheels: { front: f, rear: r } }));
    for (const interlace of [true, false]) for (const [pos, cfgW] of [['front', f], ['rear', r]]) for (const pov of ['drive', 'rotor']) check(name, cfgW, g[pos], pos, pov, interlace);
  }
  assert.ok(crossings > 1500 && patchesSeen > 250, `crossings ${crossings}, patches ${patchesSeen}`);
});

test('a 1-cross wheel has no weave even when interlaced, a radial wheel has no crossings, and without the position the old rule (FINAL_CROSS_TOP) is used with no patches', () => {
  assert.equal(FINAL_CROSS_TOP, 'trailing');
  for (const name of ['24h 1x', '32h radial']) {
    const [f, r] = SAMPLES[name], g = J(geometry({ autoValvePhase: true, wheels: { front: f, rear: r } }));
    const pic = parse(draw(f, g.front, 'front', 'rotor', true)); for (const side of ['drive', 'rotor']) assert.equal(pic[side].patches.length, 0, `${name} ${side}`);
  }
  const [f, r] = SAMPLES['32h 3x'], g = J(geometry({ autoValvePhase: true, wheels: { front: f, rear: r } }));
  const noPos = wheelSvg({ config: f, geom: g.front, colorsHex: { drive: [], rotor: [] }, hubHex: '#222222', pov: 'drive', sides: ['drive', 'rotor'], size: SIZE });
  assert.equal(/data-weave/.test(noPos), false);
  // the old order: leading spokes first, trailing on top, in spoke-number order
  const sweeps = (svg, side) => parse(svg)[side].spokes.length;
  assert.equal(sweeps(noPos, 'drive'), 16);
});

test('the pipeline passes the position and the Standard flag: Standard images with 2 or more crosses carry patches, System images never do', async () => {
  const png = async () => Buffer.from('PNG');
  let std = 0, sys = 0;
  for (const name of ['std-steel-front-32h-3cross-two-colors', 'std-steel-rear-36h-3cross-custom', 'std-berd-rear-24h-2cross-custom', 'std-berd-front-24h-radial-solid-purple']) {
    const order = loadSample('standard', name);
    for (const w of standardWheels(findStandardStudioRecipe(order).recipe, new Map(Object.entries(order._sample.metafields)), order)) {
      for (const img of (await renderWheelImages({ ...w, rimRing: null }, png, 600)).images) { const has = /data-weave/.test(img.svg); if (w.config.drive.cross >= 2) { assert.ok(has, `${name} ${img.cid}: patches`); std++; } else assert.equal(has, false, `${name} ${img.cid}: radial or 1-cross`); }
    }
  }
  for (const name of ['hydra2-wheelset-32f-32r', 'hydra2-wheelset-28f-32r', 'solix-24h-wheelset-multicolor']) {
    const order = loadSample('system', name);
    for (const w of systemWheels(findSystemBuildRecipe(order).recipe, null, order)) for (const img of (await renderWheelImages({ ...w, rimRing: null }, png, 600)).images) { assert.equal(/data-weave/.test(img.svg), false, `${name} ${img.cid}: System never weaves`); sys++; }
  }
  assert.ok(std >= 8 && sys >= 8, `Standard images ${std}, System images ${sys}`);
  const read = (f) => fs.readFileSync(path.join(root, '_lib', f), 'utf8');
  assert.ok(/position: wheel\.position, interlace: wheel\.standard === true/.test(read('system-report.js')));
  assert.ok(/position: w\.position, interlace: r\.autoValvePhase === true/.test(read('order-sheet-image.js')));
});

test('same rule as the Studio: with the real theme (branch studio-crossings) the paint order and the last-cross patches are the same, spoke for spoke, 24 / 28 / 32 / 36 holes, both faces', (t) => {
  const reason = themeSkipReason();
  const prev = process.env.LOAM_THEME_REF; process.env.LOAM_THEME_REF = process.env.LOAM_CROSSINGS_THEME_REF || 'studio-crossings';
  let Studio = null, src = null;
  try { src = themeSource(); if (src && src.ref !== 'worktree') Studio = loadStudio(src); } catch (e) { Studio = null; } finally { if (prev === undefined) delete process.env.LOAM_THEME_REF; else process.env.LOAM_THEME_REF = prev; }
  if (reason || !Studio) { t.skip(reason || 'the theme branch studio-crossings is not available here (set LOAM_THEME_DIR and LOAM_CROSSINGS_THEME_REF)'); return; }
  let n = 0;
  for (const name of ['24h 2x', '28h 3x', '32h 3x', '36h 3x', '36h 4x', '24h 1x', '32h radial', '24h 2:1']) {
    const [f, r] = SAMPLES[name];
    for (const interlace of [true, false]) {
      const cfg = { spokeColors: [{ name: 'Silver', hex: '#c3c8cf' }], hubColors: { front: [{ name: 'Silver', hex: '#c3c8cf' }], rear: [{ name: 'Silver', hex: '#c3c8cf' }] }, autoValvePhase: true, interlace, wheels: { front: f, rear: r } };
      const g = J(geometry({ autoValvePhase: true, wheels: { front: f, rear: r } }));
      for (const [pos, cfgW] of [['front', f], ['rear', r]]) for (const pov of ['drive', 'rotor']) {
        const value = { v: 1, hubColor: { front: 'Silver', rear: 'Silver' }, base: { front: { drive: 'Silver', rotor: 'Silver' }, rear: { drive: 'Silver', rotor: 'Silver' } }, spokes: { front: { drive: Array(f.drive.n).fill('Silver'), rotor: Array(f.rotor.n).fill('Silver') }, rear: { drive: Array(r.drive.n).fill('Silver'), rotor: Array(r.rotor.n).fill('Silver') } }, accent: 'Silver' };
        const el = {}; Studio.preview(el, { config: J(cfg), value, wheel: pos, size: SIZE, pov, dark: false });
        const studio = {}; for (const m of el.innerHTML.matchAll(/<g class="lls-sideg" data-side="(\w+)">(.*?)<\/g>/gs)) studio[m[1]] = [...m[2].matchAll(/<line x1="([-\d.]+)" y1="([-\d.]+)" x2="([-\d.]+)" y2="([-\d.]+)" data-g=/g)].map((l) => ({ x1: +l[1], y1: +l[2] }));
        const studioPatch = {}; for (const m of el.innerHTML.matchAll(/<g class="lls-weave" data-side="(\w+)">(.*?)<\/g>/gs)) studioPatch[m[1]] = [...m[2].matchAll(/<line x1="([-\d.]+)" y1="([-\d.]+)" x2="([-\d.]+)" y2="([-\d.]+)" data-wv="1" stroke="(#[0-9a-fA-F]{6})" stroke-width="([\d.]+)" stroke-opacity="1"\/>$/g)].length;
        const mine = parse(draw(cfgW, g[pos], pos, pov, interlace));
        for (const side of ['drive', 'rotor']) {
          assert.equal(studio[side].length, mine[side].spokes.length, `${name} ${pos} ${pov} ${side}`);
          studio[side].forEach((s, i) => { const m = mine[side].spokes[i]; assert.ok(Math.abs(s.x1 - m.x1) < 0.6 && Math.abs(s.y1 - m.y1) < 0.6, `${name} ${pos} ${pov} ${side} spoke #${i} is the same spoke (hub end ${s.x1},${s.y1} vs ${m.x1},${m.y1})`); n++; });
          const sp = (el.innerHTML.match(new RegExp('<g class="lls-weave" data-side="' + side + '">(.*?)</g>', 's')) || [null, ''])[1];
          const studioPatches = (sp.match(/data-wv="1"/g) || []).length / 2;
          assert.equal(studioPatches, mine[side].patches.length, `${name} ${pos} ${pov} ${side}: same number of last-cross patches`);
        }
      }
    }
  }
  assert.ok(n > 1500, 'spokes compared ' + n);
});
