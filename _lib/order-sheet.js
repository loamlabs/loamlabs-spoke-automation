// _lib/order-sheet.js
// ORDER-SHEET: the "order sheet" of a builder order as ONE plain JSON object: wheels, lengths per side with their source, the numbered per-spoke list, the high / low tension
// lists, warnings and ORDER-CHECK flags, customer-supplied parts, the I9 order list (System; for Standard orders with I9 hubs / rims the "I9 PARTS TO ORDER" list) and everything needed to redraw the spoke maps. No images in here.
//
//   const sheet = buildOrderSheet({ orderData, componentData, buildReport });
//
// PURE: no network, no Shopify write, no email, no inventory, no clock except `calculatedAt` (inject it in tests). It reads the order the way the webhook does (the hidden `_build`
// line property) and reuses the SAME functions the email and the order note use, so the lengths and the counts on the sheet are the ones in the email.
// Standard (non-System) lengths come from the calculation engine of api/index.js; the caller passes its result as `buildReport` (this file does not import the webhook).
// PRIVACY: the sheet is built from a whitelist of fields. No customer name, email, address or phone, and no order note, ever (tests/order-sheet.test.js fails if one appears).
// The numbers come from _lib/spoke-numbering.js (the only place that knows the rule).

import { findSystemBuildRecipe, findWheelBuildLineItem, parseBuildRecipe, systemWheels, hexFor } from './system-build.js';
import { findStandardStudioRecipe, standardWheels } from './standard-build.js';
import { standardLengthsOf } from './standard-report.js';
import { lengthsFor, imageSpecsFor, highSideOf, lowSideOf } from './system-report.js';
import { calculateSystemSpokeLengths } from './system-lengths.js';
import { suppliedSummary, PARTS_MUST_ARRIVE } from './own-parts.js';
import { extraBuildNotice } from './order-lines.js';
import { buildI9OrderList, i9PartsWheels } from './i9-order-list.js';
import { geometry } from './studio-geometry.js';
import { numberSpokes, numberingFor } from './spoke-numbering.js';
import { checkBeforeBuildingLines } from './rim-length-estimate.js';
import { buildGuide, GUIDE_HEADING } from './system-build-guide.js'; // I9-BUILD-GUIDE: the same lines as the internal email, per wheel
import { planSpares } from './system-spares.js'; // SYSTEM-SPARES: the customer's spare spokes, so a recalculated I9 list counts them as the email does

// 1: PR 1 / PR 2. 2: adds `orderList` (+ orderListStatus, orderListNote). 3: the PR 1 field `i9OrderList` is gone (its data is in `orderList`: text, cartLink, cartLinkAdds, orderByEmailText, snapshotDate).
// A saved row of any older version still loads and is answered as stored (a row of version 1 or 2 may carry `i9OrderList`; the reader ignores it, the dashboard keeps its legacy card for them).
export const ORDER_SHEET_VERSION = 3;

export class OrderSheetError extends Error {
  constructor(code, message) { super(message); this.name = 'OrderSheetError'; this.code = code; }
}

const SIDES = ['drive', 'rotor'];
const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : '');
const str = (v, max = 200) => (v == null ? null : String(v).slice(0, max));
const rows = (list) => (Array.isArray(list) ? list.map((c) => ({ color: str(c.color, 60), n: Number(c.n) || 0 })) : []);

// the length lookup result of one wheel -> the sheet's lengths object (left = rotor side, right = drive side everywhere in this code base)
function lengthsOfSheet(l) {
  if (l && !l.pending && l.partial && (Number(l.left) > 0 || Number(l.right) > 0)) { // SYSTEM-MODEL-PICK: one side is not computed (the Solix 8-spoke side)
    return { status: 'partial', rotorMm: Number(l.left) > 0 ? Number(l.left) : null, driveMm: Number(l.right) > 0 ? Number(l.right) : null, text: str(l.text, 500), sourceText: str(l.sourceText, 400), chart: null, caveat: str(l.extra, 500), sideLabels: null, internalText: str(l.internalText, 500), lines: Array.isArray(l.detailLines) ? l.detailLines.map((x) => str(x, 300)) : (Array.isArray(l.lines) ? l.lines.map((x) => str(x, 300)) : []) };
  }
  if (!l || l.pending || !(Number(l.left) > 0) || !(Number(l.right) > 0)) {
    return { status: 'not-calculated', rotorMm: null, driveMm: null, text: str(l && l.text, 500) || 'Spoke lengths: not calculated', sourceText: null, chart: null, caveat: null, sideLabels: null, internalText: null };
  }
  return {
    status: 'calculated', rotorMm: Number(l.left), driveMm: Number(l.right), text: str(l.text, 500), sourceText: str(l.sourceText, 400),
    chart: l.chart ? { section: str(l.chart.section, 80), model: str(l.chart.model, 80), partNumber: str(l.chart.partNumber, 30), erd: l.chart.erd != null ? Number(l.chart.erd) : null, hub: str(l.chart.hub, 40), ...(l.estimatedText ? { estimated: true, estimatedText: str(l.estimatedText, 300) } : {}) } : null,
    caveat: str(l.extra, 500), sideLabels: l.sideLabels && l.sideLabels.left && l.sideLabels.right ? { rotor: str(l.sideLabels.left, 40), drive: str(l.sideLabels.right, 40) } : null,
    internalText: str(l.internalText, 500),
    ...(Array.isArray(l.lines) && l.lines.length ? { lines: (Array.isArray(l.detailLines) ? l.detailLines : l.lines).map((x) => str(x, 300)) } : {}) // SYSTEM-MODEL-PICK: spoke model per side, CHECK and notice lines (only when there are any)
  };
}

// numbered spokes, lists, redraw data and image descriptors of one wheel; problems become warnings, never exceptions
function drawingPart(w, numbering) {
  const out = { spokes: [], lists: { drive: [], rotor: [] }, highSide: null, lowSide: null, redraw: null, images: [], warnings: [] };
  const config = w.config || null;
  if (!config) { out.warnings.push(`${w.label} wheel: no wheel geometry in the build data, so no spoke numbers and no spoke map.`); return out; }
  let geom;
  try {
    const cfg = w.standard === true ? { autoValvePhase: true, wheels: { [w.position]: config } } : { wheels: { [w.position]: config } }; // the same call the pictures use
    geom = geometry(cfg)[w.position];
  } catch (e) { out.warnings.push(`${w.label} wheel: geometry error (${str(e && e.message, 100)}), so no spoke numbers and no spoke map.`); return out; }
  const equal = geom.drive.length === geom.rotor.length;
  if (equal) { out.highSide = highSideOf(w.position); out.lowSide = lowSideOf(w.position); }
  const list = numberSpokes({ position: w.position, geom, colors: w.colors, numbering });
  out.spokes = list.map((s) => ({ number: s.number, text: s.text, side: s.side, k: s.k, color: s.color, high: s.high }));
  for (const side of SIDES) out.lists[side] = list.filter((s) => s.side === side).map((s) => ({ number: s.number, text: s.text, color: s.color }));
  out.redraw = {
    config: JSON.parse(JSON.stringify(config)), colors: { drive: [...w.colors.drive], rotor: [...w.colors.rotor] },
    colorsHex: { drive: w.colors.drive.map((c) => (w.hexOf || hexFor)(c)), rotor: w.colors.rotor.map((c) => (w.hexOf || hexFor)(c)) },
    hubColor: str(w.hubColor, 60), hubColorHex: w.hubColorHex || null, valveColor: w.valveColor || null, valveLight: w.valveLight === undefined ? null : w.valveLight,
    rimRing: w.rimRing === undefined ? null : w.rimRing, nipplesHex: w.nipples && w.nipples.hex ? JSON.parse(JSON.stringify(w.nipples.hex)) : (w.nipplePicture ? JSON.parse(JSON.stringify(w.nipplePicture)) : null), // one-color wheel: the cart color, picture only
    autoValvePhase: w.standard === true
  };
  out.images = imageSpecsFor(w.position, !w.isMultiColor, w.sideLabels || null).map((spec) => ({
    wheel: w.position, cid: spec.cid, view: spec.cid.endsWith('-all-spokes') ? 'all' : (spec.sides[0] === highSideOf(w.position) ? 'high' : 'low'), caption: spec.caption, sides: spec.sides, pov: spec.pov
  }));
  return out;
}

function wheelEntry(w, lengths, extra = {}, numbering) {
  const part = drawingPart(w, numbering);
  const equalSides = part.highSide != null;
  return {
    position: w.position, label: w.label,
    hubModel: str(w.hubModel, 60), hubTitle: str(w.hubTitle, 160), hubVariantTitle: str(w.hubVariantTitle, 160), hubColor: str(w.hubColor, 60), freehub: str(w.freehub, 60),
    rimTitle: str(w.rimTitle, 200), spokeCountLabel: str(w.spokeCountLabel, 80), total: Number(w.total) || null, ratio: equalSides ? '1:1' : '2:1',
    highSide: part.highSide, lowSide: part.lowSide,
    sides: {
      drive: { count: w.config ? w.config.drive.n : null, lengthMm: lengths.driveMm, counts: rows(w.counts && w.counts.drive) },
      rotor: { count: w.config ? w.config.rotor.n : null, lengthMm: lengths.rotorMm, counts: rows(w.counts && w.counts.rotor) }
    },
    lengths, counts: rows(w.counts && w.counts.all), isMultiColor: !!w.isMultiColor,
    spokes: part.spokes, lists: part.lists, images: part.images, redraw: part.redraw,
    supplied: w.supplied ? { rim: !!w.supplied.rim, hub: !!w.supplied.hub, rimText: str(w.supplied.rimText, 120), hubText: str(w.supplied.hubText, 120), rimApproved: !!w.supplied.rimApproved, hubApproved: !!w.supplied.hubApproved } : null,
    warnings: [...(w.warnings || []), ...part.warnings].map((t) => str(t, 600)),
    ...extra
  };
}

// I9-BUILD-GUIDE: `guide` on each System wheel and `guideHeading` on the sheet, only when there is something to say. Internal (the sheet is the builder's, never the customer's).
// Built by the same function as the email block. Any error leaves BOTH keys out; the sheet is still built.
function attachGuide(sheet, wheels, lengthsByPos, recipe, builder) {
  try {
    const found = builder({ wheels, lengthsByPos, recipe }).filter((g) => g && Array.isArray(g.lines) && g.lines.length);
    const parts = found.map((g) => ({ position: g.position, guide: { title: String(g.title), lines: g.lines.map(String), side: g.side } }));
    let attached = 0;
    for (const p of parts) {
      const wheel = sheet.wheels.find((w) => w.position === p.position);
      if (wheel) { wheel.guide = p.guide; attached += 1; }
    }
    if (attached) sheet.guideHeading = GUIDE_HEADING;
  } catch (e) {
    console.warn('I9-BUILD-GUIDE: not added to the order sheet:', e && e.message);
  }
}

/**
 * @param {{ orderData: object, componentData?: Map|null, buildReport?: object|null, calculatedAt?: string, lengthCalculator?: Function, mode?: 'recalculated'|'as-sent', systemReport?: { wheels: Array, lengths: object } }} o
 *   mode: 'recalculated' (default: the sheet the endpoint rebuilds on demand) or 'as-sent' (the copy the webhook saves; the label then reads "as sent on <date>").
 *   systemReport: the wheels and lengths the webhook already computed for the email (buildSystemReport's `wheels` and `lengths`), so the saved sheet IS what the email used.
 *   buildReport = the result of runCalculationEngine() (api/index.js) for a Standard order; without it a Standard order's lengths are "not calculated".
 * @returns {object} the sheet (see the top of this file); throws OrderSheetError('NOT_A_BUILDER_ORDER') when the order has no wheel build
 */
export function buildOrderSheet(o) {
  const orderData = (o && o.orderData) || {};
  const componentData = (o && o.componentData) || null;
  const calculatedAt = (o && o.calculatedAt) || new Date().toISOString();
  const asSent = !!(o && o.mode === 'as-sent');
  // the spoke numbering in force: version 1 unless the environment flag SPOKE_NUMBERING_JERRY=on (default OFF). `o.env` / `o.numbering` are for tests and the compare script only.
  const numbering = (o && o.numbering) || numberingFor(o && o.env ? o.env : process.env);
  const lengthCalculator = (o && o.lengthCalculator) || calculateSystemSpokeLengths;
  const buildLine = findWheelBuildLineItem(orderData);
  const sys = findSystemBuildRecipe(orderData);
  const std = sys ? null : findStandardStudioRecipe(orderData);
  const classicRecipe = !sys && !std && buildLine ? parseBuildRecipe(buildLine) : null;
  const recipe = sys ? sys.recipe : (std ? std.recipe : classicRecipe);
  if (!recipe || typeof recipe !== 'object') throw new OrderSheetError('NOT_A_BUILDER_ORDER', 'The order has no wheel build (no _is_custom_wheel_build line with a _build).');

  const orderNumber = orderData.order_number != null ? orderData.order_number : (orderData.name ? String(orderData.name).replace(/^#/, '') : null);
  const sheet = {
    sheetVersion: ORDER_SHEET_VERSION,
    kind: sys ? 'system' : 'standard', studio: !!(sys || std),
    orderNumber: orderNumber != null ? String(orderNumber) : null, orderName: orderNumber != null ? `#${orderNumber}` : null,
    orderCreatedAt: typeof orderData.created_at === 'string' ? orderData.created_at : null, orderCancelled: !!orderData.cancelled_at,
    buildId: str(recipe.buildId, 80),
    calculation: asSent ? { mode: 'as-sent', at: calculatedAt, text: `as sent on ${calculatedAt.slice(0, 10)}` } : { mode: 'recalculated', at: calculatedAt, text: `recalculated on ${calculatedAt.slice(0, 10)}, may differ from what was sent` },
    numbering: { version: numbering.version, status: numbering.status, label: numbering.label, rule: numbering.rule },
    numberingVersion: numbering.version, calculatedAt,
    wheels: [], warnings: [], orderChecks: [], customerSupplied: null,
    // the I9 order list as the System email prints it (structured sections A to E + the email's own text, scope 'system'); for a Standard build with an I9 hub or I9-family rim the
    // "I9 PARTS TO ORDER" list (hubs and rims only, scope 'parts', sheet only); null with a plain status for any other Standard build (not an error)
    orderList: null, orderListStatus: 'not-applicable', orderListNote: 'Standard builds have no I9 order list.'
  };
  const check = extraBuildNotice(orderData, buildLine);
  if (check) sheet.orderChecks.push(check);

  if (sys) {
    const pre = o && o.systemReport && Array.isArray(o.systemReport.wheels) && o.systemReport.lengths ? o.systemReport : null;
    const wheels = pre ? pre.wheels : systemWheels(recipe, componentData, orderData);
    const lengthsByPos = {};
    for (const w of wheels) lengthsByPos[w.position] = pre ? pre.lengths[w.position] : lengthsFor(w, lengthCalculator);
    sheet.wheels = wheels.map((w) => wheelEntry(w, lengthsOfSheet(lengthsByPos[w.position]), {}, numbering));
    attachGuide(sheet, wheels, lengthsByPos, recipe, (o && o.guideBuilder) || buildGuide);
    const checkItems = wheels.filter((w) => { const l = lengthsByPos[w.position]; return l && !l.pending && l.checkBeforeBuilding; }).map((w) => ({ position: w.position, kind: lengthsByPos[w.position].checkKind }));
    // an order with a wheel whose estimated length "may be up to 4 mm long on the non-drive side" (the 32 offset-flagged variants): the same line as the top of the I9 order list and the internal email,
    // as `checkBeforeBuilding` and first in `orderChecks` (the sheet's list of order-level flags). The key exists ONLY then, so every other sheet is byte for byte what it was. Internal only (Jerry, 2026-11-15).
    if (checkItems.length) { const lines = checkBeforeBuildingLines(checkItems); sheet.checkBeforeBuilding = { line: lines[0], ...(lines.length > 1 ? { lines } : {}), wheels: checkItems.map((i) => i.position) }; sheet.orderChecks.unshift(...lines); }
    const supplied = suppliedSummary(wheels);
    if (supplied) sheet.customerSupplied = { text: supplied, reminder: PARTS_MUST_ARRIVE };
    try {
      // the list the email carries (the webhook passes its report), else the same function on the same data, with the customer's spare spokes split per side as the email does (none: unchanged)
      const i9 = pre && pre.i9OrderList && pre.i9OrderList.sections ? pre.i9OrderList : buildI9OrderList({ wheels, lengthsByPos, orderNumber: orderNumber != null ? orderNumber : 'n/a', recipe, spares: planSpares({ orderData, wheels, lengthsByPos, env: (o && o.env) || process.env }).i9Items });
      sheet.orderList = {
        version: 1, orderNumber: orderNumber != null ? String(orderNumber) : null, snapshotDate: i9.snapshotDate || null,
        text: i9.text,                                  // exactly what the email prints ("Copy as text")
        cartLink: i9.linkUrl || null,                   // the plain cart link
        cartLinkAdds: i9.linkAdds || null,              // "THE LINK ADDS" summary
        orderByEmailText: i9.thomasText || null,        // the ready-to-send text for Thomas Ward
        sections: JSON.parse(JSON.stringify(i9.sections)),
        scope: 'system'                                 // added Dec 2026; a saved row without it is a System list
      };
      sheet.orderListStatus = 'present'; sheet.orderListNote = null;
    } catch (e) { sheet.orderListStatus = 'error'; sheet.orderListNote = `The I9 order list could not be built (${str(e && e.message, 200)}).`; }
  } else if (std) {
    const wheels = standardWheels(recipe, componentData, orderData);
    const report = o && o.buildReport ? o.buildReport : null;
    sheet.wheels = wheels.map((w) => {
      const l = standardLengthsOf(report, w.position);
      const lengths = l.left && l.right
        ? { status: 'calculated', rotorMm: l.left, driveMm: l.right, text: `Spoke lengths: Left ${l.left} mm, Right ${l.right} mm`, sourceText: 'Source: spoke calculator (rim, hub and spoke data from the store)', chart: null, caveat: null, sideLabels: null, internalText: null }
        : lengthsOfSheet({ pending: true, text: report ? (report[w.position] && report[w.position].error ? `Spoke lengths: NOT CALCULATED. ${report[w.position].error}` : 'Spoke lengths: not calculated') : 'Spoke lengths: not calculated (no calculation was run for this sheet)' });
      return wheelEntry(w, lengths, { spokeProduct: str(w.spokeProduct, 160), vendor: str(w.vendor, 60), sideWords: w.sideLabels ? { drive: str(w.sideLabels.drive, 40), rotor: str(w.sideLabels.rotor, 40) } : null, paint: { berd: !!w.berdType, paintColors: (w.paintColors || []).map((c) => str(c, 60)), blank: str(w.blank, 60) } }, numbering);
    });
    if (report && Array.isArray(report.errors)) sheet.warnings.push(...report.errors.map((t) => str(t, 600)));
  } else {
    // a Standard build without the Studio key: lengths and parts only (no per-spoke colors exist)
    const report = (o && o.buildReport) || null;
    for (const pos of ['front', 'rear']) {
      const r = report && report[pos];
      if (!r) continue;
      const l = standardLengthsOf(report, pos);
      const lengths = l.left && l.right
        ? { status: 'calculated', rotorMm: l.left, driveMm: l.right, text: `Spoke lengths: Left ${l.left} mm, Right ${l.right} mm`, sourceText: 'Source: spoke calculator (rim, hub and spoke data from the store)', chart: null, caveat: null, sideLabels: null, internalText: null }
        : lengthsOfSheet({ pending: true, text: `Spoke lengths: NOT CALCULATED. ${r.error || ''}`.trim() });
      const inp = r.inputs || {};
      // Spoke counts, from what the calculation itself used: the build's spoke count (specs.<pos>SpokeCount, the number api/index.js runCalculationEngine reads). The Standard calculation and its
      // spoke stock step have no lacing ratio: they take half of the spokes for each side (spokeCountPerSide = count / 2), so equal sides are what was calculated; the store records no
      // ratio for Standard hubs. An odd or missing count is left null.
      const total = parseInt(String((recipe.specs && recipe.specs[pos + 'SpokeCount']) || '').replace('h', ''), 10);
      const known = Number.isFinite(total) && total > 0, even = known && total % 2 === 0;
      sheet.wheels.push({
        position: pos, label: cap(pos), hubModel: null, hubTitle: str(inp.hub, 160), hubVariantTitle: str(inp.hubVariant, 160) || null, hubColor: null, freehub: null, rimTitle: str(inp.rim, 200),
        spokeCountLabel: known ? `${total}h` : null, total: known ? total : null, ratio: even ? '1:1' : null, highSide: null, lowSide: null,
        countsNote: known ? 'Standard build: the calculation and the spoke stock step take half of the spokes for each side; the store records no lacing ratio for Standard hubs.' : null,
        sides: { drive: { count: even ? total / 2 : null, lengthMm: lengths.driveMm, counts: [] }, rotor: { count: even ? total / 2 : null, lengthMm: lengths.rotorMm, counts: [] } },
        lengths, counts: [], isMultiColor: false, spokes: [], lists: { drive: [], rotor: [] }, images: [], redraw: null, supplied: null,
        spokeProduct: str(inp.spokes, 160), warnings: r.alert ? [str(r.alert, 400)] : []
      });
    }
    if (!sheet.wheels.length) sheet.warnings.push('No wheel was calculated for this order, so there are no lengths on the sheet.');
    if (report && Array.isArray(report.errors)) sheet.warnings.push(...report.errors.map((t) => str(t, 600)));
  }
  if (!sys) {
    // I9 PARTS TO ORDER: a Standard order (with or without the Studio key) that has an I9 hub or an I9-family rim on any wheel. Built from the build's components only, so it does not
    // depend on the length calculation. The sheet only: the Standard email and order note do not change.
    const parts = i9PartsWheels(recipe);
    if (parts.length) {
      try {
        const i9 = buildI9OrderList({ scope: 'parts', wheels: parts, orderNumber: orderNumber != null ? orderNumber : 'n/a' });
        sheet.orderList = {
          version: 1, orderNumber: orderNumber != null ? String(orderNumber) : null, snapshotDate: null,
          text: i9.text, cartLink: null, cartLinkAdds: null, orderByEmailText: null,
          sections: JSON.parse(JSON.stringify(i9.sections)),
          scope: 'parts',
          // only when there is one ("Order has I9 SYSTEM spokes - check by hand"); also an order-level flag, so the sheet shows it outside the list too
          ...(i9.warnings && i9.warnings.length ? { warnings: i9.warnings.slice() } : {})
        };
        if (i9.warnings && i9.warnings.length) sheet.orderChecks.push(...i9.warnings);
        sheet.orderListStatus = 'present'; sheet.orderListNote = null;
      } catch (e) { sheet.orderListStatus = 'error'; sheet.orderListNote = `The I9 parts list could not be built (${str(e && e.message, 200)}).`; }
    }
  }
  sheet.warnings.push(...sheet.wheels.flatMap((w) => w.warnings));
  return sheet;
}
