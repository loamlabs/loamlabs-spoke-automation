// BERD-NO-RADIAL and BERD-HUB-FLAG: two order-side rules for wheels built with Berd spokes. Pure functions, no network.
//
// 1. BERD-NO-RADIAL (Jerry, Dec 17): Berd spokes are never laced radial. Wherever the engine would lace a wheel radial (cross 0) and the wheel's spokes are Berd, it laces
//    BERD_NO_RADIAL_CROSS instead and computes the length for that cross. This is the ONE place that number lives; the builder's Step 3 length check mirrors it.
//    Steel spokes, Hook Flange hubs with their own cross value and every other wheel are untouched.
// 3. BERD-LENGTH-WARNINGS (Dec 18): the order-side backstop for what the builder (assets/variant-builder.js) stops customers from choosing. A Berd side outside what Berd makes, or a short
//    PolyLight on a straight pull hub, adds a line to the note WARNINGS, the red box on the email and the ACTION REQUIRED subject. Warn, not block: lengths, lacing and stock never change.
// 2. BERD-HUB-FLAG: an optional hub metafield custom.berd_compatible (blank, ok, inserts, no, check) with an optional custom.berd_note (text), on the product or the variant
//    (variant first). When the wheel's spokes are Berd and the flag is `no` or `check`, the order says so (note WARNINGS, the red box on the email, ACTION REQUIRED in the subject).
//    A hub with no such metafield, or `ok`, `inserts` or blank, gets nothing: the code does exactly nothing until the field exists in the store.

/** The cross used instead of radial for Berd spokes. One named value so a different answer from Berd is a one-line change (here, and in the builder's Step 3 check). */
export const BERD_NO_RADIAL_CROSS = 1;

/**
 * Berd's lengths, one place. Source: Berd's own listings: PolyLight standard 250 to 340 mm and Short/BMX PolyLight 178 to 249 mm (the short spoke fits J-bend and Hook Flange hubs, NOT straight pull);
 * PolyLightX Extreme 265 to 340 mm. The theme has the same numbers (assets/variant-builder.js, BERD_POLYLIGHT_MIN/MAX, BERD_POLYLIGHTX_MIN/MAX, BERD_SHORT_MAX), so a change is made in both places.
 * They are checked against the ORDERED length of each side (after the Berd rounding and the 2 mm / 1 mm adjustment), the same number the builder checks.
 */
export const BERD_POLYLIGHT_MIN = 178;
export const BERD_POLYLIGHT_MAX = 340;
export const BERD_POLYLIGHTX_MIN = 265;
export const BERD_POLYLIGHTX_MAX = 340;
export const BERD_SHORT_MAX = 249;

/** True when the wheel's spoke product is Berd. */
export const isBerdSpokes = (spokes) => !!(spokes && spokes.vendor === 'Berd');

/**
 * The cross a Berd wheel is laced with. `cross` is the value the engine's own rules produced for a side (0 = radial). Berd spokes never go radial.
 * @returns {number}
 */
export function berdCross(cross, isBerd) {
  return isBerd && !(Number(cross) > 0) ? BERD_NO_RADIAL_CROSS : cross;
}

/** The lacing line printed in the note and the email when a radial lacing was replaced. `reason` says which rule would have laced it radial. */
export function berdNoRadialAlert(reason) {
  return `Berd spokes are not laced radial: laced ${BERD_NO_RADIAL_CROSS}-cross instead (${reason}).`;
}

const FLAG_VALUES = ['ok', 'inserts', 'no', 'check'];

/**
 * Reads the flag. `rawFlag` and `rawNote` are the metafield values (any type, blank or missing allowed). Returns null when nothing is to be said
 * (no field, blank, ok, inserts or any other text); otherwise { flag: 'no' | 'check', note }.
 */
export function berdFlagInputs(rawFlag, rawNote) {
  const flag = typeof rawFlag === 'string' ? rawFlag.trim().toLowerCase() : '';
  if (flag !== 'no' && flag !== 'check') return null;
  const note = typeof rawNote === 'string' ? rawNote.replace(/\s+/g, ' ').trim() : '';
  return { flag, note };
}

/** True for the five documented values (blank included); used by tests and by whoever sets the field. */
export const isKnownBerdFlag = (v) => v == null || v === '' || FLAG_VALUES.includes(String(v).trim().toLowerCase());

/**
 * The sentences for the note WARNINGS, the red box and the subject, one per flagged wheel of the report.
 * Reads report.front / report.rear: a calculated wheel whose inputs carry `berdFlag` ({ flag, note, hub }) set by the engine for Berd spokes.
 */
export function berdFlagNotices(report) {
  const out = [];
  for (const [pos, label] of [['front', 'Front'], ['rear', 'Rear']]) {
    const w = report && report[pos];
    const f = w && w.calculationSuccessful && w.inputs && w.inputs.berdFlag;
    if (!f) continue;
    const hub = f.hub ? ` ${f.hub}` : '';
    const note = f.note ? ` ${f.note.replace(/[.!?]+$/, '')}.` : '';
    out.push(f.flag === 'no'
      ? `${label} hub${hub} is flagged as not compatible with Berd spokes.${note} Check this wheel with Berd before building it.`
      : `${label} hub${hub} is flagged to be checked with Berd before building with Berd spokes.${note}`);
  }
  return out;
}

/**
 * The length warnings for one Berd wheel. `left` and `right` are the ordered lengths (mm). Returns a list (empty when all is well):
 *  - { kind: 'short-straight-pull', sides } : PolyLight (not PolyLightX) on a Straight Pull hub with a side at BERD_SHORT_MAX or less
 *  - { kind: 'out-of-range', product, min, max, sides } : a side under the product's minimum or over its maximum
 * `sides` is [{ side: 'left' | 'right', mm }] for the sides that trigger it. A hub type other than 'Straight Pull' (J-bend, Hook Flange, or unknown) never gets the first warning; the engine does not
 * calculate a wheel with a blank hub type at all (it reports missing data), so an unknown type never reaches this function.
 */
export function berdLengthWarnings({ isPolylightX, hubType, left, right }) {
  const sides = [['left', left], ['right', right]].filter(([, mm]) => Number.isFinite(Number(mm))).map(([side, mm]) => ({ side, mm: Number(mm) }));
  const out = [];
  if (!isPolylightX && hubType === 'Straight Pull') {
    const short = sides.filter((x) => x.mm <= BERD_SHORT_MAX);
    if (short.length) out.push({ kind: 'short-straight-pull', sides: short });
  }
  const min = isPolylightX ? BERD_POLYLIGHTX_MIN : BERD_POLYLIGHT_MIN, max = isPolylightX ? BERD_POLYLIGHTX_MAX : BERD_POLYLIGHT_MAX;
  const outside = sides.filter((x) => x.mm < min || x.mm > max);
  if (outside.length) out.push({ kind: 'out-of-range', product: isPolylightX ? 'PolyLightX' : 'PolyLight', min, max, sides: outside });
  return out;
}

/**
 * The sentences for the note WARNINGS, the red box and the subject, for every Berd wheel of the report that carries `inputs.berdLengthWarnings` (set by the engine). No prices, no promises.
 */
export function berdLengthNotices(report) {
  const out = [];
  for (const [pos, label] of [['front', 'Front'], ['rear', 'Rear']]) {
    const w = report && report[pos];
    const list = w && w.calculationSuccessful && w.inputs && w.inputs.berdLengthWarnings;
    if (!Array.isArray(list)) continue;
    for (const x of list) {
      const text = (x.sides || []).map((s) => `${s.side} ${s.mm} mm`).join(', ');
      if (x.kind === 'short-straight-pull') out.push(`Short/BMX PolyLight (under ${BERD_SHORT_MAX + 1} mm) is not compatible with straight pull hubs. ${label} ${text}. Check this wheel with Berd before building it.`);
      else if (x.kind === 'out-of-range') out.push(`Berd ${x.product} is made in lengths from ${x.min} to ${x.max} mm; this wheel needs ${label} ${text}. Check this wheel with Berd before building it.`);
    }
  }
  return out;
}
