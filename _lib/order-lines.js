// EMAIL-LINES: two extra lines in the key inputs of the builder email and the order note: "Freehub body: SRAM XD" (rear wheel) and "Rule: <preconfigured rule name>".
// Printed only when the value exists, so every order without them is byte-identical to before. Pure functions, no network.
import { cartNippleOf, nippleInfoFor } from './nipple-build.js'; // NIPPLES-ROW; NIPPLE-LINE-NOTICE
import { convertedNippleLinesOf, nippleLineWheels, nippleColorOfLine, isBuilderNippleLine, isBuilderNippleComponent, sameNippleProduct, nippleProductIdOf, nippleTitleKey, CONVERTED_UNIT_MAX } from './nipple-lines.js'; // NIPPLE-LINE-NOTICE
import { variantPartsOf, isPerSpokeLine, wheelsOfLine } from './per-spoke.js'; // PER-SPOKE-LINE-NOTICE
import { propValue, spokeCountOf } from './system-build.js'; // PER-SPOKE-LINE-NOTICE

// The bodies in the store (XD, XD-R, HG, HG-R, MS) by name. Anything else is printed as the store has it.
const FREEHUB_NAMES = { XD: 'SRAM XD', 'XD-R': 'SRAM XD-R', HG: 'Shimano HG', 'HG-R': 'Shimano HG-R', MS: 'Shimano MicroSpline' };

/** "SRAM XD" for components.rearComponentFreehub.variantTitle "XD"; the raw title for a body not in the list; null when there is none. */
export function freehubBodyName(buildRecipe) {
  const c = buildRecipe && buildRecipe.components && buildRecipe.components.rearComponentFreehub;
  const t = c && typeof c.variantTitle === 'string' ? c.variantTitle.trim() : '';
  if (!t) return null;
  return FREEHUB_NAMES[t.toUpperCase()] || t;
}

/** The _Preconfigured_Rule line property of the wheel line, or null. */
export function ruleNameOf(lineProperties) {
  const p = Array.isArray(lineProperties) ? lineProperties.find((x) => x && x.name === '_Preconfigured_Rule') : null;
  const v = p && typeof p.value === 'string' ? p.value.trim() : '';
  return v || null;
}

// HOPE-ORDER-LINES: what has to be ordered from Hope that the store's part names do not say. INTERNAL ONLY (builder email and order sheet), never the order note: the customer reads it.
//  (a) Pro 5 DH rear hub: Hope sells it with its own body in the hub code. "HG" is the STEEL body (code ends ST), not the aluminium one of the store's freehub choice; XD ends XD.
//      The full code is rebuilt from the holes, colour and spacing (the pattern read on Hope's order site, Dec 24 2026), so it is flagged to be checked. Hope sells DH in 32h and 36h only.
//  (b) Pro 5 Hook Flange front hub on a 15mm axle: one shell, plus the 15mm spacer kit HUB489. A 12mm axle is the hub as shipped: no line.
const HOPE_COLORS = { black: 'N', blue: 'B', orange: 'C', purple: 'PU', red: 'R', silver: 'S', smoke: 'K' };

function hopeHub(buildRecipe, pos) {
  const hub = buildRecipe && buildRecipe.components && buildRecipe.components[`${pos}Hub`];
  if (!hub || String(hub.vendor || '').trim().toLowerCase() !== 'hope') return null;
  const option = (name) => {
    const o = (Array.isArray(hub.selectedOptions) ? hub.selectedOptions : []).find((x) => x && x.name === name);
    return o && typeof o.value === 'string' ? o.value.trim() : '';
  };
  const parts = String(hub.variantTitle || '').split(' / ').map((s) => s.trim());
  return {
    title: String(hub.title || ''),
    spacing: option('Hub Spacing') || parts.find((s) => /\d+x\d+mm/i.test(s)) || '',
    holes: (/^(\d+)h$/i.exec(option('Spoke Count') || parts.find((s) => /^\d+h$/i.test(s)) || '') || [])[1] || '',
    color: HOPE_COLORS[(option('Color') || parts.find((s) => Object.hasOwn(HOPE_COLORS, s.toLowerCase())) || '').toLowerCase()] || ''
  };
}

/** { freehub, code } for a Hope DH rear hub with an HG or XD body; null for every other build. */
export function hopeDhOrder(buildRecipe) {
  const hub = hopeHub(buildRecipe, 'rear');
  if (!hub || !/\(DH\)/i.test(hub.spacing)) return null;
  const c = buildRecipe.components.rearComponentFreehub;
  const body = String((c && c.variantTitle) || '').trim().toUpperCase();
  const end = body === 'HG' ? 'ST' : body === 'XD' ? 'XD' : null;
  if (!end) return null;
  const freehub = end === 'ST' ? STEEL_BODY : 'XD (code ends XD)';
  const width = (/^12x(148|150|157)mm/i.exec(hub.spacing) || [])[1];
  const code = width && /^(32|36)$/.test(hub.holes) && hub.color ? `RHP5DH${hub.holes}${hub.color}${width}${end}` : null;
  return { freehub, code };
}

// HOPE-STEEL-ADDON: a non-DH Pro 5 rear with the HG body. Without the free steel add-on Hope gets the aluminium code (ends SA), with it the steel code (ends ST).
// A code is printed only for a combination Hope lists (read Dec 2026, all seven colours for each): the holes by shell and width below. Anything else (Hook Flange included) says to look it up.
const HOPE_CODE_HOLES = { RHP5: { 148: ['24', '28', '32', '36'], 150: ['32', '36'], '157SB': ['28', '32'] }, RHP5CL: { 148: ['24', '28', '32', '36'] }, RHP5CLHF: { 148: ['28'] } }; // Hook Flange (RHP5CLHF): aluminium only, Hope lists no steel one
const STEEL_BODY = 'Shimano HG STEEL body (Hope code ends ST), not the aluminium HG body';

// STEEL-SWAP: the builder swaps the rear freehub body to the store product "Hope Pro5 Steel Freehub" (one cart line, no add-on line). The build's body then IS the steel one.
const STEEL_PRODUCT_ID = '15610273857843';
function steelSwapped(buildRecipe) {
  const c = buildRecipe && buildRecipe.components && buildRecipe.components.rearComponentFreehub;
  if (!c) return false;
  return String(c.productId || '').split('/').pop() === STEEL_PRODUCT_ID || /^Hope Pro ?5 Steel Freehub$/i.test(String(c.title || '').trim());
}

function hopeHgOrder(buildRecipe, addon) {
  const steel = addon || steelSwapped(buildRecipe);
  const hub = hopeHub(buildRecipe, 'rear');
  if (!hub || !/pro ?5\b/i.test(hub.title)) return null;
  const spacing = hub.spacing || (/\b\d+x\d+mm\b/i.exec(hub.title) || [''])[0];
  if (!spacing || /\(DH\)/i.test(spacing)) return null;
  const c = buildRecipe.components.rearComponentFreehub;
  if (String((c && c.variantTitle) || '').trim().toUpperCase() !== 'HG') return null;
  const shell = /hook(ed)? flange/i.test(hub.title) ? (steel ? null : 'RHP5CLHF') : /cent(er|re) ?lock/i.test(hub.title) ? 'RHP5CL' : /6[- ]?bolt/i.test(hub.title) ? 'RHP5' : null;
  const m = /^12x(148|150|157)mm/i.exec(spacing);
  const width = !m ? null : m[1] !== '157' ? m[1] : /superboost/i.test(spacing) ? '157SB' : null;
  const holes = shell && width ? HOPE_CODE_HOLES[shell][width] : null;
  const code = holes && holes.includes(hub.holes) && hub.color ? `${shell}${hub.holes}${hub.color}${width}${steel ? 'ST' : 'SA'}` : null;
  return { freehub: steel ? STEEL_BODY : 'Shimano HG', code };
}

// HOPE-RS4: an RS4 road rear is ordered with its body in the hub code (RHRS4 + holes + colour + 0 for 130mm or 5 for 135mm + body). Read on Hope's order site, Dec 2026: XDR = SRAM XDR,
// SA = Shimano HG alloy. A ZC code is listed with NO body name, so a Campagnolo build gets no code. The store's freehub variant may still carry a Pro 5 product name: that is said too.
const RS4_HOLES = { 130: ['20', '24', '28', '32', '36'], 135: ['28', '32', '36'] };
const RS4_BODIES = { 'XD-R': { end: 'XDR', freehub: 'SRAM XD-R, Hope RS4 body (code ends XDR)' }, 'HG-R': { end: 'SA', freehub: 'Shimano HG alloy road, Hope RS4 body (code ends SA)' } };

function hopeRs4Order(buildRecipe) {
  const hub = hopeHub(buildRecipe, 'rear');
  if (!hub || !/\brs4\b/i.test(hub.title)) return null;
  const c = buildRecipe.components.rearComponentFreehub;
  const title = String((c && c.variantTitle) || '').trim();
  if (!title) return null;
  const known = RS4_BODIES[title.toUpperCase()];
  const body = known || { end: null, freehub: /^camp/i.test(title) ? 'Campagnolo 11/12s, Hope RS4 body (confirm the code with Hope)' : `${title}, Hope RS4 body (confirm the code with Hope)` };
  const width = (/^10x(130|135)mm/i.exec(hub.spacing) || [])[1];
  const code = body.end && width && RS4_HOLES[width].includes(hub.holes) && hub.color ? `RHRS4${hub.holes}${hub.color}${width === '130' ? 0 : 5}${body.end}` : null;
  return { freehub: body.freehub, code, pro5Name: /pro ?5\b/i.test(String((c && c.title) || '')) };
}

const rs4Lines = (rs4) => [codeLine(rs4.code), ...(rs4.pro5Name ? ['Do not order the Pro 5 freehub body named on the order line: it does not fit an RS4 hub'] : [])];

const codeLine = (code) => code ? `Hope hub part code: ${code} (rebuilt, check against Hope's order page)` : "Hope hub part code: check on Hope's order page";

/** The extra Hope order lines of one wheel; [] for every wheel that needs none. `steel` = this build has the free steel HG body add-on. */
export function hopeOrderLines(buildRecipe, pos, steel = false) {
  if (pos === 'rear') {
    const dh = hopeDhOrder(buildRecipe);
    if (dh) return [codeLine(dh.code)];
    const rs4 = hopeRs4Order(buildRecipe);
    if (rs4) return rs4Lines(rs4);
    const hg = hopeHgOrder(buildRecipe, steel);
    return hg ? [codeLine(hg.code)] : [];
  }
  const hub = hopeHub(buildRecipe, 'front');
  if (!hub || !/hook(ed)? flange/i.test(hub.title)) return [];
  const spacing = hub.spacing || hub.title; // the one-spacing Hook Flange product names it only in its title
  return /\b15x1[01]0/i.test(spacing) ? ['Order the Hook Flange front hub PLUS the 15mm spacer kit HUB489'] : [];
}

// HOPE-STEEL-ADDON: the free "Hope Pro 5 Steel HG Freehub Body" line. Two shapes: the Step 3 hub add-on (_BuildID, Wheel, _AttachedTo "Hub Add-on") and the older accessories-page line (_parent_build_id = <build id>-ACC).
export function isSteelBodyLine(li) {
  return propValue(li, '_product_handle') === 'hope-pro5-steel-hg-freehub-body' || /steel\s+HG\s+freehub/i.test(String((li && (li.title || li.name)) || ''));
}

// A Hope Pro 5 rear hub sold as its own line (not part of a wheel build of this order): the steel body bought with it needs no alarm.
const isHopeRearHubLine = (li) => /^Hope Pro ?5\b.*\bRear Hub\b/i.test(String(li.title || li.name || ''));

/** Every wheel build line of the order, in order: { recipe, steel, takesSteel }. Plus whether a steel line has neither a Hope HG rear of its build nor a stand-alone Hope Pro 5 rear hub. */
function steelOwner(li) {
  const parent = propValue(li, '_parent_build_id');
  if (parent) return String(parent);
  const onRearHub = /hub add-?on$/i.test(String(propValue(li, '_AttachedTo') || '').trim()) && !/^front$/i.test(String(propValue(li, 'Wheel') || '').trim());
  return onRearHub && propValue(li, '_BuildID') ? `${propValue(li, '_BuildID')}-ACC` : '';
}

function steelBuilds(orderData) {
  const items = (Array.isArray(orderData && orderData.line_items) ? orderData.line_items : []).filter((li) => li && typeof li === 'object');
  const steelIds = items.filter(isSteelBodyLine).map(steelOwner);
  const builds = [];
  for (const li of items) {
    if (propValue(li, '_is_custom_wheel_build') !== 'true') continue;
    let recipe = null;
    try { recipe = JSON.parse(propValue(li, '_build')); } catch { recipe = null; }
    if (!recipe || typeof recipe !== 'object') continue;
    const id = `${propValue(li, '_BuildID') || recipe.buildId}-ACC`;
    const takesSteel = !!(hopeHgOrder(recipe, true) || (hopeDhOrder(recipe) || {}).freehub === STEEL_BODY);
    builds.push({ recipe, id, steel: steelIds.includes(id), takesSteel });
  }
  const buildIds = new Set(builds.map((b) => b.id));
  const loneHub = items.some((li) => isHopeRearHubLine(li) && !buildIds.has(`${propValue(li, '_BuildID')}-ACC`));
  const orphan = steelIds.some((id) => !builds.some((b) => b.id === id && b.takesSteel) && !(loneHub && !buildIds.has(id)));
  return { builds, orphan };
}

export const STEEL_ORPHAN = 'Steel body chosen but no matching Hope rear hub in this order: ask the customer.';

/** For the builder email and the order sheet: whether the reported (first) build has the add-on, the Hope lines of the OTHER builds, and the orphan notice. Never throws. */
export function hopeSteelInfo(orderData) {
  try {
    const { builds, orphan } = steelBuilds(orderData);
    const extra = builds.slice(1).flatMap((b, i) => {
      const rs4 = hopeRs4Order(b.recipe), hg = rs4 || hopeHgOrder(b.recipe, b.steel);
      return hg ? [`Wheel build ${i + 2}, rear hub: Freehub body: ${hg.freehub}`, ...(rs4 ? rs4Lines(rs4) : [codeLine(hg.code)]).map((t) => `Wheel build ${i + 2}, rear hub: ${t}`)] : [];
    });
    return { steel: !!(builds[0] && builds[0].steel), extra, orphan: orphan ? [STEEL_ORPHAN] : [] };
  } catch (error) {
    console.error('HOPE-STEEL-ADDON: could not read the order lines:', error);
    return { steel: false, extra: [], orphan: [] };
  }
}

// An order with a steel body line but no wheel build and no Hope Pro 5 rear hub (the build was removed from the cart): no report is made, so one short internal email says it.
export function buildSteelOnlyEmail({ orderData }) {
  const o = orderData || {};
  const n = o.order_number != null ? o.order_number : (o.name || 'n/a');
  const adminUrl = o.id && process.env.SHOPIFY_STORE_DOMAIN ? `https://${process.env.SHOPIFY_STORE_DOMAIN}/admin/orders/${o.id}` : null;
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><div class="container" style="font-family:Arial,sans-serif;max-width:640px">
    <h2>Steel freehub body without a wheel build, order #${escapeText(n)}</h2>
    <p style="color:#D8000C;background-color:#FFD2D2;padding:10px;border-radius:3px"><strong>${escapeText(STEEL_ORPHAN)}</strong></p>
    <p>This order has no wheel build, so there is no spoke report. Nothing was written to the order.${adminUrl ? ` <a href="${escapeText(adminUrl)}">Open the order</a>` : ''}</p></div></body></html>`;
  return { subject: `ACTION REQUIRED: order #${n}: steel freehub body with no wheel build`.replace(/[\r\n]+/g, ' '), html, images: [] };
}

/** The same lines for the order sheet (order-level checks), each naming its wheel. */
export function hopeSheetChecks(buildRecipe, orderData) {
  const info = hopeSteelInfo(orderData);
  const rear = hopeDhOrder(buildRecipe) || hopeRs4Order(buildRecipe) || hopeHgOrder(buildRecipe, info.steel);
  const body = rear ? [`Rear hub: Freehub body: ${rear.freehub}`] : [];
  return [...hopeOrderLines(buildRecipe, 'front').map((t) => `Front hub: ${t}`), ...body, ...hopeOrderLines(buildRecipe, 'rear', info.steel).map((t) => `Rear hub: ${t}`), ...info.extra, ...info.orphan];
}

/** Put the two values on the wheels' inputs (rear gets the freehub body, both get the rule). Wheels that did not calculate have no inputs and are skipped. */
export function attachOrderLines(report, buildRecipe, lineProperties, orderData) {
  const freehub = freehubBodyName(buildRecipe), rule = ruleNameOf(lineProperties);
  if (!report) return report;
  const { steel } = hopeSteelInfo(orderData); // HOPE-STEEL-ADDON
  for (const pos of ['front', 'rear']) {
    const w = report[pos];
    if (!w || !w.calculationSuccessful || !w.inputs) continue;
    if (pos === 'rear' && freehub) w.inputs.freehubBody = freehub;
    if (rule) w.inputs.ruleName = rule;
    // HOPE-ORDER-LINES: separate keys, read by the builder email only, so the order note stays as it was
    const body = pos === 'rear' ? hopeDhOrder(buildRecipe) || hopeRs4Order(buildRecipe) || hopeHgOrder(buildRecipe, steel) : null, hope = hopeOrderLines(buildRecipe, pos, steel);
    if (body) w.inputs.hopeFreehub = body.freehub;
    if ((steel || (steelSwapped(buildRecipe) && !hopeDhOrder(buildRecipe))) && body && body.freehub === STEEL_BODY) w.inputs.freehubBody = 'Shimano HG steel'; // the order note too (the customer chose it): plain words, no part code
    if (hope.length) w.inputs.hopeLines = hope;
  }
  return report;
}

// ROAD-FREEHUB-FLAG: a road freehub body for a 12x148mm hub is bought separately and fitted in the shop. Its variant title holds "(12x148 hub)". One red line per body, read from
// the order's own lines (so it covers several wheelsets and a hub bought alone); the build recipes are read only when no line names such a body. Internal texts only: never the
// order note (the customer reads it on the packing slip). Returns [] for every other order. Never throws.
const ROAD_BODY = /\(12x148 hub\)/i;
function roadBodyText(productTitle, variantTitle) {
  const product = String(productTitle || '').trim(), variant = String(variantTitle || '').trim();
  const type = /^XD-?R\b/i.test(variant) ? 'XD-R' : /^HG\b/i.test(variant) ? 'HG-R' : null;
  const maker = (/^(.*?)(?:\s+Ratchet(?:\s+EXP)?)?\s+Freehub$/i.exec(product) || [])[1];
  if (!type || !maker) return { what: [product, variant].filter(Boolean).join(' - '), source: '' };
  return { what: `${maker} ${type}`, source: ` (${product})` };
}
export function roadBodyNotices(orderData) {
  try {
    const items = (Array.isArray(orderData && orderData.line_items) ? orderData.line_items : []).filter((li) => li && typeof li === 'object');
    const counts = new Map();
    const add = (productTitle, variantTitle, quantity) => {
      const t = roadBodyText(productTitle, variantTitle), key = `${t.what}|${t.source}`, q = Math.floor(Number(quantity));
      const n = Number.isFinite(q) && q > 0 ? q : 1;
      counts.set(key, { ...t, n: (counts.has(key) ? counts.get(key).n : 0) + n });
    };
    for (const li of items) if (ROAD_BODY.test(String(li.variant_title || ''))) add(li.title, li.variant_title, li.quantity);
    if (!counts.size) {
      for (const li of items) {
        if (propValue(li, '_is_custom_wheel_build') !== 'true') continue;
        let body = null;
        try { body = JSON.parse(propValue(li, '_build')).components.rearComponentFreehub; } catch { body = null; }
        if (body && ROAD_BODY.test(String(body.variantTitle || ''))) add(body.title, body.variantTitle, li.quantity);
      }
    }
    return [...counts.values()].map((c) => `ORDER ROAD FREEHUB BODY: ${c.what}${c.n > 1 ? ` x${c.n}` : ''}${c.source}.`);
  } catch (error) {
    console.error('ROAD-FREEHUB-FLAG: could not read the order lines:', error);
    return [];
  }
}

// The internal email for an order with a road body but no wheel build and no loose spares (a hub bought alone). Nothing is written to the order.
export function buildRoadBodyOnlyEmail({ orderData, road }) {
  const o = orderData || {};
  const n = o.order_number != null ? o.order_number : (o.name || 'n/a');
  const adminUrl = o.id && process.env.SHOPIFY_STORE_DOMAIN ? `https://${process.env.SHOPIFY_STORE_DOMAIN}/admin/orders/${o.id}` : null;
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><div class="container" style="font-family:Arial,sans-serif;max-width:640px">
    <h2>Road freehub body to order for order #${escapeText(n)}</h2>
    <ul style="color:#D8000C;background-color:#FFD2D2;padding:10px 10px 10px 28px;border-radius:3px">${road.map((t) => `<li><strong>${escapeText(t)}</strong></li>`).join('')}</ul>
    <p>This order has no wheel build, so there is no spoke report. Nothing was written to the order.${adminUrl ? ` <a href="${escapeText(adminUrl)}">Open the order</a>` : ''}</p></div></body></html>`;
  return { subject: `ACTION REQUIRED: order #${n}: road freehub body to order`.replace(/[\r\n]+/g, ' '), html, images: [] };
}

export const escapeText = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// NIPPLES-ROW: "Nipples: Sapim Brass Nipples (Silver)" in the key inputs of a wheel of a Standard studio build (the theme's standardStudio key) whose nipples are ONE color.
// A wheel with mixed colors already has its own nipple section and pull list (wheel.nipples), so it gets no row; builds without the studio key are untouched.
export function attachNippleRows(report, buildRecipe, studioWheels) {
  if (!report || !Array.isArray(studioWheels)) return report;
  for (const sw of studioWheels) {
    if (!sw || sw.nipples) continue;
    const wheel = report[sw.position];
    if (!wheel || !wheel.calculationSuccessful || !wheel.inputs) continue;
    const cart = cartNippleOf(buildRecipe, sw.position);
    if (!cart) continue;
    wheel.inputs.nipplesRow = cart.color ? `${cart.product} (${cart.color})` : cart.product;
  }
  return report;
}

// ORDER-CHECK-FLAGS (1): the report covers ONE wheel build. When the order has more (a second build line, or a build line with quantity above 1) the webhook calculates and deducts
// the first build once and says nothing about the rest; this returns the sentence that now goes into the note's WARNINGS, the top of the builder email and the subject.
export function extraBuildNotice(orderData, buildLine) {
  const lines = (Array.isArray(orderData && orderData.line_items) ? orderData.line_items : []).filter((li) => Array.isArray(li && li.properties)
    && li.properties.some((p) => p && p.name === '_is_custom_wheel_build' && p.value === 'true') && li.properties.some((p) => p && p.name === '_build'));
  const parts = [];
  if (lines.length > 1) parts.push(`This order has ${lines.length} wheel build lines. Only the FIRST was calculated and only its spokes were deducted; calculate and deduct the other ${lines.length - 1} by hand`);
  const q = Number(buildLine && buildLine.quantity);
  if (Number.isFinite(q) && q > 1) parts.push(`The wheel build line has quantity ${q}. The report and the spoke deduction cover ONE wheelset; deduct the spokes for the other ${q - 1} by hand`);
  return parts.length ? `${parts.join('. ')}.` : null;
}

// ORDER-CHECK-FLAGS (2): a red notice at the top of the builder email (same look as the "order note could not be written" notice).
export function addAttentionNotice(html, texts) {
  const list = (Array.isArray(texts) ? texts : []).filter(Boolean);
  if (!list.length) return html;
  const notice = `<p style="color:#D8000C;background-color:#FFD2D2;padding:10px;border-radius:3px"><strong>Check this order by hand:</strong> ${list.map(escapeText).join(' ')}</p>`;
  return String(html).replace('<div class="container">', () => '<div class="container">' + notice);
}

// ORDER-CHECK-FLAGS (3): the subject says ACTION REQUIRED when a calculated wheel's stock was not deducted (stockFlag = anySideNotDeducted) or when the report carries an attention text.
// A wheel that could not be calculated (CALC FAILED) still does NOT flag the subject: that is the earlier, tested decision (tests/not-deducted-flag.test.js); its red box in the email and the note say so.
export function reportNeedsAction(report, stockFlag) {
  return !!(stockFlag || (report && Array.isArray(report.attention) && report.attention.length));
}

// PER-SPOKE-LINE-NOTICE: builder spoke products now sell "Each" variants (Length "Each"): the spoke cart line holds quantity = the wheel's spoke count (a merged Front/Rear line = front + rear).
// A quantity that is too LOW is an under-charge (the customer paid for fewer spokes than the build needs); a quantity that is too HIGH is an over-charge. This returns the sentences that go into the
// note's WARNINGS, the red box at the top of the builder email and ACTION REQUIRED in the subject (same mechanism as extraBuildNotice). Pure, no network, reads only data already in the order.
//  - Only lines whose variant is "Each" are ever judged. Old flat "-" lines, older per-colour length lines and every non-spoke line are never touched; an order without Each lines returns [].
//  - Lines are added up per spoke product and per wheel(s) they name, and only the lines of THIS build (same _BuildID as the wheel build line the report covers; a line of another build is not ours
//    to judge, extraBuildNotice already says the order has a second build). A line with no _BuildID counts for this build.
//  - Never throws: an order whose lines cannot be read gives one neutral sentence and the rest of the report still runs.
const POS = ['front', 'rear'];
const money = (n) => `$${(Math.round(n * 100) / 100).toFixed(2)}`;
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
export function perSpokeLineNotice(orderData, buildRecipe) {
  try {
    const items = Array.isArray(orderData && orderData.line_items) ? orderData.line_items : [];
    const lines = items.filter((li) => li && typeof li === 'object' && isPerSpokeLine(li));
    if (!lines.length) return [];
    const comps = (buildRecipe && buildRecipe.components) || {};
    const buildLine = items.find((li) => li && propValue(li, '_is_custom_wheel_build') === 'true' && propValue(li, '_build') != null);
    const buildId = buildLine ? propValue(buildLine, '_BuildID') : undefined;
    const orderNo = orderData && (orderData.order_number || orderData.name);
    const tag = orderNo ? ` (order #${String(orderNo).replace(/^#/, '')})` : '';
    const lc = (s) => String(s == null ? '' : s).trim().toLowerCase();
    const groups = new Map();
    for (const li of lines) {
      const id = propValue(li, '_BuildID');
      if (buildId != null && id != null && String(id) !== String(buildId)) continue; // another build's line
      const title = lc(li.title || li.name);
      const users = POS.filter((p) => comps[p + 'Spokes'] && lc(comps[p + 'Spokes'].title) === title);
      if (!users.length) continue; // not a spoke line of this build's recipe: not ours to judge
      const named = wheelsOfLine(li);
      const wheels = named.length ? named.filter((p) => users.includes(p)) : users;
      if (!wheels.length) continue;
      const key = `${title}|${wheels.join('+')}`;
      if (!groups.has(key)) groups.set(key, { title: String(li.title || li.name || '').trim(), wheels, lines: [] });
      groups.get(key).lines.push(li);
    }
    const out = [];
    for (const g of groups.values()) {
      const counts = g.wheels.map((p) => spokeCountOf(buildRecipe, p));
      if (counts.some((n) => !n)) continue; // the recipe has no spoke count for a wheel of this group: nothing to compare against
      const expected = counts.reduce((a, b) => a + b, 0);
      const have = g.lines.reduce((s, li) => s + (Math.floor(Number(li.quantity)) || 0), 0);
      if (have === expected) continue;
      const priced = g.lines.filter((li) => Number.isFinite(Number(li.price)) && Number(li.price) > 0 && (Number(li.quantity) || 0) > 0);
      const unit = priced.length ? priced.reduce((s, li) => s + Number(li.price) * Number(li.quantity), 0) / priced.reduce((s, li) => s + Number(li.quantity), 0) : null;
      const diff = Math.abs(expected - have);
      const colours = [...new Set(g.lines.map((li) => variantPartsOf(li)[0] || 'unknown'))].join(', ');
      const where = g.wheels.length === 2 ? 'front and rear wheels' : `${g.wheels[0]} wheel`;
      const need = g.wheels.length === 2 ? `${counts[0]} front + ${counts[1]} rear = ${plural(expected, 'spoke')}` : `${counts[0]} ${g.wheels[0]} spokes`;
      const base = `${g.title} (${colours}), ${where}: the build needs ${need} but the per-spoke line${g.lines.length === 1 ? '' : 's'} ${g.lines.length === 1 ? 'has quantity' : 'add up to'} ${have}`;
      const sum = unit != null ? ` (${diff} x ${money(unit)} before any discount)` : '';
      if (have < expected) out.push(`SPOKE LINE QUANTITY TOO LOW${tag}: ${base}, so ${plural(diff, 'spoke')} ${diff === 1 ? 'is' : 'are'} missing${unit != null ? ` and the order is under-charged by about ${money(diff * unit)}${sum}` : ''}. Ask the customer for the difference or cancel before building`);
      else out.push(`SPOKE LINE QUANTITY TOO HIGH${tag}: ${base}, so ${plural(diff, 'spoke')} ${diff === 1 ? 'is' : 'are'} charged that the build does not use${unit != null ? ` and the order is over-charged by about ${money(diff * unit)}${sum}` : ''}. Check the order and refund the difference if it is a mistake`);
    }
    return out;
  } catch (error) {
    console.error('PER-SPOKE-LINE-NOTICE: could not read the spoke lines:', error);
    return ["Per-spoke line check: this order's spoke lines could not be read, so the spoke line quantities were not checked. Check them by hand"];
  }
}

// NIPPLE-LINE-MISSING: a wheel whose nipples are priced per nipple, on an order with no nipple line for it (removed from the cart, or never added), is not charged and no nipple stock is deducted.
// The sign that a wheel is priced per nipple is its own _build: perUnit on the nipple component, or a component price below $2.00 (a page that counted the nipple once per wheel). Quiet for:
// flat per-wheel builds ($19.99 / $25.99), I9 System wheels, preconfigured (_Preconfigured_Rule) one-line sets, own / included / virtual nipples, and nipple products other than the two builder ones.
function missingNippleLineNotices(orderData, buildRecipe, componentData) {
  const data = { componentData, orderData };
  const items = Array.isArray(orderData && orderData.line_items) ? orderData.line_items : [];
  const buildLine = items.find((li) => li && propValue(li, '_is_custom_wheel_build') === 'true' && propValue(li, '_build') != null);
  if (!buildLine || !buildRecipe || buildRecipe.system || propValue(buildLine, '_Preconfigured_Rule') != null) return [];
  const lc = (s) => String(s == null ? '' : s).trim().toLowerCase();
  const buildId = propValue(buildLine, '_BuildID');
  const nippleLines = items.filter((li) => {
    if (!isBuilderNippleLine(li)) return false;
    const id = propValue(li, '_BuildID');
    return !(buildId != null && id != null && String(id) !== String(buildId));
  });
  const wheelsOfBuild = POS.filter((p) => lc(buildRecipe.buildType) === 'wheel set' || lc(buildRecipe.buildType) === p);
  const groups = new Map();
  for (const p of wheelsOfBuild) {
    const comp = buildRecipe.components && buildRecipe.components[`${p}Nipples`];
    if (!comp || comp.isVirtual || comp.supplied || comp.isIncluded || comp.vendor === 'Your Own Component') continue;
    if (!isBuilderNippleComponent(comp, data)) continue;
    const unitCents = Number((comp.perUnit && comp.perUnit.unitCents) || comp.price);
    if (!(unitCents > 0 && unitCents < CONVERTED_UNIT_MAX * 100)) continue; // flat per-wheel price: not a per-nipple wheel
    if (nippleLines.some((li) => sameNippleProduct(li, comp, data) && nippleLineWheels(li).includes(p))) continue;
    const key = `${comp.title}|${unitCents}`;
    if (!groups.has(key)) groups.set(key, { title: String(comp.title).trim(), unit: unitCents / 100, wheels: [] });
    groups.get(key).wheels.push(p);
  }
  const orderNo = orderData.order_number || orderData.name;
  const tag = orderNo ? ` (order #${String(orderNo).replace(/^#/, '')})` : '';
  return [...groups.values()].map((g) => {
    const counts = g.wheels.map((p) => spokeCountOf(buildRecipe, p));
    const where = g.wheels.length === 2 ? 'front and rear wheels' : `${g.wheels[0]} wheel`;
    const known = counts.every((n) => n);
    const total = counts.reduce((a, b) => a + (b || 0), 0);
    const need = !known ? 'nipples' : g.wheels.length === 2 ? `${counts[0]} front + ${counts[1]} rear = ${plural(total, 'nipple')}` : `${counts[0]} ${g.wheels[0]} nipples`;
    const cost = known ? ` and the order is under-charged by about ${money(total * g.unit)} (${total} x ${money(g.unit)} before any discount)` : '';
    return `NIPPLE LINE MISSING${tag}: ${g.title}, ${where}: the build needs ${need} but the order has no nipple line for ${g.wheels.length === 2 ? 'them' : 'it'}, so no nipple stock was deducted${cost}. Ask the customer for the difference or cancel before building`;
  });
}

// NIPPLE-LINE-NOTICE (nipple per-count): builder nipple products sell per nipple (unit price below $2.00): the nipple cart line holds quantity = the wheel's hole count, one line per colour on
// a mixed wheel (a merged Front/Rear line = front + rear). A converted line whose quantity differs from the wheel's count is an under-charge (too LOW: a stale tab or cart still adds ONE nipple) or an
// over-charge (too HIGH); a right total with the wrong colours is a colour mismatch against the Studio's colour counts. Same mechanism as perSpokeLineNotice: note WARNINGS, red box, subject ACTION REQUIRED.
//  - Only converted lines are ever judged (unit price below $2.00 on the two builder nipple products). Old flat lines ($19.99 / $25.99, quantity 1 per wheel) and every other line are never touched.
//  - Only lines of THIS build (same _BuildID) whose product is the nipple product of this build's recipe. A solid wheel expects one colour x the hole count; a mixed wheel the Studio's colour counts.
//  - A wheel priced per nipple that arrives with NO nipple line at all is reported too (NIPPLE-LINE-MISSING, below).
//  - Never throws: an order whose lines cannot be read gives one neutral sentence.
export function nippleLineNotice(orderData, buildRecipe, componentData = null) {
  try {
    const out = missingNippleLineNotices(orderData, buildRecipe, componentData); // NIPPLE-LINE-MISSING
    const lines = convertedNippleLinesOf(orderData);
    if (!lines.length) return out;
    const comps = (buildRecipe && buildRecipe.components) || {};
    const orderNo = orderData && (orderData.order_number || orderData.name);
    const tag = orderNo ? ` (order #${String(orderNo).replace(/^#/, '')})` : '';
    const lc = (s) => String(s == null ? '' : s).trim().toLowerCase();
    const groups = new Map();
    for (const li of lines) {
      const users = POS.filter((p) => comps[p + 'Nipples'] && sameNippleProduct(li, comps[p + 'Nipples'], { componentData, orderData }));
      if (!users.length) continue; // not the nipple product of this build's recipe: not ours to judge
      const named = nippleLineWheels(li);
      const wheels = named.filter((p) => users.includes(p));
      if (!wheels.length) continue;
      const product = nippleProductIdOf(comps[wheels[0] + 'Nipples'], { componentData, orderData }) || nippleTitleKey(li.title || li.name);
      const key = `${product}|${wheels.join('+')}`;
      if (!groups.has(key)) groups.set(key, { title: String(li.title || li.name || '').trim(), wheels, lines: [] });
      groups.get(key).lines.push(li);
    }
    for (const g of groups.values()) {
      const counts = g.wheels.map((p) => spokeCountOf(buildRecipe, p));
      if (counts.some((n) => !n)) continue; // no hole count for a wheel of this group: nothing to compare against
      const expected = counts.reduce((a, b) => a + b, 0);
      const have = g.lines.reduce((s, li) => s + (Math.floor(Number(li.quantity)) || 0), 0);
      const priced = g.lines.filter((li) => Number.isFinite(Number(li.price)) && Number(li.price) > 0 && (Number(li.quantity) || 0) > 0);
      const unit = priced.length ? priced.reduce((s, li) => s + Number(li.price) * Number(li.quantity), 0) / priced.reduce((s, li) => s + Number(li.quantity), 0) : null;
      const where = g.wheels.length === 2 ? 'front and rear wheels' : `${g.wheels[0]} wheel`;
      const need = g.wheels.length === 2 ? `${counts[0]} front + ${counts[1]} rear = ${plural(expected, 'nipple')}` : `${counts[0]} ${g.wheels[0]} nipples`;
      const colours = [...new Set(g.lines.map((li) => nippleColorOfLine(li)))].join(', ');
      const base = `${g.title} (${colours}), ${where}: the build needs ${need} but the nipple line${g.lines.length === 1 ? '' : 's'} ${g.lines.length === 1 ? 'has quantity' : 'add up to'} ${have}`;
      if (have !== expected) {
        const diff = Math.abs(expected - have);
        const sum = unit != null ? ` (${diff} x ${money(unit)} before any discount)` : '';
        if (have < expected) out.push(`NIPPLE LINE QUANTITY TOO LOW${tag}: ${base}, so ${plural(diff, 'nipple')} ${diff === 1 ? 'is' : 'are'} missing${unit != null ? ` and the order is under-charged by about ${money(diff * unit)}${sum}` : ''}. Ask the customer for the difference or cancel before building`);
        else out.push(`NIPPLE LINE QUANTITY TOO HIGH${tag}: ${base}, so ${plural(diff, 'nipple')} ${diff === 1 ? 'is' : 'are'} charged that the build does not use${unit != null ? ` and the order is over-charged by about ${money(diff * unit)}${sum}` : ''}. Check the order and refund the difference if it is a mistake`);
        continue;
      }
      // the total is right: the colours per line must equal the colours of the build (solid wheel: its colour x the hole count; mixed wheel: the Studio's colour counts)
      const want = new Map(); let known = true;
      g.wheels.forEach((p, i) => {
        const half = counts[i] / 2;
        const info = nippleInfoFor(buildRecipe, p, { drive: { n: half }, rotor: { n: half } }, null);
        if (info.nipples) info.nipples.counts.all.forEach((c) => want.set(lc(c.color), (want.get(lc(c.color)) || 0) + c.n));
        else { const cart = cartNippleOf(buildRecipe, p); if (cart && cart.color) want.set(lc(cart.color), (want.get(lc(cart.color)) || 0) + counts[i]); else known = false; }
      });
      if (!known) continue;
      const got = new Map();
      for (const li of g.lines) got.set(lc(nippleColorOfLine(li)), (got.get(lc(nippleColorOfLine(li))) || 0) + (Math.floor(Number(li.quantity)) || 0));
      const names = new Map([...g.lines.map((li) => [lc(nippleColorOfLine(li)), nippleColorOfLine(li)])]);
      const bad = [...new Set([...want.keys(), ...got.keys()])].filter((k) => (want.get(k) || 0) !== (got.get(k) || 0));
      if (bad.length) {
        const fmt = (m) => [...m.entries()].filter(([, n]) => n > 0).map(([k, n]) => `${names.get(k) || k.replace(/^./, (c) => c.toUpperCase())} x${n}`).join(', ');
        out.push(`NIPPLE LINE COLORS DO NOT MATCH THE BUILD${tag}: ${g.title}, ${where}: the build uses ${fmt(want)} but the nipple lines are ${fmt(got)} (the stock deducted is by line). Check the nipple lines by hand`);
      }
    }
    return out;
  } catch (error) {
    console.error('NIPPLE-LINE-NOTICE: could not read the nipple lines:', error);
    return ["Nipple line check: this order's nipple lines could not be read, so the nipple line quantities were not checked. Check them by hand"];
  }
}
