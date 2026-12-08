// _lib/long-spoke-fee.js
// LONG-SPOKE-FEE: one fee per WHEEL when that wheel needs any spoke longer than the vendor's "applies above" length (310 mm today).
// The setting lives on the store product "Long Spoke Cutting": one variant per vendor (option value = the spoke product's vendor), variant price = the fee,
// variant metafield custom.long_spoke_over_mm = the length it applies above. The theme reads the same product, so both charge from one copy.
// This module is pure (no network, never throws for bad data). The engine does not charge anything: it checks the cart's fee line against this rule
// (a mismatch goes into the builder email, ACTION REQUIRED) and lists the spokes that must be cut to order. Nothing here goes into the order note.
//   Theme contract: agent-prompts/data/long_spoke_fee/THEME_CONTRACT.md
import { propValue, feeWheelsOf, findWheelBuildLineItem, spokeCountOf, optionValue, clip } from './system-build.js';
import { isStandardStudioRecipe, standardWheels, chosenSpokeColor } from './standard-build.js';
import { escapeText } from './order-lines.js';

export const LONG_FEE_TITLE = 'Long Spoke Cutting';
export const LONG_FEE_HANDLE = 'long-spoke-cutting';
export const LONG_FEE_FIELD = 'long_spoke_over_mm';
// ONLY used when the setting cannot be read, to decide whether that matters for this order (the longest length the builder spoke products stock). It never decides a fee.
export const UNREADABLE_MATTERS_OVER_MM = 310;
export const LONG_FEE_QUERY = `query longSpokeFeeProduct($handle: String!) { productByHandle(handle: $handle) { id title status variants(first: 50) { nodes { id title price selectedOptions { name value } overMm: metafield(namespace: "custom", key: "${LONG_FEE_FIELD}") { value } } } } }`;

const POS = ['front', 'rear'];
const Cap = (p) => p[0].toUpperCase() + p.slice(1);
const lc = (v) => String(v == null ? '' : v).trim().toLowerCase();
const digits = (v) => String(v == null ? '' : v).replace(/^.*\//, '').trim();
const money = (n) => `$${(Math.round(n * 100) / 100).toFixed(2)}`;
const positive = (v) => { const n = Number(v); return v !== null && v !== '' && Number.isFinite(n) && n > 0 ? n : null; };

/**
 * The fee product as the query returns it -> the setting.
 * @returns {{ readable: false, reason: string } | { readable: true, variants: Array<{ id: string, vendor: string, price: number|null, overMm: number|null }> }}
 */
export function parseFeeSetting(product) {
  const nodes = product && product.variants && product.variants.nodes;
  if (!product) return { readable: false, reason: `the product "${LONG_FEE_TITLE}" (handle ${LONG_FEE_HANDLE}) was not found` };
  if (!Array.isArray(nodes) || !nodes.length) return { readable: false, reason: `the product "${LONG_FEE_TITLE}" has no variants` };
  const variants = nodes.filter(Boolean).map((v) => {
    const option = Array.isArray(v.selectedOptions) && v.selectedOptions[0] ? v.selectedOptions[0].value : v.title;
    return { id: String(v.id || ''), vendor: String(option || '').trim(), price: positive(v.price), overMm: positive(v.overMm && v.overMm.value) };
  }).filter((v) => v.id && v.vendor);
  return variants.length ? { readable: true, variants } : { readable: false, reason: `the product "${LONG_FEE_TITLE}" has no usable variants` };
}

/**
 * THE RULE, for one wheel.
 * @param {{ lengths: number[], vendor: string, setting: ReturnType<typeof parseFeeSetting> }} o  lengths = the wheel's ROUNDED left and right lengths, exactly the ones the order cuts
 * @returns {{ status: 'fee', variantId: string, vendor: string, amount: number, quantity: 1, overMm: number, longest: number }
 *          | { status: 'none', longest: number|null }
 *          | { status: 'unknown', warning: string, longest: number|null }}
 */
export function longSpokeFee({ lengths, vendor, setting }) {
  const list = (Array.isArray(lengths) ? lengths : []).map(Number).filter((n) => Number.isFinite(n) && n > 0);
  const longest = list.length ? Math.max(...list) : null;
  if (longest === null) return { status: 'unknown', warning: 'the spoke lengths of this wheel are not known', longest };
  const matters = longest > UNREADABLE_MATTERS_OVER_MM;
  const unknown = (why) => (matters ? { status: 'unknown', warning: why, longest } : { status: 'none', longest });
  if (!setting || !setting.readable) return unknown(`the fee setting could not be read (${(setting && setting.reason) || 'no answer'})`);
  if (!lc(vendor)) return unknown('the build does not name the spoke vendor');
  const mine = setting.variants.filter((v) => lc(v.vendor) === lc(vendor));
  if (!mine.length) return { status: 'none', longest }; // this vendor has no fee (Berd)
  if (mine.length > 1) return unknown(`"${LONG_FEE_TITLE}" has ${mine.length} variants for ${mine[0].vendor}`);
  const v = mine[0];
  if (v.overMm === null) return unknown(`the ${v.vendor} variant of "${LONG_FEE_TITLE}" has no usable custom.${LONG_FEE_FIELD}`);
  if (!(longest > v.overMm)) return { status: 'none', longest }; // exactly the length itself is not long
  if (v.price === null) return { status: 'unknown', warning: `the ${v.vendor} variant of "${LONG_FEE_TITLE}" has no usable price`, longest };
  return { status: 'fee', variantId: v.id, vendor: v.vendor, amount: v.price, quantity: 1, overMm: v.overMm, longest };
}

/* ------------------------------------------------------------------ the cart's fee lines */

// A fee line is found by its title, or by one of the setting's variant ids (so a renamed product is still found).
export function isLongFeeLine(li, setting) {
  if (!li) return false;
  if (lc(li.title || li.name).includes(lc(LONG_FEE_TITLE))) return true;
  const ids = setting && setting.readable ? setting.variants.map((v) => digits(v.id)) : [];
  return li.variant_id != null && ids.includes(digits(li.variant_id));
}

// The fee lines of THIS build (same _BuildID as the wheel build line; a line with no _BuildID counts), as units per wheel. Same merge rules as the colour fee: the cart makes one
// line with Wheel = Front/Rear and quantity 2 when both wheels carry the same variant; its units go to the wheels that need that variant and have none, then to wheels that need a fee
// and have none, then to the others. loose = units of lines that name no wheel.
export function longFeeUnits(orderData, expectedByPos, setting) {
  const items = Array.isArray(orderData && orderData.line_items) ? orderData.line_items : [];
  const buildLine = findWheelBuildLineItem(orderData);
  const buildId = buildLine ? propValue(buildLine, '_BuildID') : undefined;
  const units = { front: [], rear: [] }, pool = [], loose = [];
  for (const li of items.filter((x) => isLongFeeLine(x, setting))) {
    const id = propValue(li, '_BuildID');
    if (buildId != null && id != null && String(id) !== String(buildId)) continue;
    const unit = { variantId: digits(li.variant_id), variant: String(li.variant_title || ''), price: positive(li.price) };
    const q = Math.max(0, Math.floor(Number(li.quantity) || 0)), named = feeWheelsOf(li);
    const into = named.length === 1 ? units[named[0]] : named.length === 2 ? pool : loose;
    for (let i = 0; i < q; i++) into.push(unit);
  }
  const wants = (p) => expectedByPos[p] || null;
  for (const p of POS) if (wants(p) && !units[p].length) { const k = pool.findIndex((u) => u.variantId === digits(wants(p))); if (k >= 0) units[p].push(pool.splice(k, 1)[0]); }
  for (const p of POS) if (wants(p) && !units[p].length && pool.length) units[p].push(pool.shift());
  for (const p of POS) if (!wants(p) && pool.length) units[p].push(pool.shift());
  loose.push(...pool);
  return { units, loose };
}

/* ------------------------------------------------------------------ the spokes to cut */

const SIDE_TO_LENGTH = { drive: 'right', rotor: 'left' }; // as _lib/standard-report.js: the Studio's drive side is the right length, the rotor side the left

// The spokes of one wheel that are longer than overMm, split by colour. A Studio wheel is split by the Studio's own per-side colour maps (drive side -> right length,
// rotor side -> left length); any other wheel is the cart colour, half the spoke count per side (what the stock step takes).
function cutRowsOf(recipe, componentData, pos, wheel, overMm) {
  const perSide = spokeCountOf(recipe, pos) / 2;
  const cartColour = chosenSpokeColor(recipe, pos) || optionValue(recipe.components && recipe.components[pos + 'Spokes'], 'Color') || 'colour unknown';
  const notes = [];
  let sides = null;
  if (isStandardStudioRecipe(recipe)) {
    try {
      const w = standardWheels(recipe, componentData || null, null).find((x) => x.position === pos);
      if (w) sides = { drive: w.counts.drive, rotor: w.counts.rotor };
    } catch (e) { notes.push('The Studio colors could not be read; the cart color is shown. Check the colors on the order before ordering.'); }
  }
  if (!sides) sides = { drive: [{ color: cartColour, n: perSide }], rotor: [{ color: cartColour, n: perSide }] };
  const rows = [];
  for (const side of ['rotor', 'drive']) {
    const lengthSide = SIDE_TO_LENGTH[side];
    const length = Number(wheel.lengths[lengthSide].rounded);
    if (!(length > overMm)) continue;
    const inSide = sides[side].reduce((s, c) => s + c.n, 0);
    if (perSide && inSide !== perSide) notes.push(`The Studio ${lengthSide} side has ${inSide} spokes but the build has ${perSide} per side. Check the count before ordering.`);
    for (const c of sides[side]) rows.push({ side: lengthSide, length, color: c.color, count: c.n });
  }
  const colours = [...new Set([...sides.drive, ...sides.rotor].map((c) => c.color))];
  if (colours.length > 1 || (colours.length === 1 && lc(colours[0]) !== lc(cartColour))) {
    notes.push(`Stock was taken from the cart color (${cartColour}) for every spoke of this wheel, so order by the colors listed here, not by the stock numbers.`);
  }
  return { rows, notes };
}

/* ------------------------------------------------------------------ the check for one Standard order */

/**
 * @param {{ orderData: object, buildRecipe: object, buildReport: object, setting: ReturnType<typeof parseFeeSetting>, componentData?: Map|null }} o
 * @returns {{ fees: { front?: object, rear?: object }, notices: string[], cuts: Array<{ position: string, label: string, product: string, rows: Array, notes: string[] }> }}
 *   notices -> the red box and ACTION REQUIRED in the builder email; cuts -> the "Cut to order" block. Never throws.
 */
export function checkLongSpokeFee({ orderData, buildRecipe, buildReport, setting, componentData = null }) {
  const out = { fees: {}, notices: [], cuts: [] };
  try {
    const comps = (buildRecipe && buildRecipe.components) || {};
    const expected = {}, notCalculated = {};
    for (const pos of POS) {
      const wheel = buildReport && buildReport[pos];
      if (!wheel) continue; // not a wheel of this build
      if (!wheel.calculationSuccessful || !wheel.lengths) { notCalculated[pos] = true; continue; }
      const spokes = comps[pos + 'Spokes'] || {};
      const fee = longSpokeFee({ lengths: [wheel.lengths.left.rounded, wheel.lengths.right.rounded], vendor: spokes.vendor, setting });
      out.fees[pos] = fee;
      if (fee.status === 'fee') {
        expected[pos] = fee.variantId;
        const cut = cutRowsOf(buildRecipe, componentData, pos, wheel, fee.overMm);
        out.cuts.push({ position: pos, label: Cap(pos), product: String(spokes.title || 'spokes'), overMm: fee.overMm, ...cut });
      }
    }
    const { units, loose } = longFeeUnits(orderData, expected, setting);
    const name = `"${LONG_FEE_TITLE}"`;
    const lengthsText = (pos) => { const l = buildReport[pos].lengths; return `${l.left.rounded} / ${l.right.rounded} mm`; };
    for (const pos of POS) {
      const mine = units[pos], fee = out.fees[pos], P = Cap(pos);
      if (!fee) {
        if (mine.length) out.notices.push(notCalculated[pos]
          ? `LONG SPOKE FEE NOT VERIFIED: the order has a ${name} line for the ${pos} wheel, but its lengths were not calculated. Check by hand whether it needs spokes over ${UNREADABLE_MATTERS_OVER_MM} mm.`
          : `LONG SPOKE FEE NOT EXPECTED: the order has a ${name} line for the ${pos} wheel, but the build has no ${pos} wheel. Check the order and refund it if it is a mistake.`);
        continue;
      }
      if (fee.status === 'unknown') {
        out.notices.push(`LONG SPOKE FEE NOT CHECKED: ${P} wheel (${lengthsText(pos)}): ${fee.warning}. ${mine.length ? `The order has ${mine.length} ${name} unit for it.` : `The order has no ${name} line for it.`} Check by hand.`);
        continue;
      }
      if (fee.status === 'none') {
        if (mine.length) out.notices.push(`LONG SPOKE FEE NOT EXPECTED: ${P} wheel (${lengthsText(pos)}) needs no long-spoke fee, but the order has a ${name} line for it${mine[0].price !== null ? ` (${money(mine[0].price)})` : ''}. Refund it if it is a mistake.`);
        continue;
      }
      if (!mine.length) { out.notices.push(`LONG SPOKE FEE MISSING: ${P} wheel (${lengthsText(pos)}, ${fee.vendor} spokes over ${fee.overMm} mm) should carry one ${name} line (${money(fee.amount)}), but the order has none. Ask the customer for the difference or cancel before ordering the spokes.`); continue; }
      if (mine.length > 1) out.notices.push(`LONG SPOKE FEE CHARGED TWICE OR MORE: ${P} wheel has ${mine.length} ${name} units; one is expected. Refund the extra.`);
      const unit = mine.find((u) => u.variantId === digits(fee.variantId));
      if (!unit) out.notices.push(`LONG SPOKE FEE WRONG: ${P} wheel: the ${name} line is "${clip(mine[0].variant, 40)}" but the spokes are ${fee.vendor}. Check the order.`);
      else if (unit.price !== null && Math.abs(unit.price - fee.amount) > 0.005) out.notices.push(`LONG SPOKE FEE WRONG AMOUNT: ${P} wheel: the order line is ${money(unit.price)} but the fee is ${money(fee.amount)} today. Check the order.`);
    }
    if (loose.length) out.notices.push(`LONG SPOKE FEE NOT EXPECTED: the order has ${loose.length} more ${name} unit${loose.length === 1 ? '' : 's'} than its wheels account for. Check the order and refund the extra.`);
  } catch (error) {
    console.error('LONG-SPOKE-FEE: the check failed:', error);
    out.notices.push(`LONG SPOKE FEE NOT CHECKED: the check could not run on this order. Check the spoke lengths and the "${LONG_FEE_TITLE}" lines by hand.`);
  }
  return out;
}

/** The "Cut to order" block of the builder email ('' when no wheel needs it, so every other email is unchanged). Email only. */
export function addCutToOrderSection(html, cuts) {
  const list = (Array.isArray(cuts) ? cuts : []).filter((c) => c && c.rows && c.rows.length);
  if (!list.length) return html;
  const body = list.map((c) => {
    const rows = c.rows.map((r) => `<tr><td>${escapeText(r.side === 'left' ? 'Left' : 'Right')}</td><td><strong>${r.count} x ${escapeText(r.length)}mm</strong></td><td>${escapeText(r.color)}</td></tr>`).join('');
    const notes = c.notes.map((n) => `<p style="margin:4px 0">${escapeText(n)}</p>`).join('');
    return `<p style="margin:8px 0 4px"><strong>${escapeText(c.label)} wheel</strong> (${escapeText(c.product)})</p><table style="border-collapse:collapse;width:100%" cellpadding="6" border="1">${rows}</table>${notes}`;
  }).join('');
  const block = `<div style="color:#5c4400;background-color:#FEEFB3;padding:10px 14px;border-radius:3px;margin-bottom:12px"><h3 style="margin:0 0 4px">Cut to order (spokes over ${escapeText(list[0].overMm)} mm)</h3><p style="margin:0">Not stocked at these lengths: order them from the distributor, with counts and lengths in the order notes.</p>${body}</div>`;
  return String(html).replace('<div class="container">', () => '<div class="container">' + block);
}
