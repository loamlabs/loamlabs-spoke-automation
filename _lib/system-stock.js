// _lib/system-stock.js
// SYSTEM-SPOKE-STOCK (Jerry, Dec 6): stock for the I9 System spokes is counted PER MODEL AND LENGTH, per color, inside the live product
// "Industry Nine SYSTEM Spokes" (15442698666291) as Color x Length variants. The Length label carries the model:
//   Standard "282mm" | DH Gauge "278mm DH" | Straight Gauge "270mm SG", "296.5mm SG"
// The 12 old "Color / -" variants are never touched (their Length is "-", which is never a label built here).
//
// Switch (env SYSTEM_SPOKE_STOCK): "off" | "log" (default, also for any other value) | "on".
//   log : the report lines and a "would take" table are produced; NO inventory is written, no tag, no record.
//   on  : the spokes are taken off the variants. Guard against a second deduction: in-process claim + the order tag system-spokes-deducted
//         (added BEFORE the first deduction: a failure after it is reported, never repeated). What was taken is kept in the order metafield
//         loamlabs.system_spoke_stock so a cancellation can put exactly that back (tag system-spokes-restocked guards that once).
// An order is never held, delayed or failed by anything here: every problem is a line in the report. All Shopify calls go through the injected gql(query, variables).
import { makeAlert } from './stock-alerts.js';

export const SYSTEM_SPOKE_PRODUCT_ID = '15442698666291';
export const DEDUCTED_TAG = 'system-spokes-deducted';
export const RESTOCKED_TAG = 'system-spokes-restocked';
export const RECORD_NAMESPACE = 'loamlabs';
export const RECORD_KEY = 'system_spoke_stock';
export const LOG = 'SYSTEM-STOCK';

/** "off" | "log" | "on". Anything unset or unknown is "log": the safe mode that writes nothing. */
export function systemStockMode(env = process.env) {
  const v = String((env && env.SYSTEM_SPOKE_STOCK) || '').trim().toLowerCase();
  return v === 'off' || v === 'on' ? v : 'log';
}

const SUFFIX = { 'Standard': '', 'DH Gauge': ' DH', 'Straight Gauge': ' SG' };
/** The Length option of the store variant: 282 Standard -> "282mm", 278 DH Gauge -> "278mm DH", 296.5 Straight Gauge -> "296.5mm SG". null for an unknown model or length. */
export function lengthLabel(model, target) {
  const n = Number(target);
  if (!Object.prototype.hasOwnProperty.call(SUFFIX, model) || !Number.isFinite(n) || n <= 0) return null;
  return `${n}mm${SUFFIX[model]}`;
}

const SIDE = { rotor: { key: 'left', text: 'rotor' }, drive: { key: 'right', text: 'drive' } };

/**
 * Pure: what each side of each wheel would take. wheels = the System report's wheels ({ position, label, counts: { rotor: [{color,n}], drive: [...] } });
 * lengthsByPos = the report's lengths (with modelPick). Returns
 *   { groups: [{ color, label, model, target, count, sides: ['Front rotor', ...] }], lines: [one line per side that takes nothing] }
 * The same color + label from different sides or wheels is one group (one variant, one deduction).
 */
export function planSystemDeduction(wheels, lengthsByPos, spareGroups = []) {
  const groups = new Map(), lines = [];
  for (const w of Array.isArray(wheels) ? wheels : []) {
    const lengths = lengthsByPos && lengthsByPos[w.position];
    const pick = lengths && lengths.modelPick;
    for (const side of ['rotor', 'drive']) {
      const list = (w.counts && w.counts[side]) || [];
      const total = list.reduce((s, c) => s + (Number(c.n) || 0), 0);
      if (!total) continue;
      const who = `${w.label || w.position} ${SIDE[side].text} side`;
      const p = pick && pick[SIDE[side].key];
      if (!p) { lines.push(`${who}: nothing to deduct, the spoke length was not computed`); continue; }
      if (p.noStock || !p.model) { lines.push(`${who}: nothing to deduct, no stocked length (${p.target} mm)`); continue; }
      const label = lengthLabel(p.model, p.target);
      if (!label) { lines.push(`${who}: nothing to deduct, ${p.model} ${p.target} mm has no stock label`); continue; }
      for (const c of list) {
        if (!(c.n > 0)) continue;
        const k = `${c.color}|${label}`;
        const g = groups.get(k) || { color: c.color, label, model: p.model, target: p.target, count: 0, build: 0, spares: 0, sides: [] };
        g.count += c.n; g.build += c.n; g.sides.push(`${w.label || w.position} ${SIDE[side].text}`); groups.set(k, g);
      }
    }
  }
  // SYSTEM-SPARES: spare spokes join the SAME color + label groups (one variant, one deduction); a group only spares ask for is new
  for (const sg of Array.isArray(spareGroups) ? spareGroups : []) {
    if (!sg || !(sg.count > 0)) continue;
    const k = `${sg.color}|${sg.label}`;
    const g = groups.get(k) || { color: sg.color, label: sg.label, model: sg.model, target: sg.target, count: 0, build: 0, spares: 0, sides: [] };
    g.count += sg.count; g.spares += sg.count; g.sides.push(...(sg.sides || [])); groups.set(k, g);
  }
  return { groups: [...groups.values()], lines };
}

const VARIANT_FIELDS = `id title inventoryQuantity selectedOptions { name value } inventoryItem { id } product { id title } threshold: metafield(namespace: "custom", key: "inventory_alert_threshold") { value } monitoring: metafield(namespace: "custom", key: "inventory_monitoring_enabled") { value }`;
const num = (id) => String(id == null ? '' : id).split('/').pop();
const gidOf = (kind, id) => (String(id).startsWith('gid://') ? String(id) : `gid://shopify/${kind}/${id}`);
const q1 = (s) => String(s).replace(/"/g, '');

/** The store variant for one color + Length label of the System product, or null. Looks Color first (as built), then Length first, and checks the option NAMES exactly. */
export async function findSystemVariant(gql, color, label, productId = SYSTEM_SPOKE_PRODUCT_ID) {
  for (const [a, b] of [[color, label], [label, color]]) {
    const search = `product_id:${num(productId)} AND option1:"${q1(a)}" AND option2:"${q1(b)}"`;
    const d = await gql(`query systemStockVariants($q: String) { productVariants(first: 5, query: $q) { nodes { ${VARIANT_FIELDS} } } }`, { q: search });
    const nodes = (d && d.productVariants && d.productVariants.nodes) || [];
    const hit = nodes.find((v) => num(v.product && v.product.id) === num(productId) && (() => {
      const o = Object.fromEntries((v.selectedOptions || []).map((x) => [x.name, x.value]));
      return o.Color === color && o.Length === label;
    })());
    if (hit) return hit;
  }
  return null;
}

async function adjust(gql, locationGid, inventoryItemId, delta, orderGid) {
  const d = await gql(`mutation inventoryAdjustQuantities($input: InventoryAdjustQuantitiesInput!) { inventoryAdjustQuantities(input: $input) { inventoryAdjustmentGroup { id } userErrors { field message } } }`,
    { input: { name: 'available', reason: 'correction', changes: [{ delta, inventoryItemId, locationId: locationGid }], referenceDocumentUri: orderGid } });
  const errs = (d && d.inventoryAdjustQuantities && d.inventoryAdjustQuantities.userErrors) || [];
  if (errs.length) throw new Error(errs.map((e) => e.message).join('; '));
}
async function orderState(gql, orderGid) {
  const d = await gql(`query systemStockOrder($id: ID!) { order(id: $id) { id tags note metafield(namespace: "${RECORD_NAMESPACE}", key: "${RECORD_KEY}") { value } } }`, { id: orderGid });
  return (d && d.order) || null;
}
async function addTag(gql, orderGid, tag) {
  const d = await gql(`mutation systemStockTag($id: ID!, $tags: [String!]!) { tagsAdd(id: $id, tags: $tags) { userErrors { field message } } }`, { id: orderGid, tags: [tag] });
  const errs = (d && d.tagsAdd && d.tagsAdd.userErrors) || [];
  if (errs.length) throw new Error(errs.map((e) => e.message).join('; '));
}
async function writeRecord(gql, orderGid, items, spareLines = null) {
  // v1 (no spares): { v: 1, items }. v2 (the order took spares too): items also carry build and spares counts, plus the spares lines (ids) for a later order-edit step. The restock reads count, inventoryItemId, color, label only.
  const body = spareLines ? { v: 2, items, spareLines } : { v: 1, items };
  const d = await gql(`mutation systemStockRecord($m: [MetafieldsSetInput!]!) { metafieldsSet(metafields: $m) { metafields { id } userErrors { field message } } }`,
    { m: [{ ownerId: orderGid, namespace: RECORD_NAMESPACE, key: RECORD_KEY, type: 'json', value: JSON.stringify(body) }] });
  const errs = (d && d.metafieldsSet && d.metafieldsSet.userErrors) || [];
  if (errs.length) throw new Error(errs.map((e) => e.message).join('; '));
}
async function appendNote(gql, orderGid, liveNote, lines) {
  const note = (liveNote ? liveNote + '\n\n' : '') + lines.join('\n');
  await gql(`mutation orderUpdate($input: OrderInput!) { orderUpdate(input: $input) { order { id } userErrors { field message } } }`, { input: { id: orderGid, note } });
}

const claims = new Map();
/** In-process claim (a duplicate delivery on the same warm instance). The durable guard in "on" mode is the order tag. */
export function claimSystemStock(key, now = Date.now()) {
  for (const [k, t] of claims) if (now - t > 30 * 60 * 1000) claims.delete(k);
  if (!key) return true; if (claims.has(key)) return false; claims.set(key, now); return true;
}
export function resetSystemStockClaims() { claims.clear(); }

/**
 * The System spoke deduction for one order. Never throws. Returns
 *   { mode, lines, table, alerts, taken, skipped }
 *   lines  : report lines (problems, "No stock variant for ...", duplicates)
 *   table  : one row per color + label { color, label, model, count, before, after, status } status: 'would take' | 'took' | 'FAILED' | 'no variant'
 *   alerts : entries for the "Order these spokes" section (notDeducted true in log mode)
 */
export async function runSystemStock({ order, wheels, lengthsByPos, gql, mode = systemStockMode(), locationId, log = console.log, record = null, spares = null }) {
  const out = { mode, lines: [], table: [], alerts: [], taken: [], skipped: null };
  try {
    if (mode === 'off') { out.skipped = 'off'; return out; }
    const gid = order && (order.admin_graphql_api_id || (order.id != null ? gidOf('Order', order.id) : null));
    const n = order && order.order_number != null ? order.order_number : '?';
    // SYSTEM-SPARES: spares = { mode: 'off'|'log'|'on', plan } from _lib/system-spares.js. They join the build's groups (ONE adjustment per variant) when the spares switch is "on", or when this whole step
    // is a log run (stock mode log: it shows what ON would do). With stock "on" and spares "log" the build is taken and the spares are only listed as "would take" rows.
    const sp = spares && spares.mode !== 'off' && spares.plan && Array.isArray(spares.plan.groups) && spares.plan.groups.length ? spares : null;
    const mergeSpares = !!sp && (sp.mode === 'on' || mode !== 'on');
    const logOnlyGroups = sp && !mergeSpares ? sp.plan.groups : [];
    const plan = planSystemDeduction(wheels, lengthsByPos, mergeSpares ? sp.plan.groups : []);
    out.lines.push(...plan.lines);
    if (!plan.groups.length && !logOnlyGroups.length) { log(`${LOG}: order #${n}: nothing to take (${plan.lines.length} side(s) without a stocked length)`); return out; }
    const loc = locationId ? gidOf('Location', locationId) : null;
    if (mode === 'on' && plan.groups.length) {
      if (!gid) { out.lines.push('System spoke stock: the order id is missing, nothing was taken'); return out; }
      if (!loc) { out.lines.push('System spoke stock: no location id, nothing was taken'); return out; }
      if (!claimSystemStock('create:' + gid)) { out.skipped = 'duplicate (claim)'; log(`${LOG}: order #${n} already being handled (duplicate delivery); nothing taken`); return out; }
      const st = await orderState(gql, gid);
      if (st && (st.tags || []).includes(DEDUCTED_TAG)) { out.skipped = 'duplicate (tag)'; log(`${LOG}: order #${n} already has the ${DEDUCTED_TAG} tag (duplicate delivery); nothing taken`); return out; }
      await addTag(gql, gid, DEDUCTED_TAG); // BEFORE the first deduction: a failure after this is reported, never repeated
    }
    const took = [];
    for (const g of plan.groups) {
      const row = { color: g.color, label: g.label, model: g.model, count: g.count, before: null, after: null, status: 'no variant', ...(g.spares > 0 ? { build: g.build, spares: g.spares } : {}) };
      out.table.push(row);
      let v = null;
      try { v = await findSystemVariant(gql, g.color, g.label); }
      catch (e) { out.lines.push(`System spoke stock: could not read ${g.color} ${g.label} (${e.message}); nothing taken for it`); row.status = 'FAILED'; continue; }
      if (!v) { out.lines.push(`No stock variant for ${g.color} ${g.label}`); log(`${LOG}: order #${n}: no stock variant for ${g.color} ${g.label}`); continue; }
      row.before = Number(v.inventoryQuantity); row.after = row.before - g.count;
      if (mode !== 'on') {
        row.status = 'would take';
        log(`${LOG} LOG: order #${n}: would take ${g.count} from ${g.color} / ${g.label} (before ${row.before}, after ${row.after})`);
        if (record) await record({ kind: 'system-order', result: 'would take', order: '#' + n, color: g.color, label: g.label, count: g.count, before: row.before, after: row.after, ...(g.spares > 0 ? { spares: g.spares } : {}) });
      } else {
        try {
          await adjust(gql, loc, v.inventoryItem.id, -g.count, gid);
          row.status = 'took'; took.push({ variantId: v.id, inventoryItemId: v.inventoryItem.id, count: g.count, color: g.color, label: g.label, ...(g.spares > 0 ? { build: g.build, spares: g.spares } : {}) });
          log(`${LOG}: order #${n}: took ${g.count} from ${g.color} / ${g.label} (before ${row.before}, after ${row.after})`);
          if (record) await record({ kind: 'system-order', result: 'took', order: '#' + n, color: g.color, label: g.label, count: g.count, before: row.before, after: row.after, ...(g.spares > 0 ? { spares: g.spares } : {}) });
        } catch (e) {
          row.status = 'FAILED'; row.after = row.before;
          out.lines.push(`System spoke stock FAILED: ${g.count} x ${g.color} ${g.label} were NOT taken (${e.message}). Take them off by hand.`);
          log(`${LOG}: order #${n}: FAILED to take ${g.count} from ${g.color} / ${g.label}: ${e.message}`);
          continue;
        }
      }
      const a = makeAlert({ product: (v.product && v.product.title) || 'Industry Nine SYSTEM Spokes', color: g.color, label: g.label, before: row.before, after: row.after, thresholdValue: v.threshold && v.threshold.value, monitoringValue: v.monitoring && v.monitoring.value, notDeducted: mode !== 'on' });
      if (a) out.alerts.push(a);
    }
    // SYSTEM-SPARES, spares switch "log" while stock is "on": the spares are read and listed, never taken, no alert, no record
    for (const g of logOnlyGroups) {
      const row = { color: g.color, label: g.label, model: g.model, count: g.count, before: null, after: null, status: 'no variant', build: 0, spares: g.count, logOnly: true };
      out.table.push(row);
      try {
        const v = await findSystemVariant(gql, g.color, g.label);
        if (!v) { out.lines.push(`No stock variant for ${g.color} ${g.label} (spares)`); continue; }
        row.before = Number(v.inventoryQuantity); row.after = row.before - g.count; row.status = 'would take (spares, log)';
        log(`${LOG} LOG: order #${n}: would take ${g.count} spares from ${g.color} / ${g.label} (before ${row.before}, after ${row.after})`);
        if (record) await record({ kind: 'system-order', result: 'would take', order: '#' + n, color: g.color, label: g.label, count: g.count, before: row.before, after: row.after, spares: g.count });
      } catch (e) { out.lines.push(`System spoke stock: could not read ${g.color} ${g.label} for spares (${e.message})`); row.status = 'FAILED'; }
    }
    out.taken = took;
    if (mode === 'on' && took.length) {
      const spareLines = took.some((t) => t.spares > 0) && sp && sp.plan ? sp.plan.lineIds : null;
      try { await writeRecord(gql, gid, took, spareLines); }
      catch (e) { out.lines.push(`System spoke stock: what was taken could not be saved on the order (${e.message}); if the order is cancelled, put the spokes back by hand`); log(`${LOG}: order #${n}: record not written: ${e.message}`); }
    }
  } catch (error) {
    out.lines.push(`System spoke stock: stopped unexpectedly (${(error && error.message) || error}); check the stock by hand`);
    try { log(`${LOG}: unexpected error: ${(error && error.stack) || error}`); } catch (e) { /* ignore */ }
  }
  return out;
}

/**
 * orders/cancelled for a System order. Puts back exactly what the order took (the order metafield), once (tag), whatever the mode is except "off";
 * an order that never took anything (no tag, e.g. every order made in log mode) has nothing to put back. Never throws. Returns { restocked: [], lines: [], skipped }.
 */
export async function restockSystemOrder({ order, gql, mode = systemStockMode(), locationId, log = console.log, record = null }) {
  const out = { restocked: [], lines: [], skipped: null };
  try {
    if (mode === 'off') { out.skipped = 'off'; return out; }
    const gid = order && (order.admin_graphql_api_id || (order.id != null ? gidOf('Order', order.id) : null));
    const n = order && order.order_number != null ? order.order_number : '?';
    if (!gid) { out.skipped = 'no order id'; return out; }
    if (!claimSystemStock('cancel:' + gid)) { out.skipped = 'duplicate (claim)'; return out; }
    const st = await orderState(gql, gid);
    const tags = (st && st.tags) || [];
    if (!tags.includes(DEDUCTED_TAG)) { out.skipped = 'never deducted'; log(`${LOG}: cancelled order #${n} took no System spokes (no ${DEDUCTED_TAG} tag); nothing to put back`); return out; }
    if (tags.includes(RESTOCKED_TAG)) { out.skipped = 'already restocked'; log(`${LOG}: cancelled order #${n} was already restocked`); return out; }
    const loc = locationId ? gidOf('Location', locationId) : null;
    if (!loc) { out.skipped = 'no location'; log(`${LOG}: cancelled order #${n}: no location id; nothing put back`); return out; }
    await addTag(gql, gid, RESTOCKED_TAG);
    let items = [];
    try { const parsed = JSON.parse((st.metafield && st.metafield.value) || 'null'); items = parsed && Array.isArray(parsed.items) ? parsed.items : []; } catch (e) { items = []; }
    if (!items.length) {
      out.lines.push('SYSTEM SPOKE STOCK RESTOCK FAILED: what this order took could not be read. Put the spokes back by hand.');
    }
    for (const it of items) {
      try {
        await adjust(gql, loc, it.inventoryItemId, it.count, gid);
        out.restocked.push({ color: it.color, label: it.label, count: it.count });
        out.lines.push(`SYSTEM SPOKE STOCK RESTOCK: ${it.count} x ${it.label} (${it.color}) put back`);
        log(`${LOG}: cancelled order #${n}: put back ${it.count} on ${it.color} / ${it.label}`);
        if (record) await record({ kind: 'system-restock', result: 'put back', order: '#' + n, color: it.color, label: it.label, count: it.count });
      } catch (e) {
        out.lines.push(`SYSTEM SPOKE STOCK RESTOCK FAILED: ${it.count} x ${it.label} (${it.color}) (${e.message}). Put them back by hand.`);
      }
    }
    if (out.lines.length) { try { const live = await orderState(gql, gid); await appendNote(gql, gid, live ? live.note : '', out.lines); } catch (e) { log(`${LOG}: cancelled order #${n}: note line not written (${e.message})`); } }
  } catch (error) {
    out.lines.push(`System spoke stock restock stopped unexpectedly (${(error && error.message) || error})`);
    try { log(`${LOG}: unexpected restock error: ${(error && error.stack) || error}`); } catch (e) { /* ignore */ }
  }
  return out;
}

/** The detail section for the builder email: the table of what was (or would be) taken and the report lines. Empty string when there is nothing to say. */
export function systemStockHtml(result) {
  if (!result || result.mode === 'off' || (!result.table.length && !result.lines.length)) return '';
  const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const head = result.mode === 'on' ? 'System spoke stock' : 'System spoke stock (log only: nothing was deducted)';
  const rows = result.table.map((r) => `<li>${esc(r.status)}: ${r.count}${r.spares > 0 && !r.logOnly ? ` (${r.build} build + ${r.spares} spares)` : ''} from ${esc(r.color)} / ${esc(r.label)}${r.before != null ? ` (before ${r.before}, after ${r.after})` : ''}</li>`).join('');
  const lines = result.lines.map((l) => `<li>${esc(l)}</li>`).join('');
  return `<div style="background-color:#EEF2F7;padding:10px;border-radius:3px;margin:10px 0"><strong>${esc(head)}</strong><ul style="margin:6px 0 0 18px">${rows}${lines}</ul></div>`;
}
