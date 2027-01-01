// _lib/own-orders.js
// OWN-ORDERS: the private API behind the ops dashboard tab "Own-component orders" (api/own-orders.js). Lists open orders where the CUSTOMER SENDS a hub or rim, turns a Bench
// spoke_result object into the plain-text length block, previews the new order note, and writes ONE order note (only when Jerry presses the button; nothing here runs by itself).
// NOTE-PREVIEW: preview -> note (with the text Jerry approved) -> restore. The note before every write is kept (_lib/note-backups.js).
// Customer data: only the first and last name on the shipping or billing address are requested (the token has no read_customers, so the customer field is refused); e-mail addresses and phone numbers are blanked out of any free text that is returned. Nothing is logged but codes.
import { createHash } from 'node:crypto';
import { timeoutSignal, shopifyTimeoutMs } from './http-timeout.js';
import { noteBackups } from './note-backups.js';
import { SLIP_START, SLIP_END } from './slip-block.js';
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

export const LIST_QUERY = `query ownOrders($after: String) { orders(first: ${PAGE}, after: $after, sortKey: CREATED_AT, reverse: true, query: "status:open (financial_status:paid OR financial_status:partially_refunded OR financial_status:authorized)") { pageInfo { hasNextPage endCursor } nodes { legacyResourceId name createdAt cancelledAt note displayFinancialStatus displayFulfillmentStatus shippingAddress { firstName lastName } billingAddress { firstName lastName } lineItems(first: 60) { nodes { title customAttributes { key value } } } } } }`;
// Only for the summary: how many open orders the search above left out (not paid or authorized). Asked separately so a failure never breaks the list.
export const OPEN_COUNT_QUERY = `query ownOrdersOpenCount { ordersCount(query: "status:open") { count } }`;
// PENDING, VOIDED, REFUNDED and EXPIRED orders are never listed. AUTHORIZED = payment held on the card, not captured yet.
const LISTED_FINANCIAL = ['PAID', 'PARTIALLY_REFUNDED', 'AUTHORIZED'];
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

// why an order with no customer-supplied hub or rim was left out: its build data could not be read, it is an I9 System build, or it simply has no such part
function noPartReason(lineItems) {
  let system = false;
  for (const li of lineItems || []) {
    const raw = prop(li, '_build');
    if (raw === undefined || raw === null || raw === '') continue;
    try { JSON.parse(raw); } catch { return 'buildUnreadable'; }
    if (findSystemBuildRecipe({ line_items: [{ ...li, properties: (li.customAttributes || []).map((a) => ({ name: a.key, value: a.value })) }] })) system = true;
  }
  return system ? 'systemBuild' : 'noCustomerPart';
}

/** The list plus a summary that explains it (counts only: never a name, an address or an order number). */
export async function listOwnOrdersWithSummary(deps = {}) {
  const orders = [];
  const skipped = { notPaidOrAuthorized: 0, cancelled: 0, fulfilled: 0, systemBuild: 0, noCustomerPart: 0, buildUnreadable: 0, overListLimit: 0 };
  let fetched = 0, more = false, after = null;
  for (let page = 0; page < MAX_PAGES && orders.length < MAX_ORDERS; page++) {
    const data = await gql(LIST_QUERY, { after }, deps);
    for (const o of data.orders.nodes) {
      if (!o) continue;
      fetched++;
      if (o.cancelledAt) { skipped.cancelled++; continue; }
      if (o.displayFulfillmentStatus === 'FULFILLED') { skipped.fulfilled++; continue; }
      if (!LISTED_FINANCIAL.includes(o.displayFinancialStatus)) { skipped.notPaidOrAuthorized++; continue; }
      const parts = ownPartsOfLines(o.lineItems.nodes);
      if (!parts.length) { skipped[noPartReason(o.lineItems.nodes)]++; continue; }
      if (orders.length >= MAX_ORDERS) { skipped.overListLimit++; continue; }
      orders.push({
        id: String(o.legacyResourceId), name: o.name, createdAt: o.createdAt,
        customerName: redact(nameOf(o)),
        parts, note: redact(o.note), hasLengthBlock: !!findBlock(String(o.note || '')),
        financialStatus: String(o.displayFinancialStatus).toLowerCase()
      });
    }
    more = data.orders.pageInfo.hasNextPage;
    if (!more) break;
    after = data.orders.pageInfo.endCursor;
  }
  // open orders the search left out. Unknown (null) when the count fails or the list stopped early.
  let leftOut = null;
  if (!more) {
    try {
      const n = (await gql(OPEN_COUNT_QUERY, {}, deps)).ordersCount.count;
      if (Number.isInteger(n)) leftOut = Math.max(0, n - fetched);
    } catch (e) { console.error(`own-orders: open order count failed: ${e && e.message}`); }
  }
  const summary = {
    ordersLookedAt: fetched + (leftOut || 0), listed: orders.length,
    skipped: { ...skipped, notPaidOrAuthorized: leftOut === null ? null : skipped.notPaidOrAuthorized + leftOut },
    complete: !more
  };
  return { orders, summary };
}

export async function listOwnOrders(deps = {}) {
  return (await listOwnOrdersWithSummary(deps)).orders;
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

/* ---------------------------------------------------------------- note preview, approved write, undo */

const lf = (note) => String(note || '').replace(/\r\n?/g, '\n');
// what "the note changed meanwhile" compares: line endings and trailing space do not count
export const noteVersion = (note) => createHash('sha256').update(lf(note).trimEnd()).digest('hex').slice(0, 16);

const PRIVATE = [['email', /[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+/g], ['phone', /(?<![\d.])(?:\+?1[ .-]?)?(?:\(\d{3}\)|\d{3})[ .-]?\d{3}[ .-]?\d{4}(?![\d.])/g]];
/** e-mail addresses and phone numbers become numbered tags, so the note can be shown and edited without sending them out */
export function hidePrivate(note) {
  const values = new Map();
  let text = String(note || '');
  for (const [kind, re] of PRIVATE) {
    let n = 0;
    text = text.replace(re, (v) => { const tag = `[${kind} hidden #${++n}]`; values.set(tag, v); return tag; });
  }
  return { text, values };
}
/** the tags of the CURRENT note put back into an edited text (a tag Jerry deleted stays deleted) */
export const showPrivate = (text, values) => String(text).replace(/\[(?:email|phone) hidden #\d+\]/g, (tag) => (values.has(tag) ? values.get(tag) : tag));

const wheelsOfBuild = (build) => (build.wheel === 'Both' ? ['Front', 'Rear'] : [build.wheel || build.position]);

function allBlocks(note) {
  const out = [];
  let from = 0;
  for (;;) {
    const start = note.indexOf(BLOCK_START, from);
    const end = start < 0 ? -1 : note.indexOf(BLOCK_END, start);
    if (end < 0) return out;
    const real = note.lastIndexOf(BLOCK_START, end); // a marker typed by hand without an end is not a block
    out.push([real, end + BLOCK_END.length]);
    from = end + BLOCK_END.length;
  }
}
const sectionsOf = (blockText) => blockText.slice(BLOCK_START.length, -BLOCK_END.length).trim().split(/\n\n(?=(?:FRONT|REAR) WHEEL\n)/).filter(Boolean);
const wheelOfSection = (t) => (/^(FRONT|REAR) WHEEL\n/.exec(t) || [])[1];

/* ---------------------------------------------------------------- FINAL SPOKE SUMMARY */

const HEADING = 'FINAL SPOKE SUMMARY:';
const RULE = '-'.repeat(50);
const TITLE = 'AUTOMATED SPOKE CALCULATION & INVENTORY'; // first line of a normal order note (formatNote, api/index.js)

// FINAL-SUMMARY: one line per wheel in the lengths block, in formatNote's words: "REAR:  L: 16x270mm (3-Cross)  |  R: 16x272mm (3-Cross)". The lengths are copied from the
// block as written (never rounded again); the quantity is spokes per side (spoke count / 2), left out when the count is unknown or odd.
function summaryLine(section) {
  const wheel = wheelOfSection(section);
  const side = (label) => (new RegExp(`^[ \\t]*${label}:[ \\t]*(\\d+(?:\\.\\d+)?) ?mm`, 'm').exec(section) || [])[1];
  const left = side('Left'), right = side('Right');
  if (!wheel || !left || !right) return null;
  const count = Number((/^[ \t]*Spoke count:[ \t]*(\d+)[ \t]*$/m.exec(section) || [])[1]);
  const each = count > 0 && count % 2 === 0 ? `${count / 2}x` : '';
  const same = /^\((\d+)-Cross\):/m.exec(section), two = /^\(L:(\d+|\?)-Cross, R:(\d+|\?)-Cross\):/m.exec(section);
  const cross = (v) => (v && v !== '?' ? ` (${v}-Cross)` : '');
  return { wheel, line: `${wheel}:  L: ${each}${left}mm${cross(same ? same[1] : two && two[1])}  |  R: ${each}${right}mm${cross(same ? same[1] : two && two[2])}` };
}

/** The note with the summary lines of the block's wheels added or replaced. Other summary lines and the rest of the note are kept. */
export function withSummary(note) {
  const found = allBlocks(note).flatMap(([a, b]) => sectionsOf(note.slice(a, b))).map(summaryLine).filter(Boolean);
  if (!found.length) return note;
  const lines = note.split('\n');
  let at = lines.findIndex((l) => l.trim() === HEADING);
  if (at < 0) { // an older note: the section goes where formatNote puts it, under the title (or at the top when there is no report)
    const title = lines.findIndex((l) => l.trim() === TITLE);
    if (title < 0) return `${[RULE, HEADING, ...found.map((f) => f.line), RULE].join('\n')}\n\n${note}`;
    const ruled = /^-{5,}$/.test((lines[title + 1] || '').trim());
    const after = title + (ruled ? 2 : 1);
    lines.splice(after, 0, ...(ruled ? [] : [RULE]), HEADING, RULE);
    at = lines.indexOf(HEADING, after);
  }
  let end = at + 1;
  while (end < lines.length && lines[end].trim() && !/^-{5,}/.test(lines[end])) end++;
  const body = lines.slice(at + 1, end);
  for (const { wheel, line } of found) { // found is FRONT before REAR
    const old = body.findIndex((l) => l.startsWith(`${wheel}:`));
    if (old >= 0) body[old] = line;
    else if (wheel === 'FRONT') body.unshift(line);
    else body.splice(body.findIndex((l) => l.startsWith('FRONT:')) + 1, 0, line);
  }
  lines.splice(at + 1, end - at - 1, ...body);
  // SUMMARY-ONE-RULE: once the stale CALC FAILED lines are gone, the summary's closing rule is followed by a blank line and a second rule. Keep one.
  const close = at + 1 + body.length;
  let next = close + 1;
  while (next < lines.length && !lines[next].trim()) next++;
  if (/^-{5,}/.test(lines[close] || '') && /^-{5,}\s*$/.test(lines[next] || '')) lines.splice(close + 1, next - close);
  return lines.join('\n');
}

/**
 * The proposed note: the stale "CALC FAILED ... customer is supplying their own" lines of the FILLED wheels removed, and one lengths block
 * (added at the end, or replacing the one that is there; a wheel that is only in the old block is kept), and the FINAL SPOKE SUMMARY lines of the block's
 * wheels. Nothing else changes.
 */
export function proposeNote(note, build) {
  const block = lengthBlock(build), filled = wheelsOfBuild(build);
  let text = lf(note);
  const removed = [];
  for (const wheel of filled) {
    const stale = new RegExp(`(^|\\n)${wheel.toUpperCase()} WHEEL:\\nCALC FAILED - Skipping calculation: Customer is supplying their own ${wheel.toLowerCase()} (?:hub|rim)\\.[ \\t]*(?=\\n|$)\\n?`, 'g');
    text = text.replace(stale, (found, lead) => { removed.push({ wheel, text: found.trim() }); return lead; });
  }
  if (removed.length) text = text.replace(/\n{3,}(?=-{10,}|SPOKE COLORS:|WARNINGS:)/g, '\n\n');

  const old = allBlocks(text);
  const sections = new Map();
  for (const [a, b] of old) for (const t of sectionsOf(text.slice(a, b))) if (wheelOfSection(t)) sections.set(wheelOfSection(t), t);
  for (const t of sectionsOf(block)) sections.set(wheelOfSection(t), t);
  const added = [BLOCK_START, ['FRONT', 'REAR'].map((w) => sections.get(w)).filter(Boolean).join('\n\n'), BLOCK_END].join('\n');
  for (let i = old.length - 1; i > 0; i--) text = text.slice(0, old[i][0]).replace(/\n+$/, '') + text.slice(old[i][1]); // never two blocks
  if (old.length) text = text.slice(0, old[0][0]) + added + text.slice(old[0][1]);
  else text = text ? `${text.replace(/\n+$/, '')}\n\n${added}` : added;
  return { proposed: withSummary(text), added, removed, replacedBlock: old.length > 0 };
}

const slipOf = (note) => { const t = lf(note), a = t.indexOf(SLIP_START), b = t.indexOf(SLIP_END); return a >= 0 && b > a ? t.slice(a, b + SLIP_END.length) : ''; };

async function readOrder(id, deps) {
  const data = await gql(ORDER_QUERY, { id }, deps);
  if (!data.order) throw new OwnOrdersError(404, 'ORDER_NOT_FOUND', 'No such order.');
  return data.order;
}
async function putNote(id, note, deps) {
  const out = await gql(NOTE_MUTATION, { input: { id, note } }, deps);
  if (!out.orderUpdate || (out.orderUpdate.userErrors || []).length) throw new Error('Shopify refused the note');
}
const refuseCancelled = (order) => { if (order.cancelledAt) throw new OwnOrdersError(409, 'ORDER_CANCELLED', 'The order is cancelled; nothing was written.'); };
const refuseTooLong = (note) => { if (note.length > MAX_NOTE) throw new OwnOrdersError(409, 'NOTE_TOO_LONG', 'The order note would be longer than Shopify allows; nothing was written.'); };
function changed(current) {
  const e = new OwnOrdersError(409, 'NOTE_CHANGED', 'The order note changed since it was previewed; nothing was written. Preview it again.');
  e.extra = { current: hidePrivate(current).text, version: noteVersion(current) };
  return e;
}
const noBackup = () => new OwnOrdersError(503, 'BACKUP_NOT_AVAILABLE', 'The note could not be backed up, so nothing was written. Check the Supabase table order_note_backups.');
const digits = (gid) => gid.split('/').pop();

/** What the note is now and what it would become. Writes nothing. `text` is the lengths block alone (the old answer). */
export async function previewNote(orderId, build, deps = {}) {
  const id = orderGid(orderId), text = lengthBlock(build);
  let order;
  try { order = await readOrder(id, deps); }
  catch (e) { return { text, noteError: e instanceof OwnOrdersError ? e.code : 'SHOPIFY_ERROR' }; }
  const current = order.note || '';
  const hidden = hidePrivate(current);
  const p = proposeNote(hidden.text, build);
  const length = showPrivate(p.proposed, hidden.values).length;
  return { text, original: hidden.text, proposed: p.proposed, added: p.added, removed: p.removed, replacedBlock: p.replacedBlock, version: noteVersion(current), length, tooLong: length > MAX_NOTE, cancelled: !!order.cancelledAt };
}

/** Writes the note text Jerry approved or edited. Refused when the note is not the one that was previewed, or when it cannot be backed up first. */
export async function writeApprovedNote(orderId, { note, version }, deps = {}) {
  const id = orderGid(orderId);
  if (typeof note !== 'string') bad('note must be text.');
  if (typeof version !== 'string' || !version) bad('version from the preview is needed.');
  const order = await readOrder(id, deps);
  refuseCancelled(order);
  const current = order.note || '';
  if (noteVersion(current) !== version) throw changed(current);
  const next = showPrivate(note, hidePrivate(current).values);
  refuseTooLong(next);
  const store = noteBackups(deps);
  if (!store) throw noBackup();
  let backup;
  try { backup = await store.save(digits(id), current, next); } catch (e) { console.error(`own-orders: note backup failed: ${e && e.message}`); throw noBackup(); }
  await putNote(id, next, deps);
  try { await store.applied(backup); } catch (e) { console.error(`own-orders: note backup not marked: ${e && e.message}`); }
  const slipChanged = slipOf(current) !== slipOf(next);
  return { written: true, backedUp: true, slipChanged, ...(slipChanged ? { warning: 'The customer slip block (what prints on the packing slip) was changed.' } : {}), version: noteVersion(next) };
}

/** Puts back the note as it was before the last write from this page. One step only. */
export async function restoreNote(orderId, deps = {}) {
  const id = orderGid(orderId);
  const store = noteBackups(deps);
  if (!store) throw new OwnOrdersError(503, 'BACKUP_NOT_AVAILABLE', 'Note backups are not set up; nothing was written.');
  const order = await readOrder(id, deps);
  refuseCancelled(order);
  const current = order.note || '', now = noteVersion(current);
  // a row whose write never reached Shopify is passed over
  const row = (await store.latest(digits(id))).find((r) => r.applied || noteVersion(r.note_written) === now);
  if (!row || row.restored_at) throw new OwnOrdersError(409, 'NOTHING_TO_UNDO', 'There is no saved earlier note to put back for this order.');
  if (noteVersion(row.note_written) !== now) throw changed(current);
  await putNote(id, row.note_before, deps);
  try { await store.restored(row.id); } catch (e) { console.error(`own-orders: note backup not marked: ${e && e.message}`); }
  return { restored: true, note: hidePrivate(row.note_before).text, version: noteVersion(row.note_before), savedAt: row.created_at };
}

/* the old call (build only): unchanged behavior, now with a backup when one can be made */
export async function writeNote(orderId, build, deps = {}) {
  const id = orderGid(orderId), text = lengthBlock(build);
  const data = await gql(ORDER_QUERY, { id }, deps);
  if (!data.order) throw new OwnOrdersError(404, 'ORDER_NOT_FOUND', 'No such order.');
  if (data.order.cancelledAt) throw new OwnOrdersError(409, 'ORDER_CANCELLED', 'The order is cancelled; nothing was written.');
  const merged = mergeNote(data.order.note, text);
  merged.note = withSummary(lf(merged.note));
  if (merged.note.length > MAX_NOTE) throw new OwnOrdersError(409, 'NOTE_TOO_LONG', 'The order note would be longer than Shopify allows; nothing was written.');
  const store = noteBackups(deps);
  let backup = null;
  if (store) { try { backup = await store.save(digits(id), data.order.note || '', merged.note); } catch (e) { console.warn(`own-orders: note backup failed: ${e && e.message}`); } }
  await putNote(id, merged.note, deps);
  if (backup !== null) { try { await store.applied(backup); } catch (e) { console.warn(`own-orders: note backup not marked: ${e && e.message}`); } }
  return { replaced: merged.replaced, text, backedUp: backup !== null };
}
