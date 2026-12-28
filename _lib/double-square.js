// _lib/double-square.js
// DOUBLE-SQUARE: Jerry builds with Sapim double square nipples. On a shallow rim the nipple pokes through the tire-side hole, so each order says so before the wheel is built.
// The rim's answer is the PRODUCT metafield custom.double_square_status: OK, CHECK or NO (blank = not assessed yet, treated as CHECK). A customer's own rim has no metafield:
// its depth (when the order carries one) is compared with DOUBLE_SQUARE_MIN_DEPTH_MM.
// INTERNAL ONLY (builder email, order tags, order sheet). Never the order note: the customer reads it on the packing slip.
// I9 System builds are not checked: they are laced with Industry Nine's own spokes and nipples.
// Pure except tagDoubleSquare. Never throws.
import { findSystemBuildRecipe, propValue } from './system-build.js';

/** THE ONE PLACE for the number. Minimum depth (mm) of a rim, washer included, for double square nipples. Jerry will give the final number. */
export const DOUBLE_SQUARE_MIN_DEPTH_MM = 21;

export const DOUBLE_SQUARE = {
  NO: { rank: 2, prefix: '[NO DOUBLE SQUARE] ', tag: 'no-double-square' },
  CHECK: { rank: 1, prefix: '[CHECK DOUBLE SQUARE] ', tag: 'check-double-square' }
};
// Property names read from a "Your Own Rim" line. The builder sends none of them today (a later job may add the box).
export const OWN_DEPTH_PROPERTIES = ['Rim depth (mm)', 'Rim Depth (mm)', '_Rim_Depth_mm'];
export const OWN_WASHER_PROPERTIES = ['Washer thickness (mm)', 'Washer Thickness (mm)', '_Washer_Thickness_mm'];

// What a blank status on a store rim means. Only tests/helpers/rims-assessed.mjs changes it, for older tests whose made-up rims have no status.
export const testSettings = { blankMeansOk: false };

const POS = [['front', 'Front'], ['rear', 'Rear']];
const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) && n > 0 ? n : null; };
const mm = (n) => `${Math.round(n * 100) / 100} mm`;
const lines = (orderData) => (Array.isArray(orderData && orderData.line_items) ? orderData.line_items : []).filter((li) => li && typeof li === 'object');

/** Every wheel build recipe of the order, in order (System builds left out). */
export function buildRecipesOf(orderData) {
  if (findSystemBuildRecipe(orderData)) return [];
  const out = [];
  for (const li of lines(orderData)) {
    if (propValue(li, '_is_custom_wheel_build') !== 'true') continue;
    try { const r = JSON.parse(propValue(li, '_build')); if (r && typeof r === 'object') out.push(r); } catch { /* an unreadable recipe is reported elsewhere */ }
  }
  return out;
}

/** The rims of one recipe: [{ position, label, comp }]. A single wheel build only has its own side. */
function rimsOf(recipe) {
  const type = String(recipe.buildType || '');
  return POS.filter(([pos]) => type === 'Wheel Set' || type.toLowerCase() === pos)
    .map(([pos, label]) => ({ position: pos, label, comp: recipe.components && recipe.components[`${pos}Rim`] }))
    .filter((r) => r.comp);
}

const isOwnRim = (comp) => /your own/i.test(`${comp.title || ''} ${comp.vendor || ''}`);
const firstProp = (li, names) => names.map((n) => num(propValue(li, n))).find((v) => v != null) ?? null;

// The "Your Own Rim" line of this wheel (a merged set line reads Front/Rear).
function ownLineOf(orderData, recipe, label) {
  return lines(orderData).find((li) => /^\s*your own rim\b/i.test(String(li.title || li.name || ''))
    && String(propValue(li, 'Wheel') || '').toLowerCase().includes(label.toLowerCase())
    && (!propValue(li, '_BuildID') || !recipe.buildId || String(propValue(li, '_BuildID')) === String(recipe.buildId))) || null;
}

function judgeOwn(orderData, recipe, { label, comp }) {
  const line = ownLineOf(orderData, recipe, label);
  const depth = (line ? firstProp(line, OWN_DEPTH_PROPERTIES) : null) ?? num(comp.rimDepthMm);
  if (depth == null) return { status: 'CHECK', text: `${label} wheel: OWN RIM: depth unknown. Measure before using double square nipples.` };
  const washer = (line ? firstProp(line, OWN_WASHER_PROPERTIES) : null) || 0;
  if (depth + washer >= DOUBLE_SQUARE_MIN_DEPTH_MM) return null;
  return { status: 'NO', text: `DO NOT USE DOUBLE SQUARE NIPPLES on this build: ${label} rim (customer's own) is too shallow (${mm(depth)}; double square needs ${mm(DOUBLE_SQUARE_MIN_DEPTH_MM - washer)} or more${washer ? " with this rim's washers" : ''}).` };
}

function judgeStore(meta, { label, comp }) {
  const raw = String((meta && meta.double_square_status) ?? '').trim().toUpperCase();
  if (raw === 'OK' || (!raw && testSettings.blankMeansOk)) return null;
  const title = String(comp.title || 'unnamed rim').trim();
  const depth = num(meta && meta.rim_depth_mm);
  const depthText = depth == null ? 'depth unknown' : mm(depth);
  if (raw === 'NO') {
    const washer = meta.rim_washer_policy === 'Not Compatible' ? 0 : num(meta.nipple_washer_thickness) || 0;
    const min = DOUBLE_SQUARE_MIN_DEPTH_MM - washer;
    // a rim marked NO that is not under the number (or has no depth) must not claim "needs more than it has"
    const why = depth != null && depth < min ? `is too shallow (${depthText}; double square needs ${mm(min)} or more with this rim's washers)` : `is marked NO for double square (${depthText})`;
    return { status: 'NO', text: `DO NOT USE DOUBLE SQUARE NIPPLES on this build: ${label} rim ${title} ${why}.` };
  }
  if (raw === 'CHECK') return { status: 'CHECK', text: `CHECK before using double square nipples: ${label} rim ${title} (${depthText}) is close to the limit. Test one nipple first.` };
  return { status: 'CHECK', text: `CHECK before using double square nipples: ${label} rim ${title}: rim not assessed for double square yet${raw ? ` (the store field says "${raw}")` : ''}.` };
}

/**
 * @returns {null | { status: 'NO'|'CHECK', prefix: string, tags: string[], lines: string[] }} null when every rim is OK, there are no rims, or the order is a System build.
 * componentData = variant id -> merged custom metafields (the webhook's fetchComponentData). NO lines come first; the prefix follows the worst status.
 */
export function doubleSquareInfo(orderData, componentData) {
  try {
    const found = [];
    const recipes = buildRecipesOf(orderData);
    recipes.forEach((recipe, i) => {
      for (const rim of rimsOf(recipe)) {
        const meta = componentData && rim.comp.variantId ? componentData.get(rim.comp.variantId) : null;
        const r = isOwnRim(rim.comp) ? judgeOwn(orderData, recipe, rim) : judgeStore(meta, rim);
        if (r) found.push({ ...r, text: i ? `Wheel build ${i + 1}: ${r.text}` : r.text });
      }
    });
    if (!found.length) return null;
    found.sort((a, b) => DOUBLE_SQUARE[b.status].rank - DOUBLE_SQUARE[a.status].rank);
    const status = found[0].status;
    return { status, prefix: DOUBLE_SQUARE[status].prefix, tags: [...new Set(found.map((f) => DOUBLE_SQUARE[f.status].tag))], lines: found.map((f) => f.text) };
  } catch (error) {
    console.error('DOUBLE-SQUARE: could not check the rims:', error);
    return { status: 'CHECK', prefix: DOUBLE_SQUARE.CHECK.prefix, tags: [DOUBLE_SQUARE.CHECK.tag], lines: ['CHECK before using double square nipples: the rims of this order could not be checked.'] };
  }
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The banner at the very top of the builder email. Call it LAST so that nothing lands above it. */
export function addDoubleSquareBanner(html, info) {
  if (!info) return html;
  const colors = info.status === 'NO' ? 'color:#fff;background-color:#B00000' : 'color:#5C3C00;background-color:#FFD966';
  const banner = `<div style="${colors};padding:12px;border-radius:3px;margin-bottom:12px;font-size:1.1em">${info.lines.map((t) => `<p style="margin:4px 0"><strong>${esc(t)}</strong></p>`).join('')}</div>`;
  return String(html).replace('<div class="container">', () => '<div class="container">' + banner);
}

export const TAGS_ADD = 'mutation doubleSquareTag($id: ID!, $tags: [String!]!) { tagsAdd(id: $id, tags: $tags) { userErrors { field message } } }';

/** Adds the order tag(s). tagsAdd keeps the tags the order already has. Never throws; false = not added. */
export async function tagDoubleSquare(orderData, info, gql) {
  if (!info) return true;
  const id = orderData && orderData.admin_graphql_api_id;
  try {
    if (!id) throw new Error('the order has no id');
    const data = await gql(TAGS_ADD, { id, tags: info.tags });
    const errors = data && data.tagsAdd && data.tagsAdd.userErrors;
    if (!data || !data.tagsAdd || (errors && errors.length)) throw new Error(errors && errors.length ? errors.map((e) => e.message).join('; ') : 'Shopify returned no tagsAdd result');
    return true;
  } catch (error) {
    console.error(`DOUBLE-SQUARE: order #${orderData && orderData.order_number}: tag not added:`, error && error.message);
    return false;
  }
}
