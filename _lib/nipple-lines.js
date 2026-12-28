// NIPPLE-PER-COUNT: builder nipple products are moving from one flat price per wheel to a price per nipple (Brass $0.63, Aluminum $0.82), like the spokes. The nipple cart line then carries
// quantity = the wheel's nipple count (one per spoke hole), one line per nipple colour on a mixed wheel; a merged Front/Rear line = front + rear. The OLD model stays valid until the switch:
// one nipple line per wheel at the flat per-wheel price ($19.99 / $25.99), quantity 1 (2 on a merged Front/Rear line).
// Pure helpers, no network. They decide which model an order uses. The model is read from the ORDER LINE (unit price below $2.00 on one of the two builder nipple products), never from a flag,
// so the engine works before, during and after the switch. Lengths and stock of steel and Berd spokes never read these lines.
import { propValue } from './system-build.js';
import { variantPartsOf, wheelsOfLine } from './per-spoke.js';

/** The two builder nipple products (Sapim Brass Nipples, Sapim Aluminum Nipples), the only ones carrying the tag component:nipple. */
export const NIPPLE_PRODUCT_IDS = [9737493905715, 9737495216435];
export const NIPPLE_TITLES = ['Sapim Brass Nipples', 'Sapim Aluminum Nipples'];
/** A nipple line whose unit price is below this is a per-nipple line (the flat per-wheel prices are $19.99 and $25.99, the per-nipple prices $0.63 and $0.82). */
export const CONVERTED_UNIT_MAX = 2.0;

const POS = ['front', 'rear'];
const lc = (s) => String(s == null ? '' : s).trim().toLowerCase();

// NIPPLE-SL-NAMES: the two products have been titled "Sapim Brass Nipples", "Sapim Brass Nipples - SL (Secure Lock)" and "Sapim SL Brass Nipples" (same for Aluminum).
/** The title without the SL / Secure Lock mark: "Sapim Brass Nipples - SL (Secure Lock)" and "Sapim SL Brass Nipples" -> "Sapim Brass Nipples". Other words are kept. */
export const plainNippleTitle = (title) => String(title == null ? '' : title).replace(/\(\s*secure lock\s*\)/i, ' ').replace(/(\s+-)?\s+SL(?![\w-])/i, ' ').replace(/\s+/g, ' ').trim();
/** One key per builder nipple product, whichever of its titles is used. */
export const nippleTitleKey = (title) => lc(plainNippleTitle(title));
export const isBuilderNippleTitle = (title) => NIPPLE_TITLES.some((t) => lc(t) === nippleTitleKey(title));

/** True when the order line is a builder nipple line (by product id when the line has one, else by the exact product title). The $0.75 bundle product is never matched. */
export function isBuilderNippleLine(li) {
  if (!li || typeof li !== 'object') return false;
  if (li.product_id != null && li.product_id !== '') return NIPPLE_PRODUCT_IDS.includes(Number(li.product_id));
  return isBuilderNippleTitle(li.title || li.name);
}

/** True when the line is a builder nipple line of the per-nipple model: unit price above 0 and below $2.00. */
export function isConvertedNippleLine(li) {
  if (!isBuilderNippleLine(li)) return false;
  const unit = Number(li.price);
  return Number.isFinite(unit) && unit > 0 && unit < CONVERTED_UNIT_MAX;
}

/** The colour of a nipple line ("Black" from the variant title "Black"). */
export const nippleColorOfLine = (li) => variantPartsOf(li)[0] || 'unknown';

/** The converted nipple lines that belong to THIS build (same _BuildID as the wheel build line; a line with no _BuildID counts for this build). */
export function convertedNippleLinesOf(orderData) {
  const items = Array.isArray(orderData && orderData.line_items) ? orderData.line_items : [];
  const buildLine = items.find((li) => li && propValue(li, '_is_custom_wheel_build') === 'true' && propValue(li, '_build') != null);
  const buildId = buildLine ? propValue(buildLine, '_BuildID') : undefined;
  return items.filter((li) => {
    if (!isConvertedNippleLine(li)) return false;
    const id = propValue(li, '_BuildID');
    return !(buildId != null && id != null && String(id) !== String(buildId));
  });
}

/** Which wheels of the build a converted nipple line covers: the Wheel property, or both when the line names none. */
export function nippleLineWheels(li) {
  const named = wheelsOfLine(li);
  return named.length ? named : POS.slice();
}

/** True when the order carries a per-nipple (converted) nipple line for this wheel: the report then uses the "Nipples used (deducted by the order)" wording instead of pull and put back. */
export function wheelUsesPerCountNipples(orderData, pos) {
  try { return convertedNippleLinesOf(orderData).some((li) => nippleLineWheels(li).includes(pos)); } catch (error) { return false; }
}
