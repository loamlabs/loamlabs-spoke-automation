// _lib/system-spares.js
// SYSTEM-SPARES (Dec 6): spare spokes a customer adds to a System build order (product "Industry Nine SYSTEM Spare Spokes", price per spoke, quantity = number of spokes).
// The customer picks only color and a count per WHEEL (Front or Rear); this module decides the length and model per SIDE from the lengths the build already got, so a spare is
// always the same spoke as the build's own spokes on that side. Pure (no network, no logging): every Shopify call stays in _lib/system-stock.js.
//
// The line contract (Agent B / Agent C, Dec 6): a spares cart line is
//   product id = the spares product (config value SYSTEM_SPARES_PRODUCT_ID), line properties:
//   _spare_spokes = "1"          marker
//   _spare_for_build = <id>      the main build's id (plain, without "-ACC"); NOT _BuildID
//   Wheel = "Front" | "Rear"
//   _spare_color = <color>       must equal the variant's Color (variant_title of this one-option product)
//   quantity = number of spokes
//   _spare_side = "rotor" | "drive"   OPTIONAL (case does not matter): the side the customer chose. One cart line per color, wheel and side.
// The title is never read. The line is spares when the product id matches AND the marker is "1". Anything that only half matches is NOT taken: it is printed as a red line.
//
// A line WITH a side goes to that side's own length and model. A side without a length blocks only that line. Any other value takes nothing and prints a red line.
// Rules for a line WITHOUT a side (Jerry), unchanged: a wheel's count is split across its two sides (2 spares = 1 of each side's length; an odd extra spoke goes to the side with more spokes, otherwise the rear drive
// side / the front rotor side). A wheel with a side that has a spare share and no stocked length takes NOTHING for that wheel's split spares and prints one red line; a length is never guessed.
// Only the first build of an order is computed (extraBuildNotice already says so); spares of another build are a red line. Spares-only orders get an internal email, nothing is written.
//
// Switch SYSTEM_SPARES: "off" (spares ignored) | "log" (default, also for unknown values: shown, never deducted) | "on" (deducted, but only when SYSTEM_SPOKE_STOCK is "on" too).
import { propValue, clip, MAX_NAME_CHARS, MAX_TITLE_CHARS } from './system-build.js';
import { lengthLabel } from './system-stock.js';

export const SPARES_PRODUCT_ID_PLACEHOLDER = 'SET-SYSTEM-SPARES-PRODUCT-ID'; // the default of the config value: while it is in place no line can be classified as spares
export const SPARES_NOTE_HEADING = 'SPARE SPOKES (loose, not in the wheel):';
export const SPARES_CARD_MAX = 24; // the card's soft maximum per color per wheel; a line above it is still taken and printed as "check this quantity"

export function spareSpokesMode(env = process.env) {
  const v = String((env && env.SYSTEM_SPARES) || '').trim().toLowerCase();
  return v === 'off' || v === 'on' ? v : 'log';
}
/** The spares product id (digits) from env SYSTEM_SPARES_PRODUCT_ID (digits or a gid), else the placeholder. */
export function sparesProductId(env = process.env) {
  const raw = String((env && env.SYSTEM_SPARES_PRODUCT_ID) || '').trim().split('/').pop();
  return /^\d+$/.test(raw) ? raw : SPARES_PRODUCT_ID_PLACEHOLDER;
}
export const sparesProductConfigured = (env = process.env) => sparesProductId(env) !== SPARES_PRODUCT_ID_PLACEHOLDER;

/**
 * The words for a side that a person reads (Jerry, Dec 7). ONE list: the card (theme, same strings), the order note and the email. The values on the line stay "rotor" and "drive".
 */
export const SPARE_SIDE_WORDS = Object.freeze({
  front: Object.freeze({ rotor: 'Rotor side (left)', drive: 'Other side (right)' }),
  rear: Object.freeze({ rotor: 'Non-drive side (rotor, left)', drive: 'Drive side (cassette, right)' })
});
export const SPARE_SIDE_FOOTNOTE = 'Left and right as you sit on the bike.';
const SIDE_ORDER = { rotor: 1, drive: 2 }; // a row without a side (split) sorts first
const sideWords = (wheel, side) => (SPARE_SIDE_WORDS[wheel] && SPARE_SIDE_WORDS[wheel][side]) || '';
/** "Rear, Drive side (cassette, right)" for a chosen side, else "Rear". */
const wheelAndSide = (wheel, side) => (side ? `${cap(wheel)}, ${sideWords(wheel, side)}` : cap(wheel));

const lc = (s) => String(s == null ? '' : s).trim().toLowerCase();
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const plainBuildId = (v) => String(v == null ? '' : v).trim().replace(/-ACC$/i, '');
const SIDE_KEY = { rotor: 'left', drive: 'right' };
const SIDE_TEXT = { rotor: 'rotor side', drive: 'drive side' };

/** Does this line look like a spares line (marker "1", or the configured spares product)? */
export function looksLikeSpares(li, env = process.env) {
  if (!li || typeof li !== 'object') return false;
  if (String(propValue(li, '_spare_spokes') == null ? '' : propValue(li, '_spare_spokes')).trim() === '1') return true;
  return sparesProductConfigured(env) && String(li.product_id == null ? '' : li.product_id).split('/').pop() === sparesProductId(env);
}

const buildLinesOf = (orderData) => (Array.isArray(orderData && orderData.line_items) ? orderData.line_items : []).filter((li) => Array.isArray(li && li.properties)
  && li.properties.some((p) => p && p.name === '_is_custom_wheel_build' && p.value === 'true') && li.properties.some((p) => p && p.name === '_build'));

/**
 * Reads the spares lines of an order. Never throws.
 * @returns {{ lines: Array<{lineId, title, wheel, color, qty, forBuild, side?}>, other: Array, problems: string[], looking: number }}  side ("rotor"|"drive") only when the line carries _spare_side
 *   lines = readable spares lines for THIS order's first build; other = readable lines of another build; problems = red text for every line that could not be read (nothing is taken for those)
 */
export function readSpareLines(orderData, env = process.env) {
  const out = { lines: [], other: [], problems: [], looking: 0 };
  try {
    const items = Array.isArray(orderData && orderData.line_items) ? orderData.line_items : [];
    const builds = buildLinesOf(orderData);
    const mainBuildId = builds.length ? plainBuildId(propValue(builds[0], '_BuildID')) : '';
    const productId = sparesProductId(env), configured = sparesProductConfigured(env);
    for (const li of items) {
      if (!looksLikeSpares(li, env)) continue;
      out.looking += 1;
      const title = clip(li.title || li.name || 'spares line', MAX_TITLE_CHARS);
      const marker = String(propValue(li, '_spare_spokes') == null ? '' : propValue(li, '_spare_spokes')).trim() === '1';
      const pid = String(li.product_id == null ? '' : li.product_id).split('/').pop();
      if (!configured) { out.problems.push(`A spare spokes line ("${title}", quantity ${li.quantity}) is on this order but the spares product id is not set (env SYSTEM_SPARES_PRODUCT_ID). Nothing was taken for spares; handle them by hand.`); continue; }
      if (pid !== productId) { out.problems.push(`A line ("${title}", quantity ${li.quantity}) carries the spare spokes marker but is not the spares product. It was not treated as spares; check it by hand.`); continue; }
      if (!marker) { out.problems.push(`A line of the spares product ("${title}", quantity ${li.quantity}) has no spare spokes marker. Nothing was taken for it; read it by hand.`); continue; }
      const qty = Math.floor(Number(li.quantity));
      if (!Number.isFinite(qty) || qty <= 0) continue; // nothing to do for a line of zero or less
      const wheel = lc(propValue(li, 'Wheel'));
      if (wheel !== 'front' && wheel !== 'rear') { out.problems.push(`Spares line "${title}" (quantity ${qty}) has no Front or Rear on it. Nothing was taken for it; read it by hand.`); continue; }
      const color = clip(String(propValue(li, '_spare_color') == null ? '' : propValue(li, '_spare_color')).trim(), MAX_NAME_CHARS);
      if (!color) { out.problems.push(`Spares line "${title}" (${cap(wheel)}, quantity ${qty}) has no color property. Nothing was taken for it; read it by hand.`); continue; }
      const variantColor = String(li.variant_title == null ? '' : li.variant_title).trim();
      if (variantColor && lc(variantColor) !== lc(color)) { out.problems.push(`Spares line "${title}" (${cap(wheel)}, quantity ${qty}): the color property says ${color} but the variant says ${variantColor}. Nothing was taken for it; read it by hand.`); continue; }
      const rawSide = propValue(li, '_spare_side');
      const side = rawSide === undefined || rawSide === null ? null : lc(rawSide);
      if (side !== null && side !== 'rotor' && side !== 'drive') { out.problems.push(`Spares line "${title}" (${cap(wheel)}, ${qty} ${color}): the side property says "${clip(String(rawSide).trim(), MAX_NAME_CHARS)}", which is neither rotor nor drive. Nothing was taken for it; read it by hand.`); continue; }
      let forBuild = plainBuildId(propValue(li, '_spare_for_build'));
      if (!forBuild) {
        if (builds.length === 1) forBuild = mainBuildId; // one build in the order: it can only be that one
        else { out.problems.push(`Spares line "${title}" (${cap(wheel)}, ${qty} ${color}) names no build and the order has ${builds.length} builds. Nothing was taken for it; read it by hand.`); continue; }
      }
      const rec = { lineId: li.id != null ? String(li.id) : null, title, wheel, color, qty, forBuild, ...(side ? { side } : {}) };
      if (mainBuildId && forBuild !== mainBuildId) out.other.push(rec); else out.lines.push(rec);
    }
  } catch (error) {
    out.problems.push(`The spares lines could not be read (${(error && error.message) || error}); handle any spare spokes by hand.`);
  }
  return out;
}

/** The split of a wheel's spare count across its two sides: { rotor, drive }. wheel = a report wheel (counts per side, position). */
export function splitSpares(wheel, count) {
  const sum = (side) => ((wheel && wheel.counts && wheel.counts[side]) || []).reduce((s, c) => s + (Number(c.n) || 0), 0);
  const nR = sum('rotor'), nD = sum('drive');
  if (!(count > 0)) return { rotor: 0, drive: 0 };
  if (nR > 0 && nD === 0) return { rotor: count, drive: 0 };
  if (nD > 0 && nR === 0) return { rotor: 0, drive: count };
  const base = Math.floor(count / 2), extra = count % 2;
  const out = { rotor: base, drive: base };
  if (extra) { const side = nR > nD ? 'rotor' : nD > nR ? 'drive' : (wheel && wheel.position === 'front' ? 'rotor' : 'drive'); out[side] += 1; }
  return out;
}

/**
 * The whole spares plan for an order. Pure; never throws.
 * @returns {{ mode, present: boolean, rows: Array, groups: Array, problems: string[], i9Items: Array, lineIds: Array, other: Array }}
 *   rows: one per wheel + color (+ chosen side) { position, label, color, count, parts: [{ side, n, target, model, stockLabel, orderByEmail }], blocked: string|null, check: boolean, chosenSide? }
 *   groups: stock groups for the parts that can be taken { color, label, model, target, count, sides } (none for a blocked row)
 *   i9Items: [{ position, side, color, n }] for the I9 order list (every split part, blocked or not: the need exists either way)
 */
export function planSpares({ orderData, wheels, lengthsByPos, env = process.env, mode = spareSpokesMode(env) }) {
  const plan = { mode, present: false, rows: [], groups: [], problems: [], i9Items: [], lineIds: [], other: [] };
  if (mode === 'off') return plan;
  try {
    const read = readSpareLines(orderData, env);
    plan.problems.push(...read.problems);
    plan.other = read.other;
    plan.present = read.looking > 0;
    for (const o of read.other) plan.problems.push(`Spare spokes for another build (${o.forBuild}): ${o.qty} ${o.color}, ${wheelAndSide(o.wheel, o.side)}. Only the first build of an order is calculated, so these were not computed or taken; do them by hand.`);
    const byWheelColor = new Map();
    for (const l of read.lines) {
      const k = `${l.wheel}|${l.color}|${l.side || ''}`;
      const e = byWheelColor.get(k) || { wheel: l.wheel, color: l.color, side: l.side || null, count: 0, lineIds: [] };
      e.count += l.qty; if (l.lineId) e.lineIds.push(l.lineId); byWheelColor.set(k, e);
      if (l.qty > SPARES_CARD_MAX) plan.problems.push(`Spares line "${l.title}" (${wheelAndSide(l.wheel, l.side)}): ${l.qty} ${l.color} is above the card's maximum of ${SPARES_CARD_MAX}. Check the order (it is taken as ordered).`);
    }
    const wheelList = Array.isArray(wheels) ? wheels : [];
    const wheelFor = (pos) => wheelList.find((w) => w.position === pos) || null;
    const groups = new Map();
    const blockedByWheel = new Map(); // position -> { reasons: string[], items: string[] }
    const rows = [];
    for (const e of byWheelColor.values()) {
      const label = cap(e.wheel);
      const w = wheelFor(e.wheel);
      if (!w) { plan.problems.push(`Spare spokes for the ${label.toLowerCase()} wheel${e.side ? `, ${sideWords(e.wheel, e.side)}` : ''} (${e.count} ${e.color}): this build has no ${label.toLowerCase()} wheel. Nothing was taken; read the order.`); continue; }
      const split = e.side ? { rotor: 0, drive: 0, [e.side]: e.count } : splitSpares(w, e.count); // a chosen side is never split
      const l = lengthsByPos && lengthsByPos[e.wheel];
      const pickAll = l && l.modelPick;
      const parts = [], reasons = [];
      for (const side of ['rotor', 'drive']) {
        const n = split[side]; if (!n) continue;
        plan.i9Items.push({ position: e.wheel, side, color: e.color, n });
        const p = pickAll && pickAll[SIDE_KEY[side]];
        const part = { side, n, target: p ? p.target : null, model: p && p.model ? p.model : null, stockLabel: null, orderByEmail: !!(p && p.orderByEmail) };
        if (!p) reasons.push(`the ${SIDE_TEXT[side]} has no calculated length`);
        else if (p.noStock || !p.model) reasons.push(`no stocked length for the ${SIDE_TEXT[side]} (${p.target} mm)`);
        else { part.stockLabel = lengthLabel(p.model, p.target); if (!part.stockLabel) reasons.push(`${p.model} ${p.target} mm for the ${SIDE_TEXT[side]} has no stock label`); }
        parts.push(part);
      }
      const row = { position: e.wheel, label, color: e.color, count: e.count, parts, blocked: null, check: !!(l && (l.checkBeforeBuilding || (Array.isArray(l.lines) && l.lines.some((x) => /^CHECK/.test(String(x)))))) };
      if (e.side) row.chosenSide = e.side;
      if (reasons.length && e.side) {
        // a chosen side with no length blocks only its own line
        row.blocked = reasons.join('; ');
        plan.problems.push(`Spare spokes for the ${e.wheel} wheel, ${sideWords(e.wheel, e.side)} (${e.count} ${e.color}): ${row.blocked}. Nothing was taken for this line; decide the length by hand.`);
      } else if (reasons.length) { const b = blockedByWheel.get(e.wheel) || { reasons: [], items: [] }; b.reasons.push(...reasons.filter((r) => !b.reasons.includes(r))); b.items.push(`${e.count} ${e.color}`); blockedByWheel.set(e.wheel, b); }
      rows.push(row); plan.lineIds.push(...e.lineIds.map((id) => ({ lineId: id, wheel: e.wheel, color: e.color, ...(e.side ? { side: e.side } : {}) })));
    }
    // split lines (no side): a wheel with any side that cannot be taken takes nothing for ANY of its split spares: one red line per wheel
    for (const row of rows) {
      if (row.chosenSide) { if (row.blocked) continue; }
      else {
        const b = blockedByWheel.get(row.position);
        if (b) { row.blocked = `${b.reasons.join('; ')}`; continue; }
      }
      for (const part of row.parts) {
        const k = `${row.color}|${part.stockLabel}`;
        const g = groups.get(k) || { color: row.color, label: part.stockLabel, model: part.model, target: part.target, count: 0, sides: [] };
        g.count += part.n; g.sides.push(`${row.label} ${SIDE_TEXT[part.side]} spares`); groups.set(k, g);
      }
    }
    for (const [pos, b] of blockedByWheel) {
      const others = rows.some((r) => r.position === pos && r.chosenSide && !r.blocked); // a line with a chosen side on this wheel was still taken
      plan.problems.push(`Spare spokes for the ${pos} wheel (${b.items.join(', ')}): ${b.reasons.join('; ')}. Nothing was taken for ${others ? "this wheel's spares that name no side" : "this wheel's spares"}; decide the lengths by hand.`);
    }
    rows.sort((a, b) => (a.position === b.position ? (SIDE_ORDER[a.chosenSide] || 0) - (SIDE_ORDER[b.chosenSide] || 0) || a.color.localeCompare(b.color) : a.position === 'front' ? -1 : 1));
    plan.rows = rows; plan.groups = [...groups.values()];
  } catch (error) {
    plan.problems.push(`The spare spokes plan failed (${(error && error.message) || error}); handle any spare spokes by hand.`);
  }
  return plan;
}

const partText = (p) => `${p.n} x ${p.target != null ? `${p.target} mm` : 'no length'}${p.model ? ` ${p.model}` : ''} (${SIDE_TEXT[p.side]})`;

/** The customer-visible part of the order note: lengths and colors only. '' when there is nothing to say (no spares rows). */
export function sparesNoteText(plan) {
  if (!plan || plan.mode === 'off' || !plan.rows.length) return '';
  const lines = plan.rows.map((r) => {
    if (r.chosenSide) return `  ${wheelAndSide(r.position, r.chosenSide)}: ${r.count} x ${r.color}${r.blocked ? '' : `: ${r.count} x ${r.parts[0].target} mm`}`;
    const byMm = new Map();
    if (!r.blocked) for (const p of r.parts) byMm.set(p.target, (byMm.get(p.target) || 0) + p.n);
    const lens = r.blocked ? '' : `: ${[...byMm.entries()].map(([mm, n]) => `${n} x ${mm} mm`).join(', ')}`;
    return `  ${r.label}: ${r.count} x ${r.color}${lens}`;
  });
  const foot = plan.rows.some((r) => r.chosenSide) ? `  ${SPARE_SIDE_FOOTNOTE}\n` : '';
  return `${SPARES_NOTE_HEADING}\n${lines.join('\n')}\n${foot}`;
}

/** The internal email section: spares are marked as NOT for the wheel; red lines for every problem. '' when there is nothing at all to show. */
export function sparesHtml(plan) {
  if (!plan || plan.mode === 'off' || (!plan.rows.length && !plan.problems.length)) return '';
  const rows = plan.rows.map((r) => {
    const body = r.blocked ? `<span style="color:#D8000C">no length decided: ${esc(r.blocked)}</span>` : r.parts.map((p) => esc((r.chosenSide ? `${p.n} x ${p.target} mm ${p.model}, side chosen by the customer` : partText(p)) + (p.orderByEmail ? ', ordered by email' : ''))).join('; ');

    return `<li><strong>${esc(wheelAndSide(r.position, r.chosenSide))}: ${r.count} x ${esc(r.color)}</strong> &mdash; ${body}${r.check && !r.blocked ? ' &mdash; <em>see the CHECK line of this wheel above: same length as the build</em>' : ''}</li>`;
  }).join('');
  const reds = plan.problems.map((t) => `<p class="failed">${esc(t)}</p>`).join('');
  const head = plan.mode === 'on' ? 'Spare spokes' : 'Spare spokes (log only: nothing taken for spares)';
  const list = rows ? `<ul style="margin:6px 0 0 18px">${rows}</ul>` : '';
  return `<div class="wheel-section" style="background-color:#F3EEFB;padding:10px;border-radius:3px;margin:10px 0"><strong>${esc(head)}: loose spokes for the customer, NOT for the wheel build.</strong>${list}${reds}<p class="caption">Spares are cut to the build's own length and model per side. Taking only the spares off an order later (edit or partial refund) is not seen by the system: put them back by hand.</p></div>`;
}

/** Spares-only order (spares lines, no build in the order): the short internal email. Nothing is written to the order. */
export function buildSparesOnlyEmail({ orderData, read }) {
  const o = orderData || {};
  const n = o.order_number != null ? o.order_number : (o.name || 'n/a');
  const adminUrl = o.id && process.env.SHOPIFY_STORE_DOMAIN ? `https://${process.env.SHOPIFY_STORE_DOMAIN}/admin/orders/${o.id}` : null;
  const items = [...(read.lines || []), ...(read.other || [])].map((l) => `<li>${esc(wheelAndSide(l.wheel, l.side))}: ${l.qty} x ${esc(l.color)} (for build ${esc(l.forBuild || 'unknown')})</li>`).join('');
  const reds = (read.problems || []).map((t) => `<li class="failed">${esc(t)}</li>`).join('');
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><div class="container" style="font-family:Arial,sans-serif;max-width:640px">
    <h2>Spare spokes with no build in order #${esc(n)}</h2>
    <p>This order has spare spokes but no wheel build, so no lengths could be decided. Nothing was taken from stock and nothing was written to the order. Find the lengths in the order note of the build named below, then take the spokes off the stock by hand.${adminUrl ? ` <a href="${esc(adminUrl)}">View order in Shopify</a>` : ''}</p>
    <ul>${items || '<li>(no readable spares line)</li>'}${reds}</ul></div></body></html>`;
  return { subject: `Spare spokes with no build: order #${n}`.replace(/[\r\n]+/g, ' '), html, images: [] };
}
