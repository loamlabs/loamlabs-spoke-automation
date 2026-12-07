// _lib/system-formula.js
// SYSTEM-FORMULA (Jerry, Dec 6): the System spoke length for a rim that has NO row in I9's chart. Pure functions, no I/O, never throw on odd input.
//   L_geo = sqrt(f^2 + r^2 + R^2 - 2 r R cos(2 pi cross / n_side)),  f = flange distance from the centre, r = PCD / 2, R = ERD / 2, spoke offset 0, rim offset 0
//   target = L_geo + allowance (2.8 mm), rounded UP to a whole mm; the predicted thread-out (target - L_geo - 1.9) never goes under 0.5 mm.
// Source: AGENT_BACKEND1_SYSTEM_ALLOWANCE_CHECK_REPORT.md (the constant 1.9 is the mean of the four sides measured on order #1466, range 1.60 to 2.24).
// Hub numbers: the hub VARIANT metafields when they are all there (hub_flange_offset_left/right, hub_flange_diameter_left/right = the spoke circle). The store holds none of
// them for the System hubs yet, so the table below (I9's own numbers from I9_SYSTEM_HUB_SPECS.md section 2, shells mapped by spacing as in section 3) is used and the report says so.
// Left = disk / rotor side, right = drive side (I9's headers), as everywhere in this code base.

export const SYSTEM_ALLOWANCE_MM = 2.8;       // added to L_geo before rounding up (Jerry, 2026-12-06: one value for every System hub)
export const THREAD_CONSTANT_MM = 1.9;        // label length - L_geo - thread-out, measured on #1466 (1.60 to 2.24)
export const THREAD_OUT_MIN_MM = 0.5;         // the floor Jerry set

const SOLIX_ROW = { pcd: { left: 40, right: 52 }, cross: { left: 1.4, right: 3.5 }, n: { left: 8, right: 16 } };
// shells: id -> { name, pcd, flange, cross, n } (n = spokes per side as I9 gives them)
export const SYSTEM_SHELLS = {
  'hydra2-rear-ss142': { name: 'Hydra2 32H Singlespeed 142 Rear', pcd: { left: 44, right: 63.5 }, flange: { left: 32, right: 28 } },
  'hydra2-rear-boost': { name: 'Hydra2 32H Boost Rear', pcd: { left: 44, right: 63.5 }, flange: { left: 34, right: 22 } },
  'hydra2-rear-superboost': { name: 'Hydra2 32H SuperBoost Rear', pcd: { left: 44, right: 63.5 }, flange: { left: 39.5, right: 27.5 } },
  'hydra2-front-boost15': { name: 'Hydra2 Boost Front (15mm)', pcd: { left: 46, right: 43 }, flange: { left: 27.5, right: 40.5 } },
  'hydra2-front-boost20': { name: 'Hydra2 Boost Front 20mm', pcd: { left: 49, right: 46 }, flange: { left: 27.5, right: 40.5 } },
  'hydra2-front-nonboost20': { name: 'Hydra2 Non-Boost Front 20mm', pcd: { left: 49, right: 46 }, flange: { left: 22, right: 36 } },
  'solix-rear-r': { name: 'Solix R 24H Rear', ...SOLIX_ROW, pcd: { left: 38, right: 52 }, flange: { left: 38, right: 19.5 } },
  'solix-rear-m-boost': { name: 'Solix M 24H Boost Rear', ...SOLIX_ROW, flange: { left: 41, right: 23.5 } },
  'solix-rear-m-superboost': { name: 'Solix M 24H SuperBoost Rear', ...SOLIX_ROW, flange: { left: 45.5, right: 28 } },
  'solix-front-r': { name: 'Solix R 24H Front', pcd: { left: 43, right: 38 }, flange: { left: 23.5, right: 37.5 }, cross: { left: 3.5, right: 1.4 }, n: { left: 16, right: 8 } },
  'solix-front-m-boost': { name: 'Solix M 24H Boost Front', pcd: { left: 43, right: 40 }, flange: { left: 27.5, right: 42.5 }, cross: { left: 3.5, right: 1.4 }, n: { left: 16, right: 8 } }
};

/** "12x148mm (Boost)" -> "12x148"; "15x110mm" -> "15x110"; anything without a NxM token -> null. */
export function spacingToken(s) { const m = /(\d{2})\s*x\s*(\d{2,3})/i.exec(String(s == null ? '' : s)); return m ? `${m[1]}x${m[2]}` : null; }

/**
 * Which shell a wheel's hub is, from the hub model, position and the spacing text (specs.<pos>HubSpacing, e.g. "12x148mm (Boost)", "20x110mm (Non-Boost)").
 * @returns {{ id: string, shell: object, inferred: string|null } | { id: null, reason: string }}
 */
export function shellFor({ hubModel, position, spacing, spacingText } = {}) {
  const text = String((spacingText != null ? spacingText : spacing) || ''); const tok = spacingToken(text); const low = text.toLowerCase();
  if (!tok) return { id: null, reason: 'the hub spacing is not known' };
  let id = null;
  if (hubModel === 'Hydra2' && position === 'rear') id = ['10x135', '12x135', '12x142'].includes(tok) ? 'hydra2-rear-ss142' : ['10x141', '12x148'].includes(tok) ? 'hydra2-rear-boost' : ['12x150', '12x157'].includes(tok) ? 'hydra2-rear-superboost' : null;
  else if (hubModel === 'Hydra2' && position === 'front') id = low.includes('non-boost') || tok === '15x100' ? 'hydra2-front-nonboost20' : (tok === '20x110' || low.includes('20mm')) ? 'hydra2-front-boost20' : tok === '15x110' ? 'hydra2-front-boost15' : null;
  else if (hubModel === 'Solix' && position === 'rear') id = ['10x135', '12x142'].includes(tok) ? 'solix-rear-r' : ['10x141', '12x148'].includes(tok) ? 'solix-rear-m-boost' : tok === '12x157' ? 'solix-rear-m-superboost' : null;
  else if (hubModel === 'Solix' && position === 'front') id = tok === '12x100' ? 'solix-front-r' : tok === '15x110' ? 'solix-front-m-boost' : null;
  if (!id) return { id: null, reason: `no I9 shell is known for ${hubModel || 'this hub'} ${position || ''} ${tok}`.replace(/\s+/g, ' ') };
  return { id, shell: SYSTEM_SHELLS[id], inferred: null };
}

/** Per-side numbers for a wheel: flange, PCD, crossing, spokes. Hydra2 crossing is 3.5 for 32h and 3.35 for 28h (I9; 28h numbers are given for the Boost front only). */
export function geometryFor(w) {
  const sh = shellFor({ hubModel: w.hubModel, position: w.position, spacingText: w.hubSpacing });
  if (!sh.id) return { ok: false, reason: sh.reason };
  const shell = sh.shell, holes = Number(w.holes) > 0 ? Number(w.holes) : null;
  const notes = [];
  const fnum = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null);
  const metaOk = fnum(w.flangeOffset && w.flangeOffset.left) && fnum(w.flangeOffset && w.flangeOffset.right) && fnum(w.flangeDiameter && w.flangeDiameter.left) && fnum(w.flangeDiameter && w.flangeDiameter.right);
  const flange = metaOk ? { left: Number(w.flangeOffset.left), right: Number(w.flangeOffset.right) } : shell.flange;
  const pcd = metaOk ? { left: Number(w.flangeDiameter.left), right: Number(w.flangeDiameter.right) } : shell.pcd;
  notes.push(metaOk ? 'hub numbers: the hub variant metafields' : `hub numbers: I9's table (${shell.name}), the store has none for this hub`);
  let cross, n;
  if (w.hubModel === 'Hydra2') {
    const c = holes === 28 ? 3.35 : holes === 32 ? 3.5 : null;
    if (c == null) return { ok: false, reason: `Hydra2 ${holes || '?'}h: I9 gives crossing numbers for 28h and 32h only` };
    cross = { left: c, right: c }; n = { left: holes / 2, right: holes / 2 };
    if (holes === 28 && w.position === 'rear') notes.push('28h rear: I9 gave 28h numbers for the front shell only, used as is (inferred)');
  } else if (w.hubModel === 'Solix') {
    if (holes !== 24) return { ok: false, reason: `Solix ${holes || '?'}h: I9 gives Solix as 24h only` };
    cross = shell.cross; n = shell.n;
  } else return { ok: false, reason: 'the hub model is not Solix or Hydra2' };
  return { ok: true, shell: shell.name, shellId: sh.id, flange, pcd, cross, n, notes, fromMeta: !!metaOk };
}

export function sideLengthGeo({ flange, pcd, erd, cross, n }) {
  const R = Number(erd) / 2, r = Number(pcd) / 2;
  const v = flange * flange + r * r + R * R - 2 * r * R * Math.cos(2 * Math.PI * cross / n);
  return v > 0 ? Math.sqrt(v) : NaN;
}

/** target = L_geo + allowance rounded up to a whole mm; if the predicted thread-out would be under the floor, one mm more (cannot happen at 2.8, kept as the guard). */
export function targetFor(L, allowance = SYSTEM_ALLOWANCE_MM, k = THREAD_CONSTANT_MM, floor = THREAD_OUT_MIN_MM) {
  let t = Math.ceil(L + allowance - 1e-9);
  while (t - L - k < floor - 1e-9) t += 1;
  return t;
}

/**
 * The formula lengths of a wheel (rim without a chart row).
 * @param {object} w  geometry input of the wheel (system-lengths.js SystemWheelGeometry + hubSpacing)
 * @param {{ erd?: number, allowance?: number }} [o]
 * @returns {{ ok: true, left: number|null, right: number|null, detail: {left, right}, geometry } | { ok: false, reason: string }}
 *   a side that is not computed (the Solix 8-spoke side) is null and has detail.<side>.notComputed = true
 */
export function formulaLengths(w, o = {}) {
  const erd = Number.isFinite(Number(o.erd)) && Number(o.erd) > 0 ? Number(o.erd) : (Number.isFinite(Number(w.erd)) && Number(w.erd) > 0 ? Number(w.erd) : null);
  if (erd == null) return { ok: false, reason: 'the rim ERD is not known' };
  const g = geometryFor(w);
  if (!g.ok) return { ok: false, reason: g.reason };
  const allowance = o.allowance != null ? o.allowance : SYSTEM_ALLOWANCE_MM;
  const detail = {};
  for (const side of ['left', 'right']) {
    if (w.hubModel === 'Solix' && g.n[side] === 8) { detail[side] = { notComputed: true, spokes: 8, reason: 'Solix 8-spoke side: length not computed (needs measuring or I9\'s answer)' }; continue; }
    const L = sideLengthGeo({ flange: g.flange[side], pcd: g.pcd[side], erd, cross: g.cross[side], n: g.n[side] });
    if (!Number.isFinite(L)) return { ok: false, reason: `the geometry gave no length for the ${side} side` };
    detail[side] = { L, allowance, target: targetFor(L, allowance), spokes: g.n[side], cross: g.cross[side] };
  }
  return { ok: true, left: detail.left.target != null ? detail.left.target : null, right: detail.right.target != null ? detail.right.target : null, detail, geometry: g, erd };
}
