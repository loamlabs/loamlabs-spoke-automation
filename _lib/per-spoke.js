// PER-SPOKE: builder spoke products are moving from one flat price per wheel to a price per spoke. The new variants carry the Length option value "Each" (Black Berd / Each) and the
// spoke cart line carries quantity = the wheel's spoke count (a merged Front/Rear line = front + rear). The OLD model stays valid until the new variants exist: flat "-" variants,
// quantity 1 per wheel (2 on a merged Front/Rear line), and the older per-colour length lines (quantity = spokes of that colour).
// Pure helpers, no network. The engine never uses a spoke line's quantity for lengths or stock. The wrong-quantity notice ("SPOKE LINE QUANTITY TOO LOW / TOO HIGH") lives in
// _lib/order-lines.js (perSpokeLineNotice); this file holds the line tests it and the Standard Studio cross-check share.
import { propValue } from './system-build.js';

const lc = (s) => String(s == null ? '' : s).trim().toLowerCase();
const POSITIONS = ['front', 'rear'];

/** The variant parts of a line: "Black Berd / Each" -> ['Black Berd', 'Each']. */
export const variantPartsOf = (li) => String((li && li.variant_title) || '').split('/').map((x) => x.trim()).filter(Boolean);

/** True when the line is a per-spoke variant (Length option "Each"). */
export const isPerSpokeLine = (li) => variantPartsOf(li).some((p) => lc(p) === 'each');

/** True when the line is the old flat builder variant (Length option "-"). */
export const isFlatLine = (li) => variantPartsOf(li).some((p) => p === '-');

/** Which wheels a line names in its Wheel property: ['front'], ['rear'], ['front','rear'] (a merged line) or [] (no property). */
export function wheelsOfLine(li) {
  const raw = lc(propValue(li, 'Wheel'));
  return POSITIONS.filter((p) => new RegExp(`\\b${p}\\b`).test(raw));
}
