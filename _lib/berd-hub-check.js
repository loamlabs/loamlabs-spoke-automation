// BERD-NO-RADIAL and BERD-HUB-FLAG: two order-side rules for wheels built with Berd spokes. Pure functions, no network.
//
// 1. BERD-NO-RADIAL (Jerry, Dec 17): Berd spokes are never laced radial. Wherever the engine would lace a wheel radial (cross 0) and the wheel's spokes are Berd, it laces
//    BERD_NO_RADIAL_CROSS instead and computes the length for that cross. This is the ONE place that number lives; the builder's Step 3 length check mirrors it.
//    Steel spokes, Hook Flange hubs with their own cross value and every other wheel are untouched.
// 2. BERD-HUB-FLAG: an optional hub metafield custom.berd_compatible (blank, ok, inserts, no, check) with an optional custom.berd_note (text), on the product or the variant
//    (variant first). When the wheel's spokes are Berd and the flag is `no` or `check`, the order says so (note WARNINGS, the red box on the email, ACTION REQUIRED in the subject).
//    A hub with no such metafield, or `ok`, `inserts` or blank, gets nothing: the code does exactly nothing until the field exists in the store.

/** The cross used instead of radial for Berd spokes. One named value so a different answer from Berd is a one-line change (here, and in the builder's Step 3 check). */
export const BERD_NO_RADIAL_CROSS = 1;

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
