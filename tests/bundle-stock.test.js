// BUNDLE-STOCK-LINK: builder spoke stock -> Sapim bundle quantities (Option B, Jerry Dec 4). Made-up store and orders only; nothing reaches Shopify.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BUNDLE_PAIRS, DEDUCTED_TAG, RESTOCKED_TAG, linkMode, packSize, bundleTarget, bundleLinesOf, syncBuilderVariant, handleInventoryLevelUpdate,
  handleBundleOrderCreate, handleBundleOrderCancelled, reconcileAll, resetBundleClaims,
} from '../_lib/bundle-stock.js';
import { createBundleStore, bundleOrder, LASER_SP, RACE_JB, LOCATION, SIZES } from './helpers/bundle-store.mjs';
import { runWebhook, createMock, loadMockShopify, loadSample } from './helpers/webhook-harness.mjs';

const INDEX = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'api', 'index.js');
const quiet = () => {};
const deps = (store, mode = 'on', extra = {}) => ({ gql: store.gql, mode, locationId: LOCATION, log: quiet, ...extra });
const sizesOf = (o) => SIZES.map((s) => o[s]);

test('switch: off unless BUNDLE_STOCK_LINK is "dry-run" or "on"', () => {
  assert.equal(linkMode({}), 'off');
  assert.equal(linkMode({ BUNDLE_STOCK_LINK: 'yes' }), 'off');
  assert.equal(linkMode({ BUNDLE_STOCK_LINK: ' Dry-Run ' }), 'dry-run');
  assert.equal(linkMode({ BUNDLE_STOCK_LINK: 'on' }), 'on');
});

test('pack size from "Spoke Count" and the bundle number floor(builder / size), negative = 0', () => {
  assert.equal(packSize('26 Spokes'), 26); assert.equal(packSize('-'), null); assert.equal(packSize('14'), null);
  assert.equal(bundleTarget(200, 26), 7); assert.equal(bundleTarget(28, 14), 2); assert.equal(bundleTarget(13, 14), 0);
  assert.equal(bundleTarget(-64, 14), 0); assert.equal(bundleTarget('x', 14), null);
  assert.equal(BUNDLE_PAIRS.length, 6);
  assert.ok(BUNDLE_PAIRS.every((p) => /^Sapim (Race|CX-Ray|Laser) (J-Bend|Straight Pull)$/.test(p.name)), 'only the 6 Sapim steel pairs (no Berd, Alpina, I9, D-Light)');
});

test('the three example links of the scoping report (+ Jerry\'s 200 example)', async () => {
  // as in the live store: Laser SP Black 302mm = 28 with 7 bundle sizes; Laser SP Black 304mm = 28 but the bundle product has NO 304mm (builder only);
  // Race J-Bend Black 300mm = -64
  const store = createBundleStore({ builder: [
    { pair: LASER_SP, colour: 'Black', length: '302mm', qty: 28 },
    { pair: LASER_SP, colour: 'Black', length: '304mm', qty: 28, noBundles: true },
    { pair: RACE_JB, colour: 'Black', length: '300mm', qty: -64 },
    { pair: RACE_JB, colour: 'Silver', length: '300mm', qty: 200 },
  ] });
  for (const [pair, colour, length] of [[LASER_SP, 'Black', '302mm'], [RACE_JB, 'Black', '300mm'], [RACE_JB, 'Silver', '300mm']]) await syncBuilderVariant(store.gql, { pair, colour, length, ...deps(store) });
  assert.deepEqual(sizesOf(store.bundleQtys(LASER_SP, 'Black', '302mm')), [2, 1, 1, 1, 0, 0, 0]);
  assert.match((await syncBuilderVariant(store.gql, { pair: LASER_SP, colour: 'Black', length: '304mm', ...deps(store) })).skipped, /no bundle variant \(builder only\)/);
  assert.deepEqual(sizesOf(store.bundleQtys(RACE_JB, 'Black', '300mm')), [0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(sizesOf(store.bundleQtys(RACE_JB, 'Silver', '300mm')), [14, 11, 10, 7, 6, 5, 5]);
  assert.equal(store.writes.sets.length, 2, 'one set call per builder variant that needed a change; the -64 one was already right (all 0)');
  assert.ok(store.writes.sets.every((s) => s.ignoreCompareQuantity === false && s.quantities.every((q) => q.compareQuantity !== undefined && q.locationId === LOCATION)), 'every write is a guarded SET');
  // idempotent: a second run writes nothing
  const before = store.writes.sets.length;
  await syncBuilderVariant(store.gql, { pair: RACE_JB, colour: 'Silver', length: '300mm', ...deps(store) });
  assert.equal(store.writes.sets.length, before);
});

test('compare guard: a bundle quantity that changed between the read and the write is refused, nothing half-written', async () => {
  const store = createBundleStore({ builder: [{ pair: RACE_JB, colour: 'Black', length: '290mm', qty: 100 }] });
  const sneaky = async (q, v) => { const r = await store.gql(q, v); if (q.includes('bundleStockVariants') && v.q.includes(RACE_JB.bundle)) store.setQty(store.find(RACE_JB, 'Black', '290mm', 26), 5); return r; };
  const r = await syncBuilderVariant(sneaky, { pair: RACE_JB, colour: 'Black', length: '290mm', mode: 'on', locationId: LOCATION, log: quiet });
  assert.equal(r.written, false); assert.equal(store.writes.refused.length, 1);
  assert.equal(store.qtyOf(RACE_JB, 'Black', '290mm', 14), 0, 'no other size was set');
});

test('loop guard: inventory_levels/update of a BUNDLE item is ignored; a builder item re-sets its bundles', async () => {
  const store = createBundleStore({ builder: [{ pair: LASER_SP, colour: 'Black', length: '302mm', qty: 28 }] });
  const builderItem = Number(store.find(LASER_SP, 'Black', '302mm').itemId.split('/').pop());
  const r = await handleInventoryLevelUpdate({ inventory_item_id: builderItem, location_id: 77777, available: 28 }, deps(store));
  assert.equal(r.written, true);
  const events = store.events.splice(0); assert.equal(events.length, 4, 'our own sets fire 4 bundle webhooks (sizes 14, 18, 20, 26)');
  for (const e of events) assert.equal((await handleInventoryLevelUpdate(e, deps(store))).skipped, 'bundle item (loop guard)');
  assert.equal(store.writes.sets.length, 1, 'no second write');
  assert.equal((await handleInventoryLevelUpdate({ inventory_item_id: builderItem, location_id: 12345 }, deps(store))).skipped, 'other location 12345');
  assert.equal((await handleInventoryLevelUpdate({ inventory_item_id: builderItem }, deps(store, 'off'))).skipped, 'off');
});

test('bundle order: deducts quantity x pack size from the builder, re-sets every size, tags the order, writes a note line', async () => {
  resetBundleClaims();
  const store = createBundleStore({ builder: [{ pair: RACE_JB, colour: 'Black', length: '300mm', qty: 200, bundleQty: { 14: 14, 18: 11, 20: 10, 26: 7, 30: 6, 34: 5, 38: 5 } }] });
  const order = bundleOrder([{ pair: RACE_JB, colour: 'Black', length: '300mm', size: 26, quantity: 2 }]);
  store.setQty(store.find(RACE_JB, 'Black', '300mm', 26), 5); // Shopify itself takes the 2 sold packs off the bundle variant
  const r = await handleBundleOrderCreate(order, deps(store));
  assert.deepEqual(r.deducted, [{ label: 'Sapim Race J-Bend Black / 300mm', units: 52 }]);
  assert.equal(store.qtyOf(RACE_JB, 'Black', '300mm'), 148);
  assert.deepEqual(sizesOf(store.bundleQtys(RACE_JB, 'Black', '300mm')), [10, 8, 7, 5, 4, 4, 3]);
  assert.deepEqual(store.orders.get(order.admin_graphql_api_id).tags, [DEDUCTED_TAG]);
  assert.match(store.orders.get(order.admin_graphql_api_id).note, /^BUNDLE STOCK: 52 x 300mm \(Black\) taken from the builder stock of Sapim Race J-Bend for 2 x 26-pack \(Adjusted\)$/);
  assert.equal(store.writes.adjusts[0].changes[0].delta, -52); assert.equal(store.writes.adjusts[0].referenceDocumentUri, order.admin_graphql_api_id);
  assert.ok(!/\$|price/i.test(store.orders.get(order.admin_graphql_api_id).note), 'no prices in the note');
});

test('re-delivered orders/create deducts once (same instance: claim; another instance: the order tag)', async () => {
  resetBundleClaims();
  const store = createBundleStore({ builder: [{ pair: RACE_JB, colour: 'Black', length: '300mm', qty: 200 }] });
  const order = bundleOrder([{ pair: RACE_JB, colour: 'Black', length: '300mm', size: 14, quantity: 1 }]);
  await handleBundleOrderCreate(order, deps(store));
  assert.equal((await handleBundleOrderCreate(order, deps(store))).skipped, 'duplicate (claim)');
  resetBundleClaims(); // a cold instance
  assert.equal((await handleBundleOrderCreate(order, deps(store))).skipped, 'duplicate (tag)');
  assert.equal(store.qtyOf(RACE_JB, 'Black', '300mm'), 186); assert.equal(store.writes.adjusts.length, 1);
});

test('two lines of the same length deduct once, added up; a line with no builder twin takes nothing', async () => {
  resetBundleClaims();
  const store = createBundleStore({ builder: [{ pair: RACE_JB, colour: 'Black', length: '300mm', qty: 200 }], bundleExtra: [{ pair: RACE_JB, colour: 'Black', length: '205mm', size: 14 }] });
  const order = bundleOrder([{ pair: RACE_JB, colour: 'Black', length: '300mm', size: 14, quantity: 1 }, { pair: RACE_JB, colour: 'Black', length: '300mm', size: 38, quantity: 2 }, { pair: RACE_JB, colour: 'Black', length: '205mm', size: 14, quantity: 1 }], { id: 990005 });
  const r = await handleBundleOrderCreate(order, deps(store));
  assert.equal(store.writes.adjusts.length, 1); assert.equal(store.writes.adjusts[0].changes[0].delta, -90);
  assert.deepEqual(r.notLinked, ['Sapim Race J-Bend Black / 205mm']);
});

test('negative builder stock: a bundle sold past the stock leaves the builder negative and every size at 0', async () => {
  resetBundleClaims();
  const store = createBundleStore({ builder: [{ pair: LASER_SP, colour: 'Black', length: '302mm', qty: 10 }] });
  await handleBundleOrderCreate(bundleOrder([{ pair: LASER_SP, colour: 'Black', length: '302mm', size: 14, quantity: 1 }], { id: 990006 }), deps(store));
  assert.equal(store.qtyOf(LASER_SP, 'Black', '302mm'), -4);
  assert.deepEqual(sizesOf(store.bundleQtys(LASER_SP, 'Black', '302mm')), [0, 0, 0, 0, 0, 0, 0]);
});

test('cancellation puts the spokes back once, re-sets the bundles and adds a note line; an order that never deducted restocks nothing', async () => {
  resetBundleClaims();
  const store = createBundleStore({ builder: [{ pair: RACE_JB, colour: 'Black', length: '300mm', qty: 200 }] });
  const order = bundleOrder([{ pair: RACE_JB, colour: 'Black', length: '300mm', size: 26, quantity: 2 }], { id: 990007 });
  await handleBundleOrderCreate(order, deps(store));
  assert.equal(store.qtyOf(RACE_JB, 'Black', '300mm'), 148);
  const r = await handleBundleOrderCancelled(order, deps(store));
  assert.deepEqual(r.restocked, [{ label: 'Sapim Race J-Bend Black / 300mm', units: 52 }]);
  assert.equal(store.qtyOf(RACE_JB, 'Black', '300mm'), 200);
  assert.deepEqual(sizesOf(store.bundleQtys(RACE_JB, 'Black', '300mm')), [14, 11, 10, 7, 6, 5, 5]);
  const o = store.orders.get(order.admin_graphql_api_id);
  assert.deepEqual(o.tags, [DEDUCTED_TAG, RESTOCKED_TAG]);
  assert.match(o.note, /BUNDLE STOCK RESTOCK: 52 x 300mm \(Black\) put back on the builder stock of Sapim Race J-Bend$/);
  resetBundleClaims();
  assert.equal((await handleBundleOrderCancelled(order, deps(store))).skipped, 'already restocked');
  assert.equal(store.qtyOf(RACE_JB, 'Black', '300mm'), 200);
  const never = bundleOrder([{ pair: RACE_JB, colour: 'Black', length: '300mm', size: 14, quantity: 1 }], { id: 990008 });
  assert.equal((await handleBundleOrderCancelled(never, deps(store))).skipped, 'never deducted');
});

test('dry-run writes nothing at all (no bundle set, no builder deduction, no tag, no note) and says what it would do; off makes no call', async () => {
  resetBundleClaims();
  const store = createBundleStore({ builder: [{ pair: RACE_JB, colour: 'Black', length: '300mm', qty: 200 }] });
  const logs = []; const log = (s) => logs.push(s);
  await handleBundleOrderCreate(bundleOrder([{ pair: RACE_JB, colour: 'Black', length: '300mm', size: 26, quantity: 2 }], { id: 990009 }), deps(store, 'dry-run', { log }));
  await handleInventoryLevelUpdate({ inventory_item_id: Number(store.find(RACE_JB, 'Black', '300mm').itemId.split('/').pop()), location_id: 77777 }, deps(store, 'dry-run', { log }));
  await reconcileAll(store.gql, deps(store, 'dry-run', { log }));
  assert.deepEqual([store.writes.sets.length, store.writes.adjusts.length, store.writes.tags.length, store.writes.notes.length], [0, 0, 0, 0]);
  assert.ok(logs.some((l) => /DRY-RUN: order #9001 would take 52 spokes from builder Sapim Race J-Bend Black \/ 300mm \(now 200, after 148\)/.test(l)), logs.join('\n'));
  assert.ok(logs.some((l) => /DRY-RUN: Sapim Race J-Bend Black \/ 300mm \(builder 200\) would set .*26 Spokes: 0 -> 7/.test(l)));
  let calls = 0; const counting = async (q, v) => { calls++; return store.gql(q, v); };
  await handleBundleOrderCreate(bundleOrder([{ pair: RACE_JB, colour: 'Black', length: '300mm', size: 26, quantity: 2 }], { id: 990010 }), { gql: counting, mode: 'off', locationId: LOCATION, log: quiet });
  assert.equal(calls, 0);
});

test('builder product with custom.deduct_length_stock = No is skipped', async () => {
  const store = createBundleStore({ builder: [{ pair: LASER_SP, colour: 'Black', length: '302mm', qty: 28 }], deductOff: { [LASER_SP.builder]: true } });
  const r = await syncBuilderVariant(store.gql, { pair: LASER_SP, colour: 'Black', length: '302mm', ...deps(store) });
  assert.match(r.skipped, /deduct_length_stock is No/);
  const s = await reconcileAll(store.gql, deps(store, 'on', { pairs: [LASER_SP] }));
  assert.equal(s.pairs[0].skipped, 'deduct_length_stock is No'); assert.equal(store.writes.sets.length, 0);
});

test('nightly reconcile: sets only what differs, a second run changes nothing, stops at the deadline', async () => {
  const store = createBundleStore({ builder: [
    { pair: LASER_SP, colour: 'Black', length: '302mm', qty: 28, bundleQty: { 14: 2, 18: 1, 20: 1, 26: 1 } }, // already right
    { pair: RACE_JB, colour: 'Silver', length: '300mm', qty: 200 },                                         // all 0 -> 7 to set
    { pair: RACE_JB, colour: 'Black', length: '310mm', qty: 50, noBundles: true },                          // builder only
  ], bundleExtra: [{ pair: RACE_JB, colour: 'Black', length: '205mm', size: 14, qty: 3 }] });                 // no builder twin: left alone
  const s = await reconcileAll(store.gql, deps(store, 'on', { pairs: [LASER_SP, RACE_JB] }));
  assert.deepEqual(s.pairs.map((p) => [p.pair, p.linked, p.noTwin, p.toChange, p.written]), [['Sapim Laser Straight Pull', 7, 0, 0, 0], ['Sapim Race J-Bend', 7, 1, 7, 7]]);
  assert.equal(store.qtyOf(RACE_JB, 'Black', '205mm', 14), 3);
  const again = await reconcileAll(store.gql, deps(store, 'on', { pairs: [LASER_SP, RACE_JB] }));
  assert.equal(again.pairs.reduce((a, p) => a + p.toChange, 0), 0);
  let t = 0; const late = await reconcileAll(store.gql, deps(store, 'on', { pairs: [LASER_SP, RACE_JB], deadlineMs: 0, now: () => t++ }));
  assert.deepEqual(late.notDone, ['Sapim Race J-Bend']);
});

test('order lines: only the 6 bundle products count; a title that cannot be read is reported, not guessed', () => {
  const o = bundleOrder([{ pair: RACE_JB, colour: 'Black', length: '300mm', size: 26, quantity: 1 }], { extraLines: [{ title: 'Berd PolyLight', variant_title: 'Black / 300mm / 26 Spokes', product_id: 123, quantity: 1 }, { title: 'x', variant_title: 'Black / 300mm', product_id: Number(RACE_JB.bundle), quantity: 1 }] });
  const lines = bundleLinesOf(o);
  assert.equal(lines.length, 2); assert.equal(lines[0].units, 26); assert.match(lines[1].problem, /cannot read/);
});

// ---- wiring through api/index.js (webhook harness, mocked Shopify + the test store) ----
function harnessWithStore(store) { const mock = createMock(loadMockShopify()); const base = mock.fetch; mock.fetch = store.fetchFor(base); return mock; }

test('webhook, switch off (default): a bundle order and an inventory event make no bundle call', async () => {
  resetBundleClaims();
  const store = createBundleStore({ builder: [{ pair: RACE_JB, colour: 'Black', length: '300mm', qty: 200 }] });
  const order = bundleOrder([{ pair: RACE_JB, colour: 'Black', length: '300mm', size: 26, quantity: 2 }], { id: 990020 });
  const r = await runWebhook(INDEX, 'orders/create', order, { mock: harnessWithStore(store) });
  assert.equal(r.status, 200);
  const r2 = await runWebhook(INDEX, 'inventory_levels/update', { inventory_item_id: 1, location_id: 77777, available: 3 }, { mock: harnessWithStore(store) });
  assert.equal(r2.status, 200);
  assert.deepEqual([store.writes.sets.length, store.writes.adjusts.length, store.writes.tags.length], [0, 0, 0]);
  assert.equal(store.qtyOf(RACE_JB, 'Black', '300mm'), 200);
});

test('webhook, switch on: orders/create deducts, inventory_levels/update re-sets, orders/cancelled restocks', async () => {
  resetBundleClaims();
  const store = createBundleStore({ builder: [{ pair: RACE_JB, colour: 'Black', length: '300mm', qty: 200 }] });
  const env = { BUNDLE_STOCK_LINK: 'on' };
  const order = bundleOrder([{ pair: RACE_JB, colour: 'Black', length: '300mm', size: 26, quantity: 2 }], { id: 990021 });
  assert.equal((await runWebhook(INDEX, 'orders/create', order, { mock: harnessWithStore(store), env })).status, 200);
  assert.equal(store.qtyOf(RACE_JB, 'Black', '300mm'), 148);
  assert.deepEqual(sizesOf(store.bundleQtys(RACE_JB, 'Black', '300mm')), [10, 8, 7, 5, 4, 4, 3]);
  // Jerry counts 300 by hand -> the inventory webhook re-sets the bundles
  const b = store.find(RACE_JB, 'Black', '300mm'); store.setQty(b, 300);
  assert.equal((await runWebhook(INDEX, 'inventory_levels/update', { inventory_item_id: Number(b.itemId.split('/').pop()), location_id: 77777, available: 300 }, { mock: harnessWithStore(store), env })).status, 200);
  assert.deepEqual(sizesOf(store.bundleQtys(RACE_JB, 'Black', '300mm')), [21, 16, 15, 11, 10, 8, 7]);
  resetBundleClaims();
  assert.equal((await runWebhook(INDEX, 'orders/cancelled', order, { mock: harnessWithStore(store), env })).status, 200);
  assert.equal(store.qtyOf(RACE_JB, 'Black', '300mm'), 352);
});

test('webhook: a Standard build order (no bundle line) is the same with the switch on as off', async () => {
  const sample = loadSample('standard', 'std-steel-wheelset-solid');
  const pick = (r) => JSON.stringify({ note: r.note, adj: r.inventoryAdjustments, emails: r.emails.map((e) => [e.subject, e.to, e.html]) });
  const off = await runWebhook(INDEX, 'orders/create', sample, {});
  const on = await runWebhook(INDEX, 'orders/create', sample, { env: { BUNDLE_STOCK_LINK: 'on' } });
  assert.equal(pick(on), pick(off));
});

// ---- throttling (Dec 4 live dry run: ~20 of 142 burst events failed with "GraphQL Throttled") ----
import { makeAdminGql } from '../_lib/bundle-stock-admin.js';
const ENVT = { SHOPIFY_STORE_DOMAIN: 'test-store.myshopify.com', SHOPIFY_ADMIN_API_TOKEN: 'shpat_test' };
const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });

test('client: a throttled call waits longer each time (with random spacing) and then succeeds', async () => {
  let n = 0; const waits = [];
  const fetchImpl = async () => (++n <= 3 ? reply({ errors: [{ message: 'Throttled', extensions: { code: 'THROTTLED' } }] }) : reply({ data: { ok: 1 } }));
  const gql = makeAdminGql(ENVT, fetchImpl, { baseMs: 1500, jitterMs: 1000, random: () => 0.5, sleep: async (ms) => { waits.push(ms); } });
  assert.deepEqual(await gql('query x { a }'), { ok: 1 });
  assert.deepEqual(waits, [2000, 3500, 5000]);
});

test('client: gives up after 6 tries (about 25 s at most); 429 and 5xx retry too; a real GraphQL error does not retry', async () => {
  const waits = []; const sleep = async (ms) => { waits.push(ms); };
  const always = makeAdminGql(ENVT, async () => reply({ errors: [{ message: 'Throttled' }] }), { sleep, random: () => 1 });
  await assert.rejects(always('q'), /Throttled/);
  assert.equal(waits.length, 5); assert.ok(waits.reduce((a, b) => a + b, 0) <= 27500, 'total wait stays inside the 30 s function limit');
  let n = 0; const h429 = makeAdminGql(ENVT, async () => (++n === 1 ? reply({}, 429) : n === 2 ? reply({}, 503) : reply({ data: { ok: 2 } })), { sleep: async () => {} });
  assert.deepEqual(await h429('q'), { ok: 2 });
  let m = 0; const bad = makeAdminGql(ENVT, async () => { m++; return reply({ errors: [{ message: 'Field x does not exist' }] }); }, { sleep: async () => {} });
  await assert.rejects(bad('q'), /does not exist/); assert.equal(m, 1);
});

test('webhook: a throttled inventory event retries and still sets the bundles; the work runs after the answer', async () => {
  const store = createBundleStore({ builder: [{ pair: RACE_JB, colour: 'Black', length: '300mm', qty: 200 }] });
  const mock = harnessWithStore(store); const inner = mock.fetch; let throttled = 0;
  mock.fetch = async (url, init) => { const q = String(init && init.body || ''); if (q.includes('bundleStockVariants') && throttled < 3) { throttled++; return reply({ errors: [{ message: 'Throttled', extensions: { code: 'THROTTLED' } }] }); } return inner(url, init); };
  const item = Number(store.find(RACE_JB, 'Black', '300mm').itemId.split('/').pop());
  const r = await runWebhook(INDEX, 'inventory_levels/update', { inventory_item_id: item, location_id: 77777, available: 200 }, { mock, env: { BUNDLE_STOCK_LINK: 'on', BUNDLE_STOCK_RETRY_MS: '40' } });
  assert.equal(r.status, 200); assert.equal(throttled, 3);
  assert.deepEqual(sizesOf(store.bundleQtys(RACE_JB, 'Black', '300mm')), [14, 11, 10, 7, 6, 5, 5]);
  assert.ok(r.logs.some(([, l]) => /BUNDLE-STOCK: inventory_levels\/update: GraphQL Throttled, retry 1 in \d+ ms/.test(l)));
  assert.ok(!r.logs.some(([, l]) => /inventory_levels\/update failed/.test(l)));
  assert.ok(r.doneMs - r.replyMs >= 100, `answered before the retries (reply ${r.replyMs.toFixed(0)} ms, done ${r.doneMs.toFixed(0)} ms)`);
});
