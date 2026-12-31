// Runs api/index.js (any version of it) against a sample order with Shopify and Resend mocked, and returns what it did:
// the order note it wrote, the inventory adjustments it made, the variant lookups, and the emails it sent (SDK or REST).
// Used by tests/webhook-*.test.js and scripts/standard-proof.mjs.
import { createHmac } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import fs from 'node:fs';
import path from 'node:path';
import { register } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REQUEST_CONTEXT = Symbol.for('@vercel/request-context'); // where @vercel/functions looks for waitUntil
const here = path.dirname(fileURLToPath(import.meta.url));
if (!globalThis.__harnessLoaderRegistered) { register('./loader.mjs', pathToFileURL(here + path.sep)); globalThis.__harnessLoaderRegistered = true; }

export const TEST_ENV = {
  SHOPIFY_WEBHOOK_SECRET: 'test-webhook-secret',
  SHOPIFY_STORE_DOMAIN: 'test-store.myshopify.com',
  SHOPIFY_ADMIN_API_TOKEN: 'shpat_test',
  SHOPIFY_PRIMARY_LOCATION_ID: '77777',
  RESEND_API_KEY: 're_test',
  BUILDER_EMAIL_ADDRESS: 'builder@example.com',
  INTERNAL_API_SECRET: 'internal-test'
};
export function applyTestEnv(extra) {
  Object.assign(process.env, TEST_ENV);
  delete process.env.SYSTEM_CUSTOMER_EMAIL; // the customer-email switches (System and Standard) are OFF unless a test sets them through opts.env
  delete process.env.SHOPIFY_FETCH_TIMEOUT_MS; // outbound time limits: the defaults unless a test sets them through opts.env
  delete process.env.RESEND_FETCH_TIMEOUT_MS;
  if (extra) Object.assign(process.env, extra);
}

export function loadSample(kind, name) {
  return JSON.parse(fs.readFileSync(path.join(here, '..', '..', 'samples', kind, name + '.json'), 'utf8'));
}
export function loadMockShopify() {
  return JSON.parse(fs.readFileSync(path.join(here, '..', '..', 'samples', 'standard', 'mock-shopify.json'), 'utf8'));
}

// fetch() stand-in for the Shopify Admin GraphQL API and the Resend REST API.
export function createMock(mockData) {
  const data = mockData || { metafields: {}, variantColors: ['Black', 'Silver', 'White Berd', 'Black Berd'], variantLengths: [230, 330] };
  const calls = { longFeeQueries: [], kitQueries: [], metafieldQueries: [], variantQueries: [], inventoryAdjustments: [], notes: [], locationQueries: [], restEmails: [], orderNoteQueries: [], stockReads: [], tagAdds: [], records: [], other: [] };
  // Shopify's live order notes: seeded from the delivered order, overwritten by orderUpdate, read by the orderNote query (the idempotency guard).
  const state = { orderNotes: {}, failOrderNoteQuery: false, tags: {}, records: {}, failAdjust: false };
  const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) });
  const variantsFor = (productId) => {
    const out = [];
    const [lo, hi] = data.variantLengths;
    data.variantColors.forEach((color, ci) => { for (let L = lo; L <= hi; L++) out.push({ id: `${productId}/v/${ci}/${L}`, title: `${color} / ${L}mm`, inventoryItem: { id: `gid://shopify/InventoryItem/${ci}${L}` } }); });
    return out;
  };
  const fetch = async (url, init) => {
    const u = String(url);
    if (u.includes('api.resend.com')) { calls.restEmails.push(JSON.parse(init.body)); return json({ id: 'mock-resend-rest-id' }); }
    if (!u.includes('/admin/api/')) { calls.other.push(u); return json({}, 404); }
    const body = JSON.parse(init.body), q = String(body.query || '');
    if (q.includes('getComponentMetafields')) {
      calls.metafieldQueries.push(body.variables.ids);
      const nodes = body.variables.ids.map((id) => {
        const m = data.metafields[id];
        if (!m) return null;
        const mfs = Object.entries(m).filter(([k]) => k !== '_parent_product_id').map(([key, value]) => ({ key, namespace: 'custom', value: String(value) }));
        return { id, metafields: { nodes: mfs }, product: { id: m._parent_product_id || `gid://shopify/Product/unknown-${id.split('/').pop()}`, metafields: { nodes: [] } } };
      });
      return json({ data: { nodes } });
    }
    if (q.includes('longSpokeFeeProduct')) { calls.longFeeQueries.push(body.variables.handle); return json({ data: { productByHandle: data.longSpokeFee || null } }); } // LONG-SPOKE-FEE: data.longSpokeFee = the fee product as Shopify returns it
    if (q.includes('getKitVariants')) { // HUB-KIT-NOTE: kit variants named by a hub variant (data.kitVariants: { gid: { title, sku, product } }); unknown ids come back null
      calls.kitQueries.push(body.variables.ids);
      return json({ data: { nodes: body.variables.ids.map((id) => { const k = (data.kitVariants || {})[id]; return k ? { id, title: k.title, sku: k.sku, product: { title: k.product } } : null; }) } });
    }
    if (q.includes('getProductVariants')) {
      calls.variantQueries.push(body.variables.id);
      const all = variantsFor(body.variables.id);
      if (!q.includes('pageInfo')) return json({ data: { product: { variants: { nodes: all } } } }); // an old query without paging gets everything, like before
      // like Shopify: at most 250 per page, cursor = index of the next variant
      const start = Number(body.variables.after || 0), end = Math.min(start + 250, all.length);
      return json({ data: { product: { variants: { pageInfo: { hasNextPage: end < all.length, endCursor: String(end) }, nodes: all.slice(start, end) } } } });
    }
    // SYSTEM-SPOKE-STOCK / SPOKE-STOCK-ALERTS (Dec 6): the System product's Color x Length variants (data.systemStock.variants: { id, color, length, quantity, itemId, threshold?, monitoring? }),
    // the order tags and the order metafield the System step writes, and the stock levels of steel spoke variants (data.steelStock: { [variantId]: { quantity, threshold?, monitoring?, product? } }; unknown = 100).
    if (q.includes('systemStockVariants')) {
      calls.stockReads.push(body.variables.q);
      const m = /option1:"([^"]*)" AND option2:"([^"]*)"/.exec(body.variables.q || ''); const all = (data.systemStock && data.systemStock.variants) || [];
      const nodes = all.filter((v) => m && ((v.color === m[1] && v.length === m[2]) || (v.length === m[1] && v.color === m[2]))).map((v) => ({ id: v.id, title: v.color + ' / ' + v.length, inventoryQuantity: v.quantity, selectedOptions: [{ name: 'Color', value: v.color }, { name: 'Length', value: v.length }], inventoryItem: { id: v.itemId }, product: { id: 'gid://shopify/Product/15442698666291', title: 'Industry Nine SYSTEM Spokes' }, threshold: v.threshold == null ? null : { value: String(v.threshold) }, monitoring: v.monitoring == null ? null : { value: String(v.monitoring) } }));
      return json({ data: { productVariants: { nodes } } });
    }
    if (q.includes('systemStockOrder(')) { const id = body.variables.id; return json({ data: { order: { id, tags: state.tags[id] || [], note: state.orderNotes[id] ?? null, metafield: state.records[id] ? { value: state.records[id] } : null } } }); }
    if (q.includes('systemStockTag(')) { const id = body.variables.id; calls.tagAdds.push({ id, tags: body.variables.tags }); state.tags[id] = [...(state.tags[id] || []), ...body.variables.tags]; return json({ data: { tagsAdd: { userErrors: [] } } }); }
    if (q.includes('systemStockRecord(')) { const m = body.variables.m[0]; calls.records.push(m); state.records[m.ownerId] = m.value; return json({ data: { metafieldsSet: { metafields: [{ id: 'gid://shopify/Metafield/1' }], userErrors: [] } } }); }
    if (q.includes('stockAlertNodes')) {
      const steel = data.steelStock || {};
      return json({ data: { nodes: body.variables.ids.map((id) => { const e = steel[id] || steel['*'] || {}; return { id, title: 'x', inventoryQuantity: e.quantity == null ? 100 : e.quantity, product: { title: e.product || 'Sapim Race J-Bend' }, selectedOptions: [], threshold: e.threshold == null ? null : { value: String(e.threshold) }, monitoring: e.monitoring == null ? null : { value: String(e.monitoring) } }; }) } });
    }
    if (q.includes('inventoryAdjustQuantities') && state.failAdjust) { calls.inventoryAdjustments.push(body.variables.input); return json({ data: { inventoryAdjustQuantities: { inventoryAdjustmentGroup: null, userErrors: [{ field: ['input'], message: 'simulated refusal' }] } } }); }
    if (q.includes('inventoryAdjustQuantities')) { calls.inventoryAdjustments.push(body.variables.input); { const ch = body.variables.input.changes[0]; const v = ((data.systemStock && data.systemStock.variants) || []).find((x) => x.itemId === ch.inventoryItemId); if (v) v.quantity += ch.delta; } return json({ data: { inventoryAdjustQuantities: { inventoryAdjustmentGroup: { id: 'gid://shopify/InventoryAdjustmentGroup/1' }, userErrors: [] } } }); }
    if (q.includes('orderNote(')) {
      calls.orderNoteQueries.push(body.variables.id);
      if (state.failOrderNoteQuery) return json({ errors: [{ message: 'simulated Shopify outage' }] });
      return json({ data: { order: { note: state.orderNotes[body.variables.id] ?? null } } });
    }
    if (q.includes('orderUpdate')) { calls.notes.push(body.variables.input); state.orderNotes[body.variables.input.id] = body.variables.input.note; return json({ data: { orderUpdate: { order: { id: body.variables.input.id }, userErrors: [] } } }); }
    if (q.includes('locations(')) { calls.locationQueries.push(1); return json({ data: { locations: { nodes: [{ id: 'gid://shopify/Location/77777' }] } } }); }
    calls.other.push(q.slice(0, 80));
    return json({ data: {} });
  };
  return { fetch, calls, state };
}

function fakeReq(rawBody, headers) {
  const buf = Buffer.from(rawBody);
  return { method: 'POST', headers, async *[Symbol.asyncIterator]() { yield buf; } };
}
function fakeRes(onSend) {
  const res = { statusCode: 200, body: null, headers: {} };
  const sent = () => { if (!res.sentAt) { res.sentAt = performance.now(); if (onSend) onSend(); } };
  res.setHeader = (k, v) => { res.headers[k] = v; return res; };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; sent(); return res; };
  res.send = (b) => { res.body = b; sent(); return res; };
  res.end = (b) => { if (b !== undefined) res.body = b; sent(); return res; };
  return res;
}

/**
 * Runs one webhook event through the given api/index.js.
 * @param {string} indexPath absolute path of the api/index.js to test
 * @param {'orders/create'|'orders/cancelled'} topic
 * @param {object} orderData the sample order
 * Round 8: the handler answers first and does the report work through Vercel's waitUntil. The harness provides a request context (the same global that
 * @vercel/functions reads) whose waitUntil collects the promises; runWebhook returns after the answer AND all that work finished, and reports when each happened:
 *   replyMs / doneMs (ms from the start of the call), atReply (what had been done at the moment of the answer), background (true when waitUntil was used).
 *   opts.background === false: no waitUntil is offered (like a host that is not Vercel), so the handler does the work before it answers.
 * @param {{ mock?: ReturnType<typeof createMock>, quiet?: boolean, env?: object, keepDedupe?: boolean, query?: string, sdkDelayMs?: number, sdkError?: string, background?: boolean }} opts  env = extra process.env values for this run (e.g. SYSTEM_CUSTOMER_EMAIL: 'on'); query = a
 *   query string added to the api/index.js import URL (e.g. 'breakSystemReport=1' makes buildSystemReport throw, see helpers/loader.mjs)
 */
export async function runWebhook(indexPath, topic, orderData, opts = {}) {
  applyTestEnv(opts.env);
  const mock = opts.mock || createMock(loadMockShopify());
  if (orderData && orderData.admin_graphql_api_id && !(orderData.admin_graphql_api_id in mock.state.orderNotes)) mock.state.orderNotes[orderData.admin_graphql_api_id] = orderData.note || null;
  if (opts.keepDedupe !== true) { try { (await import(new URL('../_lib/system-dedupe.js', pathToFileURL(indexPath)).href)).resetSystemDedupe(); } catch (e) { /* the code under test has no guard (old origin/main) */ } }
  const rawBody = JSON.stringify(orderData);
  const hmac = createHmac('sha256', process.env.SHOPIFY_WEBHOOK_SECRET).update(rawBody).digest('base64');
  const realFetch = globalThis.fetch;
  const logs = [];
  const realLog = { log: console.log, warn: console.warn, error: console.error };
  globalThis.__harness = { sdkEmails: [], sdkDelayMs: opts.sdkDelayMs || 0, sdkError: opts.sdkError || null };
  globalThis.fetch = mock.fetch;
  if (opts.quiet !== false) { console.log = (...a) => logs.push(['log', a.map(String).join(' ')]); console.warn = (...a) => logs.push(['warn', a.map(String).join(' ')]); console.error = (...a) => logs.push(['error', a.map((x) => (x && x.stack) || String(x)).join(' ')]); }
  try {
    const mod = await import(pathToFileURL(indexPath).href + (opts.query ? '?' + opts.query : ''));
    let atReply = null;
    const res = fakeRes(() => { atReply = { restEmails: mock.calls.restEmails.length, sdkEmails: globalThis.__harness.sdkEmails.length, notes: mock.calls.notes.length, inventoryAdjustments: mock.calls.inventoryAdjustments.length }; });
    const pending = [];
    if (opts.background !== false) globalThis[REQUEST_CONTEXT] = { get: () => ({ waitUntil: (p) => { pending.push(p); } }) };
    const t0 = performance.now();
    await mod.default(fakeReq(rawBody, { 'x-shopify-hmac-sha256': hmac, 'x-shopify-topic': topic }), res);
    const replyMs = (res.sentAt || performance.now()) - t0;
    while (pending.length) await Promise.allSettled(pending.splice(0));
    const doneMs = performance.now() - t0;
    const sdkEmails = globalThis.__harness.sdkEmails.slice();
    return {
      status: res.statusCode, body: res.body, replyMs, doneMs, atReply, background: opts.background !== false,
      // SLIP-BLOCK: note / notes are the report text without the customer slip block at its end; fullNote is the note exactly as written
      note: mock.calls.notes.length ? withoutSlip(mock.calls.notes[mock.calls.notes.length - 1].note) : null,
      fullNote: mock.calls.notes.length ? mock.calls.notes[mock.calls.notes.length - 1].note : null,
      notes: mock.calls.notes.map((n) => withoutSlip(n.note)),
      inventoryAdjustments: mock.calls.inventoryAdjustments, tagAdds: mock.calls.tagAdds, records: mock.calls.records, stockReads: mock.calls.stockReads,
      variantQueries: mock.calls.variantQueries,
      metafieldQueries: mock.calls.metafieldQueries,
      sdkEmails, restEmails: mock.calls.restEmails,
      emails: [...sdkEmails.map((e) => ({ via: 'sdk', subject: e.subject, html: e.html, to: e.to, attachments: e.attachments || [] })),
        ...mock.calls.restEmails.map((e) => ({ via: 'rest', subject: e.subject, html: e.html, to: e.to, attachments: e.attachments || [] }))],
      logs, calls: mock.calls
    };
  } finally {
    delete globalThis[REQUEST_CONTEXT];
    globalThis.fetch = realFetch;
    Object.assign(console, realLog);
  }
}

const withoutSlip = (note) => (typeof note === 'string' ? note.replace(/\n\nCUSTOMER SLIP START\n[\s\S]*?\nCUSTOMER SLIP END/g, '') : note);
