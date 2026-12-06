// A small fake Shopify (gql level) for the System spoke stock tests: the System product's Color x Length variants, order tags, the order metafield, inventory adjustments.
// makeStore({ variants: [{ color, length, quantity, threshold?, monitoring? }], failAdjust, failRead, tags }) -> { gql, calls, state, qty(color, length) }
export const ALL_COLORS = ['Black', 'Silver', 'Red', 'Blue', 'Green', 'Orange', 'Purple', 'Gold', 'White', 'Pink', 'Gray', 'Bronze'];
export function makeStore({ variants = [], failAdjust = false, failRead = false, tags = {}, failRecord = false } = {}) {
  const state = { variants: variants.map((v, i) => ({ id: `gid://shopify/ProductVariant/${9000 + i}`, itemId: `gid://shopify/InventoryItem/${9000 + i}`, ...v })), tags: { ...tags }, records: {}, notes: {} };
  const calls = { adjust: [], tags: [], records: [], reads: [], notes: [] };
  const num = (id) => String(id).split('/').pop();
  const gql = async (query, vars) => {
    if (query.includes('systemStockVariants')) {
      calls.reads.push(vars.q); if (failRead) throw new Error('simulated read failure');
      const m = /option1:"([^"]*)" AND option2:"([^"]*)"/.exec(vars.q);
      const nodes = state.variants.filter((v) => m && ((v.color === m[1] && v.length === m[2]) || (v.length === m[1] && v.color === m[2]))).map((v) => ({ id: v.id, title: `${v.color} / ${v.length}`, inventoryQuantity: v.quantity, selectedOptions: [{ name: 'Color', value: v.color }, { name: 'Length', value: v.length }], inventoryItem: { id: v.itemId }, product: { id: 'gid://shopify/Product/15442698666291', title: 'Industry Nine SYSTEM Spokes' }, threshold: v.threshold == null ? null : { value: String(v.threshold) }, monitoring: v.monitoring == null ? null : { value: String(v.monitoring) } }));
      return { productVariants: { nodes } };
    }
    if (query.includes('systemStockOrder(')) { const id = vars.id; return { order: { id, tags: state.tags[id] || [], note: state.notes[id] ?? null, metafield: state.records[id] ? { value: state.records[id] } : null } }; }
    if (query.includes('systemStockTag(')) { calls.tags.push({ id: vars.id, tags: vars.tags }); state.tags[vars.id] = [...(state.tags[vars.id] || []), ...vars.tags]; return { tagsAdd: { userErrors: [] } }; }
    if (query.includes('systemStockRecord(')) { if (failRecord) return { metafieldsSet: { metafields: [], userErrors: [{ message: 'simulated record refusal' }] } }; const m = vars.m[0]; calls.records.push(m); state.records[m.ownerId] = m.value; return { metafieldsSet: { metafields: [{ id: '1' }], userErrors: [] } }; }
    if (query.includes('inventoryAdjustQuantities')) {
      const ch = vars.input.changes[0]; calls.adjust.push({ itemId: ch.inventoryItemId, delta: ch.delta, location: ch.locationId, order: vars.input.referenceDocumentUri });
      if (failAdjust) return { inventoryAdjustQuantities: { inventoryAdjustmentGroup: null, userErrors: [{ message: 'simulated refusal' }] } };
      const v = state.variants.find((x) => x.itemId === ch.inventoryItemId); if (v) v.quantity += ch.delta;
      return { inventoryAdjustQuantities: { inventoryAdjustmentGroup: { id: '1' }, userErrors: [] } };
    }
    if (query.includes('orderUpdate')) { calls.notes.push(vars.input); state.notes[vars.input.id] = vars.input.note; return { orderUpdate: { order: { id: vars.input.id }, userErrors: [] } }; }
    throw new Error('unexpected query in the fake store: ' + query.slice(0, 60));
  };
  const qty = (color, length) => (state.variants.find((v) => v.color === color && v.length === length) || {}).quantity;
  return { gql, calls, state, qty, num };
}
/** Every color x every given Length label at the same quantity. */
export const fullStock = (labels, quantity = 20, extra = {}) => ALL_COLORS.flatMap((color) => labels.map((length) => ({ color, length, quantity, ...extra })));
