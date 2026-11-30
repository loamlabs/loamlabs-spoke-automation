// _lib/studio-geometry.js
// I9-SYSTEM: lacing geometry of the Spoke Color Studio, vendored from the dev theme (assets/spoke-studio.js, LoamStudio.geometry).
//
// The theme file is the source of truth and stays untouched there. This copy exists so the backend can draw a System wheel exactly as
// the Studio draws it (same rim holes, same hub-hole-to-rim-hole assignment, same 2:1 symmetry fix, same Hydra2 front 32h phase).
// tests/studio-geometry-drift.test.js compares this module's output with the theme's LoamStudio.geometry for the sandbox wheels, so
// the two cannot silently drift. If you change the lacing in the theme, port the change here (and vice versa) and run the tests.
//
// Everything below the "ported" line is the theme code with the minimum of edits (ESM export, no DOM, no palettes).
// Last synced with the theme commit dd908ad (branch agent-a-round6; the geometry is unchanged since 4308879, rounds 4 to 6 only changed the drawing, e.g. the over/under order of the spokes); before that 4308879 (branch agent-a-standard-studio; adds config.autoValvePhase: the valve between the two most parallel spokes, used for every STANDARD wheel and never for System); before that 63330f2 (adds radial crossing 0 for Standard wheels); earlier: e7f7c70 (agent-b-integration): LACING_PHASE_HOLES = { 'front:32': -2, 'rear:28': 2 } plus the explicit LACING_2TO1_24H table for the Solix 24h wheels.
// NIPPLE-REPORT: re-checked against the theme commit 9fdb48f (branch studio-nipples, Agent A's nipple layer, f2683bf..9fdb48f): the lacing code is unchanged, the drift tests pass
// against it, and the nipple drawing is vendored next to this file in _lib/studio-nipples.js. The drift tests now read the theme at 9fdb48f.
//
//   geometry(config) -> { front?: { drive: [spoke], rotor: [spoke] }, rear?: {...} }
//   spoke = { hub, rim, rimIndex, rank, vrank, sweep }
//     hub      angle of the hub hole, degrees clockwise from 12 o'clock, drive-side point of view
//     rim      angle of the rim hole the spoke goes to
//     rimIndex hole number on the whole rim (0-based)
//     rank     position among ALL spokes of the wheel, clockwise from 12 o'clock
//     vrank    the same, counted clockwise from the first rim hole clockwise of the valve stem (valve at 6 o'clock = 180 degrees)
//     sweep    +1 / -1: the spoke leans forward / back
//   Spoke index k in each side array is the index the Studio value uses (value.spokes[wheel][side][k]).
//
// config = { rimHolePhase?: 0|1, autoValvePhase?: true (strict true only), wheels: { front?: { erd, rimHoles, rimHolePhase?, drive: { n, pcd, cross }, rotor: { n, pcd, cross } }, rear?: {...} } }

const SIDES = ['drive', 'rotor'];
const WHEEL_ORDER = ['front', 'rear'];

function num(v, d) { v = Number(v); return isFinite(v) && v > 0 ? v : d; }
function diff(a, b) { return Math.abs(((a - b + 540) % 360) - 180); }
// Crossing as given: a number from 0 (radial) up; a missing / invalid value keeps the old default of 3. (Theme commit 63330f2.)
function crossOf(v) { return (v === 0 || v === '0') ? 0 : num(v, 3); }
function warn(msg) { if (typeof console !== 'undefined' && console.warn) console.warn('[studio-geometry] ' + msg); }

// The wheel part of the Studio's normalizeConfig (palettes, titles and hub colors are not needed for the lacing).
export function normalizeWheels(cfg) {
  cfg = cfg || {};
  const W = {}, keys = [];
  WHEEL_ORDER.forEach(function (key) {
    const w = cfg.wheels && cfg.wheels[key];
    if (!w || !w.drive || !w.rotor) return;
    const nd = Math.round(num(w.drive.n, 0)), nr = Math.round(num(w.rotor.n, 0));
    if (!nd || !nr) { warn('wheel "' + key + '" needs drive.n and rotor.n'); return; }
    const total = nd + nr;
    if (w.rimHoles && Number(w.rimHoles) !== total) warn('wheel "' + key + '": rimHoles (' + w.rimHoles + ') does not match drive.n + rotor.n (' + total + '); using ' + total);
    W[key] = {
      key: key,
      erd: num(w.erd, 568), rimHoles: total, ratio: nd === nr ? '1:1' : '2:1', autoValve: cfg.autoValvePhase === true,
      rimHolePhase: Number(w.rimHolePhase != null ? w.rimHolePhase : (cfg.rimHolePhase != null ? cfg.rimHolePhase : 1)) === 0 ? 0 : 1,
      drive: { n: nd, pcd: num(w.drive.pcd, 50), cross: crossOf(w.drive.cross) },
      rotor: { n: nr, pcd: num(w.rotor.pcd, 50), cross: crossOf(w.rotor.cross) }
    };
    keys.push(key);
  });
  if (!keys.length) throw new Error('studio-geometry: config.wheels needs at least one of front / rear');
  return { W: W, keys: keys };
}

/* ------------------------------------------------------------------ ported from assets/spoke-studio.js (keep in step with the theme) */

// Rim holes sit at half-steps so the valve (6 o'clock) lands between two holes. They alternate
// drive / rotor: 1:1 alternates; for 2:1 the minority side gets every third hole (spread evenly for other ratios).
function rimHoles(w) {
  var nh = w.rimHoles, nd = w.drive.n, nr = w.rotor.n, d = [], r = [], j;
  var minority = Math.min(nd, nr);
  for (j = 0; j < nh; j++) {
    var a = (j + 0.5) * 360 / nh, toRotor;
    if (nd === nr) toRotor = (j % 2) === (w.rimHolePhase === 0 ? 0 : 1); // 1:1 only; 2:1 layouts ignore the phase
    else {
      var isMin = Math.floor(j * minority / nh) !== Math.floor((j - 1) * minority / nh);
      toRotor = (nr < nd) ? isMin : !isMin;
    }
    (toRotor ? r : d).push(a);
  }
  return { drive: d, rotor: r };
}

// Each hub hole goes to the rim hole nearest its laced target (crossing sets the sweep angle).
// phase = angular offset of the hub holes (illustrative, not engineering-accurate).
function assign(n, cross, holes, phase) {
  if (cross === 0) { // radial: every spoke runs straight out, so each hub hole sits at the angle of its own rim hole
    var rad = holes.slice().sort(function (a, b) { return a - b; });
    return rad.map(function (a, i) { return { hub: a, rim: a, s: i % 2 === 0 ? 1 : -1 }; });
  }
  var delta = 360 * cross / n, tg = [], k, i, r;
  for (k = 0; k < n; k++) {
    var h = k * 360 / n + phase, s = k % 2 === 0 ? 1 : -1;
    tg.push({ k: k, h: h % 360, t: (((h + s * delta) % 360) + 360) % 360 });
  }
  tg.sort(function (a, b) { return a.t - b.t || a.k - b.k; });
  var hs = holes.slice().sort(function (a, b) { return a - b; }), best = 1e9, bs = 0;
  for (r = 0; r < n; r++) {
    var c = 0;
    for (i = 0; i < n; i++) c += diff(tg[i].t, hs[(i + r) % n]);
    if (c < best) { best = c; bs = r; }
  }
  var out = new Array(n);
  for (i = 0; i < n; i++) out[tg[i].k] = { hub: tg[i].h, rim: hs[(i + bs) % n], s: tg[i].k % 2 === 0 ? 1 : -1 };
  return out;
}

// 2:1 wheels, MAJORITY side (rear drive side, front rotor side). Leading and trailing spokes alternate (k even / k odd), so a correct lacing has
// 8-fold (n/2-fold) symmetry: every even spoke sits the same distance from its laced target, and every odd spoke too. The rim holes of this
// side come in pairs (the minority side takes every third hole), and the two spoke parities each take ONE hole of every pair:
//   MAJORITY_ODD_TAKES_LOWER = true  -> odd spokes take the lower-angle hole of each pair, even spokes the upper one
//                                       (24h 2:1 rear: evens k0,k2.. -> 82.5,127.5,... deviation -11.25; odds k1,k3.. -> 337.5,22.5,... +18.75).
// Flip this one constant if the real lacing turns out to be the other way round.
var MAJORITY_ODD_TAKES_LOWER = true;
function assignMajority(n, cross, holes, phase) {
  var delta = 360 * cross / n, hs = holes.slice().sort(function (a, b) { return a - b; }), m = n / 2, k, i, r, j;
  // find the pairs: small gap = the two holes of one pair
  var mean = 360 / n, start = -1;
  for (i = 0; i < n; i++) { if (((hs[(i + 1) % n] - hs[i] + 360) % 360) < mean) { start = i; break; } }
  if (start < 0) return null;
  var lower = [], upper = [];
  for (j = 0; j < m; j++) {
    var a = hs[(start + 2 * j) % n], b = hs[(start + 2 * j + 1) % n];
    if (((b - a + 360) % 360) >= mean) return null; // not a clean pair structure
    lower.push(a); upper.push(b);
  }
  var out = new Array(n);
  [0, 1].forEach(function (parity) {
    var useLower = parity === 1 ? MAJORITY_ODD_TAKES_LOWER : !MAJORITY_ODD_TAKES_LOWER;
    var set = (useLower ? lower : upper).slice().sort(function (x, y) { return x - y; }), tg = [];
    for (k = parity; k < n; k += 2) {
      var h = k * 360 / n + phase, sgn = k % 2 === 0 ? 1 : -1;
      tg.push({ k: k, h: h % 360, t: (((h + sgn * delta) % 360) + 360) % 360 });
    }
    tg.sort(function (x, y) { return x.t - y.t || x.k - y.k; });
    var best = 1e9, bs = 0;
    for (r = 0; r < m; r++) {
      var c = 0;
      for (i = 0; i < m; i++) c += diff(tg[i].t, set[(i + r) % m]);
      if (c < best - 1e-9) { best = c; bs = r; }
    }
    for (i = 0; i < m; i++) out[tg[i].k] = { hub: tg[i].h, rim: set[(i + bs) % m], s: tg[i].k % 2 === 0 ? 1 : -1 };
  });
  return out;
}

// ONE place for the lacing phase of each wheel: rotates the WHOLE lacing (hub holes, spoke-to-rim-hole assignment and which rim holes belong to
// which side) rigidly relative to the rim and the valve. Every spoke keeps its sweep and deviation; the set of rim hole angles and the valve do
// not move, so vrank and the patterns stay put (only which side owns which rim hole can shift on a 2:1 wheel).
//   Key   = '<position>:<hub count>'   (hub count = total spokes = rim holes)
//   Value = rotation in RIM HOLES (one hole = 360 / hub count degrees).
//   SIGN  = angles in this file are the drive-side view, measured clockwise from 12 o'clock:
//           positive = clockwise seen from the DRIVE side, negative = counter-clockwise seen from the drive side
//           (= clockwise seen from the ROTOR side, because the rotor view is the mirror image).
//   Hydra2 front 32h : -2  the valve stem sits between parallel spokes (2 holes counter-clockwise, drive-side view)
//   (Solix 24h 2:1 front and rear are NOT here any more: their lacing is the explicit LACING_2TO1_24H table below.)
//   Hydra2 rear 28h  : +2  (not sold today) 2 holes clockwise seen from the DRIVE side, chosen by Jerry from a sample image. On a 28h hub
//                      +2 and -2 draw the same wheel (14 spokes per side = 7-fold lacing symmetry); only spoke numbering k differs. The
//                      PCD and crossing used for it are SAMPLE numbers: recheck if I9 releases a real 28h rear with different ones.
// When the step is a whole number of hub holes the spokes are re-counted from the hub holes (k = 0 is the hub hole at the usual start angle);
// otherwise the hub holes turn with the lacing and spoke index k is kept.
var LACING_PHASE_HOLES = { 'front:32': -2, 'rear:28': 2 };
function rotateLacing(list, stepDeg) {
  var n = list.length, pitch = 360 / n, q = Math.round(stepDeg / pitch), whole = Math.abs(stepDeg - q * pitch) < 1e-6;
  return list.map(function (_, k) {
    var o = list[whole ? (((k - q) % n) + n) % n : k];
    return { hub: (((o.hub + stepDeg) % 360) + 360) % 360, rim: (((o.rim + stepDeg) % 360) + 360) % 360, s: o.s };
  });
}

// Solix 24h 2:1 lacing as measured on real I9 System wheels (Jerry, approved from a render). Angles are drive-view degrees, clockwise from 12 o'clock;
// rim holes sit at 7.5, 22.5 ... 352.5 and the valve at 180 (between holes 172.5 and 187.5). Spoke k of a side has its hub hole at
// hub0 + k * (360 / spokes on that side); an EVEN k leans one way (s = +1, rim = hub + pos) and an ODD k the other way (s = -1, rim = hub + neg).
// Which rim holes belong to which side simply follows from rim = hub + sweep. Keyed by the position, the side that carries the 16 spokes is
// 'major' (high tension: front = rotor side, rear = drive side) and the 8-spoke side 'minor' (low tension).
//   front: the 8 low-tension (drive) rim holes are 22.5, 67.5, ... 337.5 (every 45); the valve sits between two HIGH-tension holes (172.5, 187.5).
//   rear : the exact mirror image, left to right (every rim angle a -> 360 - a, every sweep changes sign, high tension = drive side).
// Only used for an exact 24h 2:1 wheel (16 + 8 spokes); every other wheel keeps the generic lacing above.
var LACING_2TO1_24H = {
  front: { major: { hub0: 315, pos: 82.5, neg: -60 }, minor: { hub0: 315, pos: 22.5, neg: -67.5 } },
  rear: { major: { hub0: 22.5, pos: 60, neg: -82.5 }, minor: { hub0: 0, pos: 67.5, neg: -22.5 } }
};
function lacingFromTable(spec, n) {
  var out = [], k, pitch = 360 / n;
  for (k = 0; k < n; k++) {
    var s = k % 2 === 0 ? 1 : -1, hub = (((spec.hub0 + k * pitch) % 360) + 360) % 360;
    out.push({ hub: hub, rim: (((hub + (s > 0 ? spec.pos : spec.neg)) % 360) + 360) % 360, s: s });
  }
  return out;
}

// autoValvePhase: angle (degrees) between the two spokes in the rim holes either side of the valve, as drawn (hub hole point to rim hole point;
// hub radius = pcd / 2, rim radius = erd / 2, the same ratio the wheel is drawn with). 0 = parallel. Radial spokes: always 360 / holes.
export function valveAngle(w, lacing) {
  var step = 180 / w.rimHoles, want = [180 - step, 180 + step], best = [null, null];
  SIDES.forEach(function (side) {
    lacing[side].forEach(function (p) {
      want.forEach(function (a, i) {
        var d = diff(p.rim, a);
        if (!best[i] || d < best[i].d) best[i] = { d: d, p: p, side: side };
      });
    });
  });
  var v = best.map(function (b) {
    var rh = w[b.side].pcd / 2, rr = w.erd / 2, a1 = b.p.hub * Math.PI / 180, a2 = b.p.rim * Math.PI / 180;
    return [rr * Math.sin(a2) - rh * Math.sin(a1), rr * Math.cos(a2) - rh * Math.cos(a1)];
  });
  return Math.atan2(Math.abs(v[0][0] * v[1][1] - v[0][1] * v[1][0]), v[0][0] * v[1][0] + v[0][1] * v[1][1]) * 180 / Math.PI;
}
// The whole-hole rotation (positive = clockwise, drive-side view) with the smallest valve angle. Equal angles (the pattern repeats, radial) go to the
// rotation nearest 0 (the default phase), then to the clockwise one, so the answer is deterministic.
// KEY SPOKE RULE (Jerry, Nov 30 2026, how he builds every wheel, whatever the hole count): with the HIGH-tension side toward you and the valve stem at the bottom, the spoke RIGHT of the
// valve is a HIGH-tension spoke (his key spoke, the first one he installs) and the spoke LEFT of the valve is a LOW-tension spoke. High tension side: front = rotor, rear = drive. The picture of
// the high-tension face draws the rotor face with the stored angles and the drive face reflected (the mirror fix), so in stored angles: front, the spoke with the largest rim angle below 180
// is a rotor spoke; rear, the spoke with the smallest rim angle above 180 is a drive spoke; and the spoke on the other side of the valve is a spoke of the other side. 1:1 wheels only.
// keySpokeRight(key, lacing) is true when a lacing obeys it. The valve phase (the whole-hole rotation) must keep it true: autoValveHoles takes the rotation with the smallest valve angle
// AMONG THOSE THAT OBEY IT when the plain winner does not (the 36 hole wheel and every hole count that is 2 more than a multiple of 4 broke it), trying both directions of the half-hole flange
// stagger and keeping the better valve angle (the 36 hole wheel keeps its valve between nearly parallel spokes that way), and a 1:1 wheel on the default or a table phase
// that breaks it is turned by one hole. A wheel that already obeys it is not touched, byte for byte.
function keySpokeRight(key, lacing) {
  var hi = key === 'front' ? 'rotor' : 'drive', first = null, last = null;
  SIDES.forEach(function (side) {
    lacing[side].forEach(function (p) {
      var a = hi === 'rotor' ? p.rim : 360 - p.rim, d = (((a - 180) % 360) + 360) % 360; // clockwise distance from the valve on the picture of the high-tension face
      if (first === null || d < first.d) first = { d: d, side: side };
      if (last === null || d > last.d) last = { d: d, side: side };
    });
  });
  return first !== null && last.side === hi && first.side !== hi;
}
function turnLacing(lacing, q, N) {
  var t = {};
  SIDES.forEach(function (side) { t[side] = rotateLacing(lacing[side], q * 360 / N); });
  return t;
}
function autoValveHoles(w, lacing, keep) {
  var N = w.rimHoles, tries = [], q, lo = -Math.floor((N - 1) / 2), hi = Math.floor(N / 2);
  for (q = lo; q <= hi; q++) {
    var t = {};
    SIDES.forEach(function (side) { t[side] = rotateLacing(lacing[side], q * 360 / N); });
    if (keep && !keep(t)) continue; // only the rotations that obey the key spoke rule
    tries.push({ q: q, a: valveAngle(w, t) });
  }
  if (!tries.length) return null;
  var min = Math.min.apply(null, tries.map(function (x) { return x.a; })), pick = null;
  tries.forEach(function (x) {
    if (x.a > min + 1e-7) return;
    if (!pick || Math.abs(x.q) < Math.abs(pick.q) || (Math.abs(x.q) === Math.abs(pick.q) && x.q > pick.q)) pick = x;
  });
  return pick.q;
}

function buildGeom(W) {
  var G = {};
  Object.keys(W).forEach(function (key) {
    var w = W[key], h = rimHoles(w);
    // 1:1 hubs: stagger the two flanges by half a hole pitch so the two sides do not draw on top of each other.
    var rotorPhase = w.ratio === '1:1' ? 15 + 180 / w.rotor.n : 15;
    G[key] = {
      drive: assign(w.drive.n, w.drive.cross, h.drive, 15),
      rotor: assign(w.rotor.n, w.rotor.cross, h.rotor, rotorPhase)
    };
    // exact 2:1: the majority side uses the symmetry-aware assignment (the minority side and 1:1 wheels keep the plain one)
    var big = w.drive.n > w.rotor.n ? 'drive' : 'rotor', small = big === 'drive' ? 'rotor' : 'drive';
    if (w.drive.n !== w.rotor.n && w[big].n === 2 * w[small].n) {
      var sym = assignMajority(w[big].n, w[big].cross, h[big], big === 'drive' ? 15 : rotorPhase);
      if (sym) G[key][big] = sym;
    }
    var table = LACING_2TO1_24H[key], phaseHoles = LACING_PHASE_HOLES[key + ':' + w.rimHoles];
    if (w.autoValve) {
      var autoQ = autoValveHoles(w, G[key]);
      if (w.ratio === '1:1' && !keySpokeRight(key, turnLacing(G[key], autoQ, w.rimHoles))) { // the plain winner breaks the key spoke rule: best valve angle among the lacings and rotations that keep it
        var keepKey = function (t) { return keySpokeRight(key, t); }, bestFix = null;
        var fixQ = autoValveHoles(w, G[key], keepKey); // (a) the same lacing turned to a rotation that obeys the rule
        if (fixQ !== null) bestFix = { q: fixQ, lacing: G[key], a: valveAngle(w, turnLacing(G[key], fixQ, w.rimHoles)) };
        var otherStagger = { drive: G[key].drive, rotor: assign(w.rotor.n, w.rotor.cross, h.rotor, 15 - 180 / w.rotor.n) }; // (b) the other direction of the half-hole flange stagger
        var flipQ = autoValveHoles(w, otherStagger, keepKey);
        if (flipQ !== null) {
          var flipA = valveAngle(w, turnLacing(otherStagger, flipQ, w.rimHoles));
          if (!bestFix || flipA < bestFix.a - 1e-7) bestFix = { q: flipQ, lacing: otherStagger, a: flipA }; // only when it keeps the valve between more parallel spokes
        }
        if (bestFix) { G[key] = bestFix.lacing; autoQ = bestFix.q; }
      }
      if (autoQ) SIDES.forEach(function (side) { G[key][side] = rotateLacing(G[key][side], autoQ * 360 / w.rimHoles); });
    } else if (table && w.rimHoles === 24 && w[big].n === 16 && w[small].n === 8) {
      G[key][big] = lacingFromTable(table.major, 16);
      G[key][small] = lacingFromTable(table.minor, 8);
    } else if (phaseHoles) SIDES.forEach(function (side) { G[key][side] = rotateLacing(G[key][side], phaseHoles * 360 / w.rimHoles); });
    // no automatic valve phase: a 1:1 wheel on the default (or a table) phase that breaks the key spoke rule is turned by one hole clockwise (the nearest rotation that obeys it)
    if (!w.autoValve && w.ratio === '1:1' && !keySpokeRight(key, G[key])) {
      var oneHole = turnLacing(G[key], 1, w.rimHoles);
      SIDES.forEach(function (side) { G[key][side] = oneHole[side]; });
    }
    // rank = this spoke's position (0..N-1) among ALL spokes of the wheel (both sides together), counting clockwise around the
    // rim from 12 o'clock, drive-side point of view. rimIndex = hole number on the whole rim.
    var all = [];
    SIDES.forEach(function (side) { G[key][side].forEach(function (p) { all.push(p); }); });
    all.sort(function (a, b) { return a.rim - b.rim; });
    all.forEach(function (p, r) { p.rank = r; p.rimIndex = Math.round(p.rim * w.rimHoles / 360 - 0.5); });
    // vrank = the same spokes counted clockwise by the STORED angle (the drive-side angles of geometry()) starting at the valve stem, which the Studio draws at
    // 6 o'clock (180 degrees): vrank 0 is the first spoke past the stem by stored angle. The picture reflects the stored angles (see wheelHtml), so on the
    // drive face vrank 0 is drawn RIGHT of the stem. Every pattern counts by it, so the first painted spoke is the same place on every wheel.
    var byValve = all.slice().sort(function (a, b) { return ((a.rim - 180 + 360) % 360) - ((b.rim - 180 + 360) % 360); });
    byValve.forEach(function (p, r) { p.vrank = r; });
  });
  return G;
}

/* ------------------------------------------------------------------ public */

// Same output as the theme's LoamStudio.geometry(config).
export function geometry(config) {
  const C = normalizeWheels(config), G = buildGeom(C.W), out = {};
  C.keys.forEach(function (k) {
    out[k] = {};
    SIDES.forEach(function (side) { out[k][side] = G[k][side].map(function (p) { return { hub: p.hub, rim: p.rim, rimIndex: p.rimIndex, rank: p.rank, vrank: p.vrank, sweep: p.s }; }); });
  });
  return out;
}

export const STUDIO_GEOMETRY_CONSTANTS = { MAJORITY_ODD_TAKES_LOWER, LACING_PHASE_HOLES, LACING_2TO1_24H };
