// _lib/bundle-stock.js
// BUNDLE-STOCK-LINK (Jerry, Dec 4): the BUILDER spoke product (colour x length, stock counted in single spokes) is the truth; the customer BUNDLE
// product of the same spoke shows floor(builder stock / pack size) for every pack size. Only the 6 Sapim steel pairs below; Berd, Alpina, I9 and
// D-Light are never touched. The link writes bundle QUANTITY only, never policy, price or titles (the Vendor Watcher and BTI own the policy).
//
// Every bundle write is an absolute SET with a compare guard (Shopify sets it only if the quantity is still the one read a moment before), and
// is skipped when the number is already right, so running it twice changes nothing. The only deltas are the builder deduction of a bundle order
// (quantity x pack size) and its restock on cancellation, each guarded once per order by an order tag.
//
// Switch: env BUNDLE_STOCK_LINK = "off" (default; nothing is read or written) | "dry-run" (reads, logs what it would do, writes nothing:
// no bundle quantity, no builder deduction, no tag, no note) | "on".
//
// Triggers (api/index.js): inventory_levels/update (a builder item changed -> re-set its bundles; a bundle item is ignored = loop guard),
// orders/create (bundle lines -> deduct the builder), orders/cancelled (restock), and the nightly reconcile (api/bundle-stock-reconcile.js).
// All Shopify calls go through the gql(query, variables) function passed in (api/index.js passes its own Admin API helper; tests pass a fake store).

export const BUNDLE_PAIRS = [
  { name: 'Sapim Race J-Bend', builder: '9737461760307', bundle: '10183073464627' },
  { name: 'Sapim CX-Ray J-Bend', builder: '9737470378291', bundle: '10180231921971' },
  { name: 'Sapim Laser J-Bend', builder: '9737474801971', bundle: '10184159559987' },
  { name: 'Sapim Race Straight Pull', builder: '9847678599475', bundle: '10183147684147' },
  { name: 'Sapim CX-Ray Straight Pull', builder: '9847679090995', bundle: '10182494191923' },
  { name: 'Sapim Laser Straight Pull', builder: '9847679418675', bundle: '10184736604467' },
];
export const DEDUCTED_TAG = 'bundle-stock-deducted';
export const RESTOCKED_TAG = 'bundle-stock-restocked';
export const LOG = 'BUNDLE-STOCK';
// RECORD (Dec 5): every step also takes an optional record(event) (see _lib/bundle-stock-record.js). It is wrapped so it can never throw or change a result.
import { noRecord, safeRecord } from './bundle-stock-record.js';

const num = (id) => String(id == null ? '' : id).split('/').pop();
const gidOf = (kind, id) => (String(id).startsWith('gid://') ? String(id) : `gid://shopify/${kind}/${id}`);

/** "off" | "dry-run" | "on". Anything else (or unset) is "off". */
export function linkMode(env = process.env) {
  const v = String(env.BUNDLE_STOCK_LINK || '').trim().toLowerCase();
  return v === 'on' || v === 'dry-run' ? v : 'off';
}
export const pairForBuilder = (productId) => BUNDLE_PAIRS.find((p) => p.builder === num(productId)) || null;
export const pairForBundle = (productId) => BUNDLE_PAIRS.find((p) => p.bundle === num(productId)) || null;

/** "26 Spokes" -> 26; anything else -> null. */
export function packSize(value) {
  const m = /^\s*(\d+)\s*spokes?\s*$/i.exec(String(value || ''));
  return m && Number(m[1]) > 0 ? Number(m[1]) : null;
}
/** Bundle quantity from the builder stock: max(0, floor(builder / pack size)). Negative builder stock shows 0 bundles. */
export function bundleTarget(builderQty, size) {
  if (!Number.isFinite(Number(builderQty)) || !(size > 0)) return null;
  return Math.max(0, Math.floor(Number(builderQty) / size));
}
/** colour + length of a variant from its selectedOptions ({Color, Length[, Spoke Count]}). */
export function optionsOf(selectedOptions) {
  const o = Object.fromEntries((selectedOptions || []).map((x) => [x.name, x.value]));
  return { colour: o.Color || null, length: o.Length || null, size: packSize(o['Spoke Count']) };
}
const isLength = (l) => /^\d+mm$/.test(String(l || ''));
export const linkKey = (colour, length) => `${colour}|${length}`;

/**
 * The sets that bring the bundle variants of one builder variant in line. bundles: [{ inventoryItemId, available, size, title }]
 * Returns only the ones whose number differs, each with the number read (the compare guard).
 */
export function planBundleSets(builderQty, bundles) {
  const out = [];
  for (const b of bundles) {
    const want = bundleTarget(builderQty, b.size);
    if (want == null || b.available === want) continue;
    out.push({ inventoryItemId: b.inventoryItemId, quantity: want, compareQuantity: b.available, size: b.size, title: b.title });
  }
  return out;
}

/** Bundle lines of an order (product = one of the 6 bundle products), with the builder link from the variant title "Black / 300mm / 26 Spokes". */
export function bundleLinesOf(order) {
  const out = [];
  for (const line of (order && order.line_items) || []) {
    const pair = pairForBundle(line.product_id);
    if (!pair) continue;
    const parts = String(line.variant_title || '').split(' / ').map((s) => s.trim());
    const [colour, length, sizeText] = parts;
    const size = packSize(sizeText);
    const qty = Number(line.quantity) || 0;
    if (!colour || !isLength(length) || !size || !(qty > 0)) { out.push({ line, pair, problem: `cannot read colour / length / pack size from "${line.variant_title}"` }); continue; }
    out.push({ line, pair, colour, length, size, quantity: qty, units: qty * size });
  }
  return out;
}
/** Bundle lines summed per builder variant (two lines of the same length deduct once, added up). */
export function unitsPerBuilder(lines) {
  const m = new Map();
  for (const l of lines) {
    if (l.problem) continue;
    const k = `${l.pair.builder}|${linkKey(l.colour, l.length)}`;
    const e = m.get(k) || { pair: l.pair, colour: l.colour, length: l.length, units: 0, lines: [] };
    e.units += l.units; e.lines.push(l); m.set(k, e);
  }
  return [...m.values()];
}

// ---------- Shopify reads and writes (gql injected) ----------

const VARIANT_FIELDS = `id title inventoryQuantity selectedOptions{ name value } inventoryItem{ id } product{ id metafield(namespace:"custom", key:"deduct_length_stock"){ value } }`;

/** The variants of one product with this colour + length (search, then checked exactly on the option values). first: 3 for a builder product, 10 for a bundle product (1 builder variant or 7 pack sizes per length): Shopify charges the requested page size, so a small page keeps a burst of events under the rate limit. */
export async function variantsFor(gql, productId, colour, length) {
  const first = BUNDLE_PAIRS.some((p) => p.builder === num(productId)) ? 3 : 10; // builder: 1 variant per colour + length; bundle: 7 pack sizes
  const q = `product_id:${num(productId)} AND option1:"${String(colour).replace(/"/g, '')}" AND option2:"${String(length).replace(/"/g, '')}"`;
  const d = await gql(`query bundleStockVariants($q: String, $first: Int!) { productVariants(first: $first, query: $q) { nodes { ${VARIANT_FIELDS} } } }`, { q, first });
  const nodes = (d && d.productVariants && d.productVariants.nodes) || [];
  return nodes.filter((v) => num(v.product.id) === num(productId)).filter((v) => { const o = optionsOf(v.selectedOptions); return o.colour === colour && o.length === length; });
}
const deductOff = (v) => { const m = v && v.product && v.product.metafield; return !!m && String(m.value || '').trim().toLowerCase() === 'no'; };

async function setQuantities(gql, locationId, sets, referenceUri) {
  if (!sets.length) return { ok: true, refused: [] };
  const refused = [];
  for (let i = 0; i < sets.length; i += 100) {
    const chunk = sets.slice(i, i + 100);
    const input = { name: 'available', reason: 'correction', ignoreCompareQuantity: false, quantities: chunk.map((s) => ({ inventoryItemId: s.inventoryItemId, locationId, quantity: s.quantity, compareQuantity: s.compareQuantity })) };
    if (referenceUri) input.referenceDocumentUri = referenceUri;
    const d = await gql(`mutation bundleStockSet($input: InventorySetQuantitiesInput!) { inventorySetQuantities(input: $input) { inventoryAdjustmentGroup { id } userErrors { field message code } } }`, { input });
    const errs = (d && d.inventorySetQuantities && d.inventorySetQuantities.userErrors) || [];
    if (errs.length) refused.push(...errs.map((e) => e.message || JSON.stringify(e)));
  }
  return { ok: refused.length === 0, refused };
}
async function adjustBuilder(gql, locationId, inventoryItemId, delta, orderGid) {
  const d = await gql(`mutation inventoryAdjustQuantities($input: InventoryAdjustQuantitiesInput!) { inventoryAdjustQuantities(input: $input) { inventoryAdjustmentGroup { id } userErrors { field message } } }`,
    { input: { name: 'available', reason: 'correction', changes: [{ delta, inventoryItemId, locationId }], referenceDocumentUri: orderGid } });
  const errs = (d && d.inventoryAdjustQuantities && d.inventoryAdjustQuantities.userErrors) || [];
  if (errs.length) throw new Error(errs.map((e) => e.message).join('; '));
}

/**
 * Re-sets the bundle variants of ONE builder variant (pair + colour + length) from the builder's live stock.
 * Returns { builderQty, sets: [...], written: bool, refused: [...] } or { skipped: reason }.
 */
export async function syncBuilderVariant(gql, { pair, colour, length, mode, locationId, log = console.log, reason = '', record = noRecord }) {
  const rec = safeRecord(record);
  const [builder] = await variantsFor(gql, pair.builder, colour, length);
  if (!builder) return { skipped: `no builder variant ${pair.name} ${colour} / ${length}` };
  if (deductOff(builder)) return { skipped: `${pair.name}: deduct_length_stock is No` };
  const bundles = (await variantsFor(gql, pair.bundle, colour, length))
    .map((v) => ({ inventoryItemId: v.inventoryItem.id, available: v.inventoryQuantity, size: optionsOf(v.selectedOptions).size, title: v.title })).filter((b) => b.size);
  if (!bundles.length) return { skipped: `${pair.name} ${colour} / ${length}: no bundle variant (builder only)` };
  const sets = planBundleSets(builder.inventoryQuantity, bundles);
  const what = sets.map((s) => `${s.title}: ${s.compareQuantity} -> ${s.quantity}`).join('; ');
  if (!sets.length) { log(`${LOG}: ${pair.name} ${colour} / ${length} (builder ${builder.inventoryQuantity}): all ${bundles.length} bundle quantities already right${reason ? ' (' + reason + ')' : ''}`); return { builderQty: builder.inventoryQuantity, sets, written: false, refused: [] }; }
  const setList = sets.map((x) => `${x.size}: ${x.compareQuantity} -> ${x.quantity}`);
  if (mode !== 'on') { await rec({ kind: 'set', result: 'would set', pair: pair.name, colour, length, builder: builder.inventoryQuantity, sets: setList, reason }); log(`${LOG} DRY-RUN: ${pair.name} ${colour} / ${length} (builder ${builder.inventoryQuantity}) would set ${what}`); return { builderQty: builder.inventoryQuantity, sets, written: false, refused: [] }; }
  const r = await setQuantities(gql, locationId, sets);
  await rec({ kind: 'set', result: r.ok ? 'set' : 'refused', pair: pair.name, colour, length, builder: builder.inventoryQuantity, sets: setList, reason, ...(r.ok ? {} : { error: r.refused.join('; ').slice(0, 300) }) });
  log(`${LOG}: ${pair.name} ${colour} / ${length} (builder ${builder.inventoryQuantity}) ${r.ok ? 'set' : 'REFUSED (the quantity changed while it was read; the next event or the nightly reconcile sets it)'} ${what}${r.ok ? '' : ' | ' + r.refused.join('; ')}`);
  return { builderQty: builder.inventoryQuantity, sets, written: r.ok, refused: r.refused };
}

/** inventory_levels/update. Builder item of a pair -> re-set its bundles. Bundle item -> ignored (loop guard: our own sets fire this webhook). */
export async function handleInventoryLevelUpdate(payload, { gql, mode = linkMode(), locationId, log = console.log, record = noRecord }) {
  if (mode === 'off') return { skipped: 'off' };
  const itemId = payload && (payload.inventory_item_id != null ? gidOf('InventoryItem', payload.inventory_item_id) : null);
  if (!itemId) return { skipped: 'no inventory_item_id' };
  if (locationId && payload.location_id != null && num(payload.location_id) !== num(locationId)) return { skipped: `other location ${payload.location_id}` };
  const d = await gql(`query bundleStockItem($id: ID!) { inventoryItem(id: $id) { id variant { id selectedOptions { name value } product { id } } } }`, { id: itemId });
  const v = d && d.inventoryItem && d.inventoryItem.variant;
  if (!v) return { skipped: 'item has no variant' };
  if (pairForBundle(v.product.id)) return { skipped: 'bundle item (loop guard)' };
  const pair = pairForBuilder(v.product.id);
  if (!pair) return { skipped: 'not a linked builder product' };
  const { colour, length } = optionsOf(v.selectedOptions);
  if (!colour || !isLength(length)) return { skipped: 'not a length variant' };
  return syncBuilderVariant(gql, { pair, colour, length, mode, locationId: gidOf('Location', locationId), log, reason: 'stock changed', record });
}

async function orderState(gql, orderGid) {
  const d = await gql(`query bundleStockOrder($id: ID!) { order(id: $id) { id tags note } }`, { id: orderGid });
  return (d && d.order) || null;
}
async function addTag(gql, orderGid, tag) {
  const d = await gql(`mutation bundleStockTag($id: ID!, $tags: [String!]!) { tagsAdd(id: $id, tags: $tags) { userErrors { field message } } }`, { id: orderGid, tags: [tag] });
  const errs = (d && d.tagsAdd && d.tagsAdd.userErrors) || [];
  if (errs.length) throw new Error(errs.map((e) => e.message).join('; '));
}
async function appendNote(gql, orderGid, liveNote, lines) {
  const note = (liveNote ? liveNote + '\n\n' : '') + lines.join('\n');
  await gql(`mutation orderUpdate($input: OrderInput!) { orderUpdate(input: $input) { order { id } userErrors { field message } } }`, { input: { id: orderGid, note } });
}

const claims = new Map();
/** In-process claim (a duplicate delivery on the same warm instance). The durable guard is the order tag. */
export function claimBundleOrder(key, now = Date.now()) {
  for (const [k, t] of claims) if (now - t > 30 * 60 * 1000) claims.delete(k);
  if (!key) return true; if (claims.has(key)) return false; claims.set(key, now); return true;
}
export function resetBundleClaims() { claims.clear(); }

/**
 * orders/create: every bundle line deducts quantity x pack size from its builder variant, then the builder's bundles are re-set.
 * Guard: in-process claim + the order tag bundle-stock-deducted (added BEFORE the deduction: a failure after it is reported, never repeated).
 * noteLines: true for an order without a wheel build (a build's own note is written later from the delivered note and would drop our line).
 */
export async function handleBundleOrderCreate(order, { gql, mode = linkMode(), locationId, log = console.log, noteLines = true, record = noRecord }) {
  const rec = safeRecord(record);
  if (mode === 'off') return { skipped: 'off' };
  const lines = bundleLinesOf(order);
  if (!lines.length) return { skipped: 'no bundle line' };
  const gid = order.admin_graphql_api_id || (order.id != null ? gidOf('Order', order.id) : null);
  const n = order.order_number != null ? order.order_number : '?';
  if (!claimBundleOrder('create:' + gid)) { log(`${LOG}: order #${n} already being handled (duplicate delivery); nothing done`); return { skipped: 'duplicate (claim)' }; }
  const st = await orderState(gql, gid);
  if (st && (st.tags || []).includes(DEDUCTED_TAG)) { log(`${LOG}: order #${n} already has the ${DEDUCTED_TAG} tag (duplicate delivery); nothing done`); return { skipped: 'duplicate (tag)' }; }
  const groups = unitsPerBuilder(lines);
  const out = { deducted: [], notLinked: [], problems: lines.filter((l) => l.problem).map((l) => l.problem), note: [] };
  const loc = gidOf('Location', locationId);
  if (mode === 'on') await addTag(gql, gid, DEDUCTED_TAG);
  for (const g of groups) {
    const [builder] = await variantsFor(gql, g.pair.builder, g.colour, g.length);
    const label = `${g.pair.name} ${g.colour} / ${g.length}`;
    if (!builder) { out.notLinked.push(label); await rec({ kind: 'order', result: 'no builder twin', order: '#' + n, pair: g.pair.name, colour: g.colour, length: g.length, units: g.units }); log(`${LOG}: order #${n}: ${label} has no builder twin (Watcher only); no builder stock taken`); continue; }
    if (deductOff(builder)) { out.notLinked.push(label + ' (deduct off)'); continue; }
    if (mode !== 'on') { await rec({ kind: 'order', result: 'would take', order: '#' + n, pair: g.pair.name, colour: g.colour, length: g.length, units: g.units, before: builder.inventoryQuantity, after: builder.inventoryQuantity - g.units }); log(`${LOG} DRY-RUN: order #${n} would take ${g.units} spokes from builder ${label} (now ${builder.inventoryQuantity}, after ${builder.inventoryQuantity - g.units})`); out.deducted.push({ label, units: g.units, dry: true }); continue; }
    try {
      await adjustBuilder(gql, loc, builder.inventoryItem.id, -g.units, gid);
      out.deducted.push({ label, units: g.units });
      out.note.push(`BUNDLE STOCK: ${g.units} x ${g.length} (${g.colour}) taken from the builder stock of ${g.pair.name} for ${g.lines.map((l) => `${l.quantity} x ${l.size}-pack`).join(' + ')} (Adjusted)`);
      await rec({ kind: 'order', result: 'took', order: '#' + n, pair: g.pair.name, colour: g.colour, length: g.length, units: g.units, before: builder.inventoryQuantity, after: builder.inventoryQuantity - g.units });
      log(`${LOG}: order #${n}: took ${g.units} spokes from builder ${label}`);
      await syncBuilderVariant(gql, { pair: g.pair, colour: g.colour, length: g.length, mode, locationId: loc, log, reason: `order #${n}`, record });
    } catch (e) {
      out.note.push(`BUNDLE STOCK FAILED: ${g.units} x ${g.length} (${g.colour}) of ${g.pair.name} were NOT taken from the builder stock (${e.message}). Take them off by hand.`);
      await rec({ kind: 'failed', what: 'order', order: '#' + n, pair: g.pair.name, colour: g.colour, length: g.length, units: g.units, error: String(e.message).slice(0, 300) });
      log(`${LOG}: order #${n}: FAILED to take ${g.units} spokes from ${label}: ${e.message}`);
    }
  }
  for (const p of out.problems) await rec({ kind: 'order', result: 'unreadable line', order: '#' + n, error: p });
  for (const p of out.problems) out.note.push(`BUNDLE STOCK: ${p}; nothing taken for this line, check by hand.`);
  if (mode === 'on' && noteLines && out.note.length) { try { await appendNote(gql, gid, st ? st.note : (order.note || ''), out.note); } catch (e) { log(`${LOG}: order #${n}: note line not written (${e.message})`); } }
  return out;
}

/**
 * orders/cancelled: puts back what the order took (only if it has bundle-stock-deducted and not yet bundle-stock-restocked), re-sets the bundles,
 * appends a note line. Refunds and order edits are a hand fix (Jerry, Dec 4).
 */
export async function handleBundleOrderCancelled(order, { gql, mode = linkMode(), locationId, log = console.log, record = noRecord }) {
  const rec = safeRecord(record);
  if (mode === 'off') return { skipped: 'off' };
  const lines = bundleLinesOf(order);
  if (!lines.length) return { skipped: 'no bundle line' };
  const gid = order.admin_graphql_api_id || (order.id != null ? gidOf('Order', order.id) : null);
  const n = order.order_number != null ? order.order_number : '?';
  if (!claimBundleOrder('cancel:' + gid)) return { skipped: 'duplicate (claim)' };
  const st = await orderState(gql, gid);
  const tags = (st && st.tags) || [];
  if (!tags.includes(DEDUCTED_TAG)) { log(`${LOG}: cancelled order #${n} took no builder stock (no ${DEDUCTED_TAG} tag); nothing to restock`); return { skipped: 'never deducted' }; }
  if (tags.includes(RESTOCKED_TAG)) { log(`${LOG}: cancelled order #${n} was already restocked`); return { skipped: 'already restocked' }; }
  const out = { restocked: [], note: [] };
  const loc = gidOf('Location', locationId);
  if (mode === 'on') await addTag(gql, gid, RESTOCKED_TAG);
  for (const g of unitsPerBuilder(lines)) {
    const [builder] = await variantsFor(gql, g.pair.builder, g.colour, g.length);
    const label = `${g.pair.name} ${g.colour} / ${g.length}`;
    if (!builder || deductOff(builder)) continue;
    if (mode !== 'on') { await rec({ kind: 'restock', result: 'would put back', order: '#' + n, pair: g.pair.name, colour: g.colour, length: g.length, units: g.units, before: builder.inventoryQuantity, after: builder.inventoryQuantity + g.units }); log(`${LOG} DRY-RUN: cancelled order #${n} would put back ${g.units} spokes on builder ${label}`); out.restocked.push({ label, units: g.units, dry: true }); continue; }
    try {
      await adjustBuilder(gql, loc, builder.inventoryItem.id, g.units, gid);
      out.restocked.push({ label, units: g.units });
      await rec({ kind: 'restock', result: 'put back', order: '#' + n, pair: g.pair.name, colour: g.colour, length: g.length, units: g.units, before: builder.inventoryQuantity, after: builder.inventoryQuantity + g.units });
      out.note.push(`BUNDLE STOCK RESTOCK: ${g.units} x ${g.length} (${g.colour}) put back on the builder stock of ${g.pair.name}`);
      await syncBuilderVariant(gql, { pair: g.pair, colour: g.colour, length: g.length, mode, locationId: loc, log, reason: `cancelled order #${n}`, record });
    } catch (e) {
      await rec({ kind: 'failed', what: 'restock', order: '#' + n, pair: g.pair.name, colour: g.colour, length: g.length, units: g.units, error: String(e.message).slice(0, 300) });
      out.note.push(`BUNDLE STOCK RESTOCK FAILED: ${g.units} x ${g.length} (${g.colour}) of ${g.pair.name} (${e.message}). Put them back by hand.`);
    }
  }
  if (mode === 'on' && out.note.length) { try { const live = await orderState(gql, gid); await appendNote(gql, gid, live ? live.note : '', out.note); } catch (e) { log(`${LOG}: cancelled order #${n}: note line not written (${e.message})`); } }
  return out;
}

/** All variants of one product (paged). */
export async function allVariants(gql, productId) {
  const out = []; let after = null;
  for (;;) {
    const d = await gql(`query bundleStockProductVariants($id: ID!, $after: String) { product(id: $id) { variants(first: 250, after: $after) { pageInfo { hasNextPage endCursor } nodes { ${VARIANT_FIELDS} } } } }`, { id: gidOf('Product', productId), after });
    const page = d && d.product && d.product.variants;
    if (!page) break;
    out.push(...page.nodes);
    if (!page.pageInfo.hasNextPage) break; after = page.pageInfo.endCursor;
  }
  return out;
}

/**
 * Nightly safety net: every linked bundle variant of every pair = floor(builder / size). pairs = which pairs (default all), deadlineMs = stop before
 * the function time limit (the rest are listed as not done). Returns a summary; writes only in mode "on".
 */
export async function reconcileAll(gql, { mode = linkMode(), locationId, log = console.log, pairs = BUNDLE_PAIRS, deadlineMs = Infinity, now = () => Date.now(), record = noRecord, trigger = 'manual' }) {
  const rec = safeRecord(record);
  const summary = { mode, pairs: [], notDone: [] };
  for (const pair of pairs) {
    if (now() > deadlineMs) { summary.notDone.push(pair.name); await rec({ kind: 'reconcile', trigger, pair: pair.name, result: 'not reached (time limit; done next run)' }); continue; }
    const builders = await allVariants(gql, pair.builder);
    if (builders.some(deductOff)) { summary.pairs.push({ pair: pair.name, skipped: 'deduct_length_stock is No' }); continue; }
    const bmap = new Map();
    for (const v of builders) { const o = optionsOf(v.selectedOptions); if (isLength(o.length)) bmap.set(linkKey(o.colour, o.length), v); }
    const bundles = await allVariants(gql, pair.bundle);
    const sets = []; let linked = 0, noTwin = 0;
    for (const v of bundles) {
      const o = optionsOf(v.selectedOptions); const b = bmap.get(linkKey(o.colour, o.length));
      if (!b || !o.size) { noTwin++; continue; }
      linked++;
      sets.push(...planBundleSets(b.inventoryQuantity, [{ inventoryItemId: v.inventoryItem.id, available: v.inventoryQuantity, size: o.size, title: v.title }]));
    }
    let written = 0, refused = [];
    if (mode === 'on' && sets.length) { const r = await setQuantities(gql, gidOf('Location', locationId), sets); refused = r.refused; written = r.ok ? sets.length : 0; }
    const p = { pair: pair.name, linked, noTwin, toChange: sets.length, written, refused: refused.length, examples: sets.slice(0, 5).map((s) => `${s.title}: ${s.compareQuantity} -> ${s.quantity}`) };
    summary.pairs.push(p);
    await rec({ kind: 'reconcile', trigger, pair: pair.name, linked, noTwin, toChange: sets.length, written, refused: refused.length, examples: p.examples });
    log(`${LOG} RECONCILE${mode === 'on' ? '' : ' (' + mode + ')'}: ${pair.name}: ${linked} linked, ${noTwin} without a builder twin, ${sets.length} to change${mode === 'on' ? `, ${written} set${refused.length ? ', REFUSED: ' + refused.join('; ') : ''}` : ''}${p.examples.length ? ' | e.g. ' + p.examples.join('; ') : ''}`);
  }
  return summary;
}
