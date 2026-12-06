// _lib/system-spoke-models.js
// SYSTEM-MODEL-PICK (Jerry, Dec 6): which I9 System spoke model to order for a wheel. The models and the lengths each one sells are in ONE config object
// (SYSTEM_SPOKE_MODELS) so they can be edited later without touching the rule.
//
// Rule, decided per wheel (front and rear separately, never matched to each other):
//   1. A model qualifies for a wheel if it sells the target length for BOTH sides of that wheel.
//   2. The first qualifying model wins, in the order Standard, DH Gauge, Straight Gauge.
//   3. If no single model covers both sides, each side gets its own best model (same order). The order is not held; a notice line says so.
//   4. A side whose target no model sells gets "No stocked System spoke length for <side>: <target> mm". A length is NEVER rounded across a gap.
//   5. Lengths are compared as numbers (Straight Gauge's 296.5 is not 297). Targets above 303 mm are Standard only and are ordered by email.
//   6. Color is not part of the choice.
// Pure: no logging, no I/O, never throws on odd input (a missing or non-numeric target just means "no target for that side").

export const SYSTEM_SPOKE_MODELS = {
  order: ['Standard', 'DH Gauge', 'Straight Gauge'],
  models: {
    'Standard': { lengths: [266, 268, 270, 272, 276, 278, 280, 281, 282, 284, 292, 296, 297, 298, 299, 300, 301, 302, 303, 305, 307] },
    'DH Gauge': { lengths: [266, 268, 278, 280, 297, 299] },
    'Straight Gauge': { lengths: [270, 276, 295, 296.5, 299] } // 296.5 is what I9 calls "297"; it does not sell a 297 target
  },
  // above this length the spokes are not on I9's dealer list: Standard only, ordered by email (305 and 307 are the ones Jerry holds some of)
  emailAbove: 303
};

const num = (v) => (v == null || v === '' ? null : (Number.isFinite(Number(v)) ? Number(v) : null));
const sells = (cfg, name, target) => { const m = cfg.models[name]; return !!m && m.lengths.some((l) => Math.abs(Number(l) - target) < 1e-9); };
const sideName = (side) => (side === 'left' ? 'rotor side' : 'drive side');

/**
 * @param {{ left: any, right: any }} targets   target length per side in mm (left = rotor side, right = drive side); null = no target for that side
 * @param {object} [cfg]                         SYSTEM_SPOKE_MODELS by default
 * @returns {{ left: object|null, right: object|null, twoModels: boolean, lines: string[] }}
 *   per side: { target, model: string|null, alsoQualifying: string[], orderByEmail: boolean, noStock: boolean }
 */
export function pickSpokeModels(targets, cfg = SYSTEM_SPOKE_MODELS) {
  const t = { left: num(targets && targets.left), right: num(targets && targets.right) };
  const qual = (target) => (target == null ? [] : cfg.order.filter((m) => sells(cfg, m, target)));
  const ql = qual(t.left), qr = qual(t.right);
  const both = t.left != null && t.right != null ? cfg.order.filter((m) => ql.includes(m) && qr.includes(m)) : [];
  const lines = []; let twoModels = false;
  const out = { left: null, right: null };
  const build = (side, target, model, also) => {
    if (target == null) return null;
    const orderByEmail = target > cfg.emailAbove;
    const r = { target, model: model || null, alsoQualifying: also, orderByEmail: !!model && orderByEmail, noStock: !model };
    if (!model) lines.push(`No stocked System spoke length for ${sideName(side)}: ${target} mm`);
    return r;
  };
  if (both.length) {
    // one model for the whole wheel
    for (const side of ['left', 'right']) out[side] = build(side, t[side], both[0], both.slice(1));
  } else {
    // no single model covers both sides (or one side has no target): each side takes its own first qualifying model
    const pick = { left: ql[0] || null, right: qr[0] || null };
    for (const side of ['left', 'right']) out[side] = build(side, t[side], pick[side], (side === 'left' ? ql : qr).slice(1));
    twoModels = !!(pick.left && pick.right && pick.left !== pick.right);
  }
  return { left: out.left, right: out.right, twoModels, lines, leftModels: ql, rightModels: qr };
}

/** The wheel's notice lines for the order note and the report: "Rear needs two models: left Standard, right DH Gauge", the no-stock lines, the email orders. */
export function modelNoticeLines(pick, label) {
  if (!pick) return [];
  const out = [];
  if (pick.twoModels) out.push(`${label} needs two models: left ${pick.left.model}, right ${pick.right.model}`);
  out.push(...pick.lines);
  for (const side of ['left', 'right']) {
    const s = pick[side]; if (!s) continue; const Side = `${sideName(side)[0].toUpperCase()}${sideName(side).slice(1)}`;
    if (s.orderByEmail) out.push(`${Side}: ${s.target} mm is ordered by email`);
    else if (s.noStock && s.target > SYSTEM_SPOKE_MODELS.emailAbove) out.push(`${Side}: above ${SYSTEM_SPOKE_MODELS.emailAbove} mm is Standard only, order by email`);
  }
  return out;
}

/** One short line per side for the note and the report: "Rotor side: 14 spokes, 305 mm, Standard (also DH Gauge)". */
export function sideModelLine(side, spokes, pickSide, extra = '') {
  const label = side === 'left' ? 'Rotor side' : 'Drive side';
  if (!pickSide) return `${label}: ${spokes} spokes, no length${extra ? ` (${extra})` : ''}`;
  const model = pickSide.model ? `${pickSide.model}${pickSide.alsoQualifying.length ? ` (also qualifies: ${pickSide.alsoQualifying.join(', ')})` : ''}` : 'no model';
  return `${label}: ${spokes} spokes, ${pickSide.target} mm${extra ? ` (${extra})` : ''}, ${model}`;
}
