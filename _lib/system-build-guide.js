// _lib/system-build-guide.js
// I9-BUILD-GUIDE (Jerry, Dec 7): the "I9 build guide" block of the INTERNAL System email: per wheel, which side to tension, the range and the meter readings for that side's spoke
// model, the runout limits and I9's lacing steps. Display only: no stock, no order note, no customer email. Pure; never throws (an error leaves the block out).
//
// SOURCES (both received from I9 people on 2026-12-07):
//   [sheet] I9 service sheet "Spoke tension and runout tolerances": the limits and readings below. Its ranges are for the DRIVE side rear / NON-DRIVE side front.
//           On a front wheel the non-drive side is the ROTOR side. So: front = rotor side, rear = drive side (the same sides spoke-numbering.js calls high tension).
//   [guide] I9 PBMA lacing guide: steps for 32 hole and 24 hole System wheels only. It gives NO 28 hole steps.
// On a Solix (2:1, 16 + 8 spokes) the side the range belongs to is the 16-spoke side, and that is NOT the side with the higher tension per spoke: the 8-spoke side reads
// higher. So a Solix side is never called "high tension" here. The guide's 8-spoke side reading is NOT printed (not confirmed by I9).
// Not printed on purpose (Jerry's picks, Dec 7): "first hole left of the valve" (I9 does not say which face), anything for 28h lacing.
import { spokeCountOf } from './system-build.js';
import { spacingToken } from './system-formula.js';

export const GUIDE_HEADING = "I9 BUILD GUIDE (from I9's service sheet and lacing guide; internal)";
export const GUIDE_START = '<!-- i9-guide -->';
export const GUIDE_END = '<!-- /i9-guide -->';

export const TENSION_TARGET_KGF = 120;
export const TENSION_RANGE_KGF = [108, 132]; // aluminum spoke System wheels, +/-10% [sheet]
// by the engine's spoke model name (system-spoke-models.js)
export const TENSION_READINGS = {
  'Standard': { name: 'Standard', dt: '3.39-3.56', park: '32-33' },
  'DH Gauge': { name: 'DH', dt: '3.63-3.84', park: '33-34' },
  'Straight Gauge': { name: 'Straight gauge', dt: '3.9-4.08', park: '34-35' }
};
export const RUNOUT_LINE = 'True: lateral ±0.25 mm, radial ±0.25 mm, dish ±0.25 mm.'; // disc brake wheels [sheet]
export const RIM_MAX_TEXT = "Do not exceed the rim maker's maximum.";

const SIDE_KEY = { rotor: 'left', drive: 'right' };
const WORD = { rotor: 'rotor', drive: 'drive' };
const other = (side) => (side === 'rotor' ? 'drive' : 'rotor');
const Cap = (s) => s[0].toUpperCase() + s.slice(1);
const HOLES_OK = { Hydra2: [28, 32], Solix: [24] };

/** The side the tension range belongs to: front = rotor side, rear = drive side. */
export function tensionSideOf(position) { return position === 'front' ? 'rotor' : position === 'rear' ? 'drive' : null; }

// rear shell dots [guide], only for the spacings the guide names
function shellDot(spacing) {
  const tok = spacingToken(spacing);
  if (tok === '12x148') return 'single dot = 148 Boost';
  if (tok === '12x157' || tok === '12x150') return 'double dot = 150/157 Super Boost';
  if (tok === '12x142' || tok === '12x135' || tok === '10x135') return 'no dot = 142/135';
  return null;
}

/**
 * One wheel's block: { title, lines } or null when the wheel position is unknown.
 * @param {{ wheel: object, lengths?: object, recipe?: object }} o  wheel = a systemWheels() wheel, lengths = report.lengths[position]
 */
export function wheelGuide({ wheel, lengths, recipe }) {
  const position = wheel && wheel.position;
  const side = tensionSideOf(position);
  if (!side) return null;
  const gi = (wheel && wheel.geometryInput) || {};
  const hub = gi.hubModel === 'Hydra2' || gi.hubModel === 'Solix' ? gi.hubModel : null;
  const holes = spokeCountOf(recipe || {}, position); // the count the order states; a default drawn for a missing count is never used here
  const known = !!(hub && holes && HOLES_OK[hub].includes(holes));
  const title = `${position.toUpperCase()}  ${hub || 'hub not recognized'}${holes ? ` ${holes}h` : ''}`;
  if (!known) return { title, lines: ['Tension and lacing: the hub or spoke count is not recognized, so nothing is given for them.', RUNOUT_LINE] };

  const solix = hub === 'Solix';
  const pick = lengths && lengths.modelPick;
  const mine = pick && pick[SIDE_KEY[side]], theirs = pick && pick[SIDE_KEY[other(side)]];
  const reading = mine && mine.model ? TENSION_READINGS[mine.model] : null;
  const lines = [];
  lines.push(`Tension: set the ${WORD[side].toUpperCase()} side${solix ? ' (16 spokes)' : ''}: ${TENSION_RANGE_KGF[0]}-${TENSION_RANGE_KGF[1]} kgf (target average ${TENSION_TARGET_KGF}). `
    + (reading ? `${reading.name} spoke: DT ${reading.dt}, Park ${reading.park}.` : 'Meter reading not printed: the spoke model is not decided.'));
  lines.push(`${Cap(WORD[other(side)])} side follows from dish. ${RIM_MAX_TEXT}`);
  if (reading && theirs && theirs.model && theirs.model !== mine.model) lines.push(`The ${WORD[other(side)]} side is ${theirs.model}: I9 gives no target for that side.`);
  if (solix) lines.push(`The 8-spoke ${WORD[other(side)]} side can read higher than this side: normal on a 2:1 wheel, do not bring it down to match.`);
  lines.push(RUNOUT_LINE);

  const common = 'boiled linseed oil on the spokes. Check rim drilling orientation. I9 logo on the hub toward the valve hole.';
  if (solix) {
    lines.push(`Lacing (24h, 2:1): ${common}`);
    lines.push("Match the rim's high spoke count mark to the 16-spoke side. Begin with the two holes either side of the valve; drop spokes in pairs, skipping every other hole.");
    lines.push('Inboard / outboard pattern. 8-spoke side: same procedure, moving from inboard to outboard.');
  } else if (holes === 32) {
    lines.push(`Lacing (32h): ${common}`);
    const mm = mine && mine.target, otherMm = theirs && theirs.target;
    const shorter = mm != null && otherMm != null && mm <= otherMm;
    lines.push(`Start with the ${WORD[side]} side${shorter && mm < otherMm ? ` (the ${mm} mm spokes)` : ''}. Inboard / outboard pattern on both sides.`);
    if (mm != null && otherMm != null && !shorter) lines.push(`CHECK: I9 starts on the short spoke side, but the calculated ${WORD[side]} length (${mm} mm) is longer than the ${WORD[other(side)]} length (${otherMm} mm).`);
    const dot = position === 'rear' ? shellDot(gi.hubSpacing) : null;
    if (dot) lines.push(`Hub shell: ${dot}.`);
  } else {
    lines.push(`Lacing: I9's guide has steps for 32h and 24h only. None given for ${holes}h.`);
  }
  return { title, lines };
}

/** All wheels: [{ position, side, title, lines }] (side = the side to tension). Used by the email block and by the order sheet, so the two cannot disagree. */
export function buildGuide({ wheels, lengthsByPos, recipe }) {
  return (Array.isArray(wheels) ? wheels : []).map((wheel) => {
    const g = wheelGuide({ wheel, lengths: lengthsByPos && lengthsByPos[wheel.position], recipe });
    return g ? { position: wheel.position, side: tensionSideOf(wheel.position), ...g } : null;
  }).filter(Boolean);
}

const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The email block, between the two markers; '' when there is nothing to say or anything goes wrong (the report never depends on it). */
export function buildGuideHtml(input) {
  try {
    const wheels = buildGuide(input);
    if (!wheels.length) return '';
    const body = wheels.map((w) => `<p><strong>${esc(w.title)}</strong><br>${w.lines.map(esc).join('<br>')}</p>`).join('');
    return `${GUIDE_START}<div class="wheel-section"><h3>${esc(GUIDE_HEADING)}</h3>${body}</div>${GUIDE_END}`;
  } catch (error) {
    console.error('I9-BUILD-GUIDE: block left out:', error && error.message);
    return '';
  }
}
