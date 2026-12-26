// _lib/own-orders.js
// OWN-ORDERS: the private API behind the ops dashboard tab "Own-component orders" (api/own-orders.js). Lists open orders where the CUSTOMER SENDS a hub or rim, turns a Bench
// spoke_result object into the plain-text length block, and writes that block into ONE order note (only when Jerry presses the button; nothing here runs by itself).
// Customer data: only the first and last name on the shipping or billing address are requested (the token has no read_customers, so the customer field is refused); e-mail addresses and phone numbers are blanked out of any free text that is returned. Nothing is logged but codes.
import { timeoutSignal, shopifyTimeoutMs } from './http-timeout.js';
import { findSystemBuildRecipe } from './system-build.js';

export const BLOCK_START = '--- Own-component spoke lengths ---';
export const BLOCK_END = '--- end spoke lengths ---';
const MAX_TEXT = 3000, MAX_NOTE = 5000, MAX_ORDERS = 100, PAGE = 15, MAX_PAGES = 20; // 15 orders x 60 lines keeps one query under Shopify's cost limit
const POS = ['front', 'rear'], KINDS = ['hub', 'rim'];
const cap = (s) => s[0].toUpperCase() + s.slice(1);

export class OwnOrdersError extends Error {
  constructor(status, code, message) { super(message || code); this.status = status; this.code = code; }
}
const bad = (message) => { throw new OwnOrdersError(400, 'BAD_REQUEST', message); };

/* ---------------------------------------------------------------- Shopify */

export const LIST_QUERY = `query ownOrders($after: String) { orders(first: ${PAGE}, after: $after, sortKey: CREATED_AT, reverse: true, query: "status:open (financial_status:paid OR financial_status:partially_refunded)") { pageInfo { hasNextPage endCursor } nodes { legacyResourceId name createdAt cancelledAt note displayFinancialStatus displayFulfillmentStatus shippingAddress { firstName lastName } billingAddress { firstName lastName } lineItems(first: 60) { nodes { title customAttributes { key value } } } } } }`;
export const ORDER_QUERY = `query ownOrder($id: ID!) { order(id: $id) { id name cancelledAt note } }`;
export const NOTE_MUTATION = `mutation orderUpdate($input: OrderInput!) { orderUpdate(input: $input) { order { id } userErrors { field message } } }`;

async function gql(query, variables, deps) {
  const domain = process.env.SHOPIFY_STORE_DOMAIN, token = process.env.SHOPIFY_ADMIN_API_TOKEN;
  if (!domain || !token) throw new Error('Shopify is not configured');
  const res = await (deps.fetchImpl || fetch)(`https://${domain}/admin/api/2024-07/graphql.json`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token },
    body: JSON.stringify({ query, variables }), signal: timeoutSignal(shopifyTimeoutMs())
  });
  if (!res.ok) throw new Error(`Shopify answered ${res.status}`);
  const json = await res.json();
  const errors = json.errors || [];
  if (errors.length) throw new Error(`Shopify error: ${String((errors[0].extensions && errors[0].extensions.code) || 'GraphQL')}`);
  return json.data;
}

/* ---------------------------------------------------------------- list */

// first + last name from the shipping address, else (pickup or no shipping) from the billing address
const nameOf = (o) => [o.shippingAddress, o.billingAddress].map((a) => [a && a.firstName, a && a.lastName].filter(Boolean).join(' ').trim()).find(Boolean) || '';

export const redact = (s) => String(s == null ? '' : s)
  .replace(/[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+/g, '[email removed]')
  .replace(/(?<![\d.])(?:\+?1[ .-]?)?(?:\(\d{3}\)|\d{3})[ .-]?\d{3}[ .-]?\d{4}(?![\d.])/g, '[phone removed]');

const prop = (li, key) => { const a = (li.customAttributes || []).find((x) => x && x.key === key); return a ? a.value : undefined; };

/** Customer-supplied HUB and RIM parts of an order's builder lines (System builds are left out; spokes and nipples never count). */
export function ownPartsOfLines(lineItems) {
  const found = new Map();
  for (const li of lineItems || []) {
    let recipe = null;
    try { recipe = JSON.parse(prop(li, '_build')); } catch { continue; }
    if (!recipe || typeof recipe !== 'object') continue;
    if (findSystemBuildRecipe({ line_items: [{ ...li, properties: (li.customAttributes || []).map((a) => ({ name: a.key, value: a.value })) }] })) continue;
    for (const pos of POS) for (const kind of KINDS) {
      const c = (recipe.components || {})[pos + cap(kind)];
      const flag = !!(recipe.customerSupplied && recipe.customerSupplied[pos] && recipe.customerSupplied[pos][kind] === true);
      if (!flag && !(c && (c.supplied === true || /your own/i.test(`${c.title || ''} ${c.vendor || ''}`)))) continue;
      const typed = (lineItems || []).find((l) => new RegExp(`^\\s*your own ${kind}\\b`, 'i').test(l.title || '') && String(prop(l, 'Wheel') || '').toLowerCase() === pos);
      const title = (typed && prop(typed, `Customer ${cap(kind)}`)) || (c && c.title) || `Your Own ${cap(kind)}`;
      found.set(`${pos}-${kind}`, { wheel: cap(pos), kind, title: redact(title).slice(0, 120) });
    }
  }
  return [...found.values()];
}

export async function listOwnOrders(deps = {}) {
  const orders = [];
  let after = null;
  for (let page = 0; page < MAX_PAGES && orders.length < MAX_ORDERS; page++) {
    const data = await gql(LIST_QUERY, { after }, deps);
    for (const o of data.orders.nodes) {
      if (!o || o.cancelledAt || o.displayFulfillmentStatus === 'FULFILLED' || !['PAID', 'PARTIALLY_REFUNDED'].includes(o.displayFinancialStatus)) continue;
      const parts = ownPartsOfLines(o.lineItems.nodes);
      if (!parts.length || orders.length >= MAX_ORDERS) continue;
      orders.push({
        id: String(o.legacyResourceId), name: o.name, createdAt: o.createdAt,
        customerName: redact(nameOf(o)),
        parts, note: redact(o.note), hasLengthBlock: !!findBlock(String(o.note || ''))
      });
    }
    if (!data.orders.pageInfo.hasNextPage) break;
    after = data.orders.pageInfo.endCursor;
  }
  return orders;
}

/* ---------------------------------------------------------------- the text block (input: the Bench spoke_result data object) */

const TEXT = { wheel: 10, job: 120, name: 200, position: 10, rim: 200, hub: 200, spoke: 200, hubType: 60, rimRef: 200, hubRef: 200, spokeRef: 200, nippleRef: 200, nipple: 200, erdMode: 10, rimManual: 200, hubManual: 200 };
const NUMBERS = new Set(['spokeCount', 'crossL', 'crossR', 'leftMm', 'rightMm', 'geoLeftMm', 'geoRightMm', 'tensionRatio', 'tensionLeftKgf', 'tensionRightKgf', 'bracingLeftDeg', 'bracingRightDeg', 'weightG', 'erdMm',
  'nippleHeadHeightMm', 'washerMm', 'nsdMm', 'asymMm', 'rimHoleOffsetMm', 'rimWeightG', 'hubWeightG', 'targetTensionKgf', 'pcdLeftMm', 'pcdRightMm', 'flangeLeftMm', 'flangeRightMm', 'holeDiaMm', 'spOffsetLeftMm', 'spOffsetRightMm', 'pairedAngleDeg']);
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

function cleanWheel(raw, where) {
  if (!isObject(raw)) bad(`${where} must be an object.`);
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    if (v === null || v === '') continue;
    if (own(TEXT, k)) {
      if (typeof v !== 'string') bad(`${where}.${k} must be text.`);
      const t = v.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').trim();
      if (/[<>]/.test(t)) bad(`${where}.${k} must not contain < or >.`);
      if (t.length > TEXT[k]) bad(`${where}.${k} is too long.`);
      if (t) out[k] = t;
    } else if (NUMBERS.has(k)) {
      if (typeof v !== 'number' || !Number.isFinite(v)) bad(`${where}.${k} must be a number.`);
      out[k] = v;
    } else if (k === 'pairedHub') {
      if (typeof v !== 'boolean') bad(`${where}.${k} must be true or false.`);
    } else bad(`${where} has a field that is not allowed.`);
  }
  for (const k of ['leftMm', 'rightMm']) if (!(out[k] >= 50 && out[k] <= 400)) bad(`${where}.${k} must be a spoke length in mm.`);
  return out;
}

const num = (n) => String(Math.round(n * 10) / 10);

function wheelText(w, position) {
  const l = [`${position.toUpperCase()} WHEEL`];
  if (w.crossL != null || w.crossR != null) l.push(w.crossL === w.crossR ? `(${w.crossL}-Cross):` : `(L:${w.crossL ?? '?'}-Cross, R:${w.crossR ?? '?'}-Cross):`);
  if (w.rim || w.rimManual) l.push(`  Rim: ${w.rim || w.rimManual}`);
  if (w.hub || w.hubManual) l.push(`  Hub: ${w.hub || w.hubManual}`);
  if (w.spoke) l.push(`  Spokes: ${w.spoke}`);
  if (w.spokeCount != null) l.push(`  Spoke count: ${num(w.spokeCount)}`);
  if (w.tensionLeftKgf != null && w.tensionRightKgf != null) l.push(`  Tension: L ${num(w.tensionLeftKgf)} kgf, R ${num(w.tensionRightKgf)} kgf`);
  else if (w.targetTensionKgf != null) l.push(`  Target Tension: ${num(w.targetTensionKgf)} kgf`);
  l.push('  --- Calculated Lengths ---');
  l.push(`  Left:  ${num(w.leftMm)} mm${w.geoLeftMm != null ? ` (Geo: ${num(w.geoLeftMm)} mm)` : ''}`);
  l.push(`  Right: ${num(w.rightMm)} mm${w.geoRightMm != null ? ` (Geo: ${num(w.geoRightMm)} mm)` : ''}`);
  return l.join('\n');
}

/** Bench spoke_result data -> the block, markers included. Throws a 400 OwnOrdersError for anything outside the contract. */
export function lengthBlock(build) {
  if (!isObject(build)) bad('build must be an object.');
  let wheels;
  if (build.wheel === 'Both') {
    for (const k of Object.keys(build)) if (!['wheel', 'job', 'name', 'front', 'rear'].includes(k)) bad('A wheelset keeps its wheel fields inside front and rear.');
    wheels = POS.map((p) => [cap(p), cleanWheel(build[p], `build.${p}`)]);
  } else {
    const position = build.wheel || build.position;
    if (position !== 'Front' && position !== 'Rear') bad('build.wheel must be Front, Rear or Both.');
    wheels = [[position, cleanWheel(build, 'build')]];
  }
  const text = [BLOCK_START, wheels.map(([p, w]) => wheelText(w, p)).join('\n\n'), BLOCK_END].join('\n');
  if (text.length >= MAX_TEXT) bad('The text is too long.');
  return text;
}

/* ---------------------------------------------------------------- note */

function findBlock(note) {
  const end = note.indexOf(BLOCK_END);
  const start = end < 0 ? -1 : note.lastIndexOf(BLOCK_START, end);
  return start < 0 ? null : [start, end + BLOCK_END.length];
}

/** The new note: the old block replaced, or the block appended. Every other character of the old note is kept. */
export function mergeNote(note, block) {
  const old = String(note || ''), at = findBlock(old);
  if (at) return { note: old.slice(0, at[0]) + block + old.slice(at[1]), replaced: true };
  return { note: old ? `${old}\n\n${block}` : block, replaced: false };
}

export function orderGid(v) {
  const m = /^(?:gid:\/\/shopify\/Order\/)?(\d{1,20})$/.exec(typeof v === 'string' ? v.trim() : '');
  if (!m) bad('orderId is not an order id.');
  return `gid://shopify/Order/${m[1]}`;
}

export async function writeNote(orderId, build, deps = {}) {
  const id = orderGid(orderId), text = lengthBlock(build);
  const data = await gql(ORDER_QUERY, { id }, deps);
  if (!data.order) throw new OwnOrdersError(404, 'ORDER_NOT_FOUND', 'No such order.');
  if (data.order.cancelledAt) throw new OwnOrdersError(409, 'ORDER_CANCELLED', 'The order is cancelled; nothing was written.');
  const merged = mergeNote(data.order.note, text);
  if (merged.note.length > MAX_NOTE) throw new OwnOrdersError(409, 'NOTE_TOO_LONG', 'The order note would be longer than Shopify allows; nothing was written.');
  const out = await gql(NOTE_MUTATION, { input: { id, note: merged.note } }, deps);
  if (!out.orderUpdate || (out.orderUpdate.userErrors || []).length) throw new Error('Shopify refused the note');
  return { replaced: merged.replaced, text };
}
