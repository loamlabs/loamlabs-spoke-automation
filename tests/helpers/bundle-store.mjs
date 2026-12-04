// BUNDLE-STOCK-LINK test store: an in-memory Shopify (made-up variants, the real 6 Sapim product ids) that answers the GraphQL calls of
// _lib/bundle-stock.js, keeps quantities, order tags and notes, and records every write. gql(query, variables) for unit tests; fetchFor(base) wraps
// the webhook harness's fetch so api/index.js reaches this store for the bundle calls.
import { BUNDLE_PAIRS } from '../../_lib/bundle-stock.js';

export const SIZES = [14, 18, 20, 26, 30, 34, 38];
export const LASER_SP = BUNDLE_PAIRS.find((p) => p.name === 'Sapim Laser Straight Pull');
export const RACE_JB = BUNDLE_PAIRS.find((p) => p.name === 'Sapim Race J-Bend');
export const LOCATION = 'gid://shopify/Location/77777';

let seq = 500000;
export function createBundleStore({ builder = [], bundleExtra = [], deductOff = {} } = {}) {
  // builder: [{ pair, colour, length, qty }]  -> a builder variant + 7 bundle variants (qty 0, or bundleQty) unless noBundles
  const variants = []; const items = new Map(); const orders = new Map();
  const writes = { sets: [], adjusts: [], tags: [], notes: [], refused: [] };
  const events = []; // inventory changes, like inventory_levels/update payloads
  const add = (productId, options, qty) => {
    const id = ++seq; const v = { id: `gid://shopify/ProductVariant/${id}`, productId: String(productId), options, qty, itemId: `gid://shopify/InventoryItem/${id}` };
    v.title = options.map((o) => o.value).join(' / ');
    variants.push(v); items.set(v.itemId, v); return v;
  };
  for (const b of builder) {
    add(b.pair.builder, [{ name: 'Color', value: b.colour }, { name: 'Length', value: b.length }], b.qty);
    if (!b.noBundles) for (const s of SIZES) add(b.pair.bundle, [{ name: 'Color', value: b.colour }, { name: 'Length', value: b.length }, { name: 'Spoke Count', value: `${s} Spokes` }], (b.bundleQty && b.bundleQty[s]) || 0);
  }
  for (const x of bundleExtra) add(x.pair.bundle, [{ name: 'Color', value: x.colour }, { name: 'Length', value: x.length }, { name: 'Spoke Count', value: `${x.size} Spokes` }], x.qty || 0);
  const node = (v) => ({ id: v.id, title: v.title, inventoryQuantity: v.qty, selectedOptions: v.options, inventoryItem: { id: v.itemId }, product: { id: `gid://shopify/Product/${v.productId}`, metafield: deductOff[v.productId] ? { value: 'No' } : null } });
  const change = (v, qty) => { v.qty = qty; events.push({ inventory_item_id: Number(v.itemId.split('/').pop()), location_id: 77777, available: qty }); };
  const ok = (data) => data; // like api/index.js shopifyAdminApiQuery: the data object itself

  async function gql(query, vars = {}) {
    const q = String(query);
    if (q.includes('bundleStockVariants')) {
      const m = /product_id:(\d+) AND option1:"([^"]*)" AND option2:"([^"]*)"/.exec(vars.q);
      const nodes = variants.filter((v) => v.productId === m[1] && v.options[0].value === m[2] && v.options[1].value === m[3]).map(node);
      return ok({ productVariants: { nodes } });
    }
    if (q.includes('bundleStockProductVariants')) {
      const pid = vars.id.split('/').pop(); const all = variants.filter((v) => v.productId === pid);
      const start = Number(vars.after || 0), end = Math.min(start + 250, all.length);
      return ok({ product: { variants: { pageInfo: { hasNextPage: end < all.length, endCursor: String(end) }, nodes: all.slice(start, end).map(node) } } });
    }
    if (q.includes('bundleStockItem')) { const v = items.get(vars.id); return ok({ inventoryItem: v ? { id: v.itemId, variant: { id: v.id, selectedOptions: v.options, product: { id: `gid://shopify/Product/${v.productId}` } } } : null }); }
    if (q.includes('bundleStockOrder')) { const o = orders.get(vars.id) || { tags: [], note: '' }; return ok({ order: { id: vars.id, tags: o.tags, note: o.note } }); }
    if (q.includes('bundleStockTag')) { const o = orders.get(vars.id) || { tags: [], note: '' }; o.tags = [...new Set([...o.tags, ...vars.tags])]; orders.set(vars.id, o); writes.tags.push({ id: vars.id, tags: vars.tags }); return ok({ tagsAdd: { userErrors: [] } }); }
    if (q.includes('orderUpdate')) { const o = orders.get(vars.input.id) || { tags: [], note: '' }; o.note = vars.input.note; orders.set(vars.input.id, o); writes.notes.push(vars.input); return ok({ orderUpdate: { order: { id: vars.input.id }, userErrors: [] } }); }
    if (q.includes('inventorySetQuantities')) {
      const qs = vars.input.quantities; const bad = qs.filter((x) => items.get(x.inventoryItemId).qty !== x.compareQuantity);
      if (bad.length || vars.input.ignoreCompareQuantity !== false) { writes.refused.push(vars.input); return ok({ inventorySetQuantities: { inventoryAdjustmentGroup: null, userErrors: [{ field: ['input'], message: 'The compareQuantity argument no longer matches the persisted quantity.', code: 'COMPARE_QUANTITY_STALE' }] } }); }
      for (const x of qs) change(items.get(x.inventoryItemId), x.quantity);
      writes.sets.push(vars.input); return ok({ inventorySetQuantities: { inventoryAdjustmentGroup: { id: 'g' }, userErrors: [] } });
    }
    if (q.includes('inventoryAdjustQuantities')) {
      for (const c of vars.input.changes) { const v = items.get(c.inventoryItemId); change(v, v.qty + c.delta); }
      writes.adjusts.push(vars.input); return ok({ inventoryAdjustQuantities: { inventoryAdjustmentGroup: { id: 'g' }, userErrors: [] } });
    }
    throw new Error('bundle store: unknown query ' + q.slice(0, 60));
  }
  const find = (pair, colour, length, size) => variants.find((v) => v.productId === (size ? pair.bundle : pair.builder) && v.options[0].value === colour && v.options[1].value === length && (!size || v.options[2].value === `${size} Spokes`));
  const qtyOf = (pair, colour, length, size) => find(pair, colour, length, size).qty;
  const bundleQtys = (pair, colour, length) => Object.fromEntries(SIZES.map((s) => [s, qtyOf(pair, colour, length, s)]));
  /** fetch wrapper for the webhook harness: bundle-stock calls go to this store, everything else to base. */
  const fetchFor = (base) => async (url, init) => {
    const u = String(url);
    if (u.includes('/admin/api/')) {
      const body = JSON.parse(init.body); const q = String(body.query || '');
      if (/bundleStock|inventorySetQuantities|tagsAdd/.test(q) || (q.includes('inventoryAdjustQuantities') && body.variables.input.changes.every((c) => items.has(c.inventoryItemId)))) {
        const data = await gql(q, body.variables);
        return { ok: true, status: 200, json: async () => ({ data }), text: async () => JSON.stringify({ data }) };
      }
    }
    return base(url, init);
  };
  return { gql, writes, events, orders, find, qtyOf, bundleQtys, fetchFor, variants, setQty: (v, q) => { v.qty = q; } };
}

/** A made-up order with bundle lines: lines = [{ pair, colour, length, size, quantity }] */
export function bundleOrder(lines, { id = 990001, number = 9001, extraLines = [] } = {}) {
  return {
    id, order_number: number, admin_graphql_api_id: `gid://shopify/Order/${id}`, note: null, email: 'customer@example.com', location_id: 77777,
    line_items: [...lines.map((l, i) => ({ id: 70000 + i, title: `${l.pair.name} Spokes`, variant_title: `${l.colour} / ${l.length} / ${l.size} Spokes`, product_id: Number(l.pair.bundle), variant_id: 80000 + i, quantity: l.quantity, properties: [] })), ...extraLines],
  };
}
