// BUNDLE-STOCK-LINK record (Dec 5): the capped list in Upstash Redis that outlives Vercel's 30-minute logs. Fake Upstash in memory; nothing leaves the machine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeRecorder, readRecord, safeRecord, noRecord, RECORD_KEY, RECORD_MAX, RETRY_COUNT_PREFIX, RETRY_COUNT_TTL_S } from '../_lib/bundle-stock-record.js';
import { syncBuilderVariant, handleBundleOrderCreate, handleBundleOrderCancelled, handleInventoryLevelUpdate, reconcileAll, resetBundleClaims } from '../_lib/bundle-stock.js';
import { createBundleStore, bundleOrder, LASER_SP, RACE_JB, LOCATION } from './helpers/bundle-store.mjs';
import { runWebhook, createMock, loadMockShopify } from './helpers/webhook-harness.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const INDEX = path.join(here, '..', 'api', 'index.js');
const UP = { UPSTASH_REDIS_REST_URL: 'https://fake-upstash.example', UPSTASH_REDIS_REST_TOKEN: 'tok' };

/** In-memory Upstash REST (pipeline endpoint: LPUSH, LTRIM, LRANGE). fail = 'throw' | 500 makes every call fail. */
function fakeUpstash({ fail = null } = {}) {
  const lists = new Map(); const counters = new Map(); const expires = new Map(); let calls = 0;
  const fetch = async (url, init) => {
    calls++;
    if (fail === 'throw') throw new Error('network down');
    if (fail) return { ok: false, status: fail, json: async () => ({}) };
    assert.equal(String(url), UP.UPSTASH_REDIS_REST_URL + '/pipeline'); assert.equal(init.headers.Authorization, 'Bearer tok');
    const out = [];
    for (const [cmd, key, ...a] of JSON.parse(init.body)) {
      if (cmd === 'INCR') { counters.set(key, (counters.get(key) || 0) + 1); out.push({ result: counters.get(key) }); continue; }
      if (cmd === 'EXPIRE') { expires.set(key, Number(a[0])); out.push({ result: 1 }); continue; }
      const l = lists.get(key) || []; lists.set(key, l);
      if (cmd === 'LPUSH') { l.unshift(...a.reverse()); out.push({ result: l.length }); }
      else if (cmd === 'LTRIM') { lists.set(key, l.slice(Number(a[0]), Number(a[1]) + 1)); out.push({ result: 'OK' }); }
      else if (cmd === 'LRANGE') out.push({ result: l.slice(Number(a[0]), Number(a[1]) + 1) });
      else out.push({ error: 'unknown ' + cmd });
    }
    return { ok: true, status: 200, json: async () => out };
  };
  return { fetch, lists, counters, expires, get calls() { return calls; } };
}
const events = (up) => (up.lists.get(RECORD_KEY) || []).map((s) => JSON.parse(s));
const quiet = () => {};

test('off mode keeps nothing and makes no call; missing Upstash settings: one warning, no call', async () => {
  const up = fakeUpstash();
  assert.equal(makeRecorder({ env: UP, mode: 'off', fetchImpl: up.fetch }), noRecord);
  const warns = []; const r = makeRecorder({ env: {}, mode: 'dry-run', fetchImpl: up.fetch, log: (m) => warns.push(m) });
  await r({ kind: 'set' }); await r({ kind: 'set' });
  assert.equal(up.calls, 0); assert.equal(warns.length, 1); assert.match(warns[0], /not kept/);
});

test('the list is capped at the latest 500, newest first, each event stamped with time and mode', async () => {
  const up = fakeUpstash(); let i = 0;
  const r = makeRecorder({ env: UP, mode: 'dry-run', fetchImpl: up.fetch, now: () => new Date(Date.UTC(2026, 11, 5, 12, 0, i++)) });
  for (let k = 0; k < 520; k++) await r({ kind: 'set', n: k });
  const ev = events(up);
  assert.equal(ev.length, RECORD_MAX);
  assert.equal(ev[0].n, 519); assert.equal(ev[499].n, 20);
  assert.equal(ev[0].mode, 'dry-run'); assert.match(ev[0].t, /^2026-12-05T12:08:39/);
});

test('a broken record store never changes the bundle result (throw, 500, a record function that throws)', async () => {
  const run = async (record) => { const store = createBundleStore({ builder: [{ pair: RACE_JB, colour: 'Black', length: '300mm', qty: 200 }] }); const r = await syncBuilderVariant(store.gql, { pair: RACE_JB, colour: 'Black', length: '300mm', mode: 'on', locationId: LOCATION, log: quiet, record }); return JSON.stringify([r, store.bundleQtys(RACE_JB, 'Black', '300mm')], (k, v) => (k === 'inventoryItemId' ? undefined : v)); }; // item ids differ per test store
  const plain = await run(undefined);
  const warns = [];
  assert.equal(await run(makeRecorder({ env: UP, mode: 'on', fetchImpl: fakeUpstash({ fail: 'throw' }).fetch, log: (m) => warns.push(m) })), plain);
  assert.equal(await run(makeRecorder({ env: UP, mode: 'on', fetchImpl: fakeUpstash({ fail: 500 }).fetch, log: (m) => warns.push(m) })), plain);
  assert.equal(await run(async () => { throw new Error('boom'); }), plain);
  assert.ok(warns.length === 2 && warns.every((w) => /could not be written/.test(w)), 'one warning per recorder');
  await safeRecord(() => { throw new Error('sync boom'); })({});   // a synchronous throw is swallowed too
});

test('what is recorded: would set (with the builder count), order would take (now / after), restock, reconcile per pair', async () => {
  resetBundleClaims();
  const up = fakeUpstash(); const record = makeRecorder({ env: UP, mode: 'dry-run', fetchImpl: up.fetch });
  const store = createBundleStore({ builder: [{ pair: RACE_JB, colour: 'Black', length: '300mm', qty: 200 }, { pair: LASER_SP, colour: 'Black', length: '302mm', qty: 28 }] });
  const d = { gql: store.gql, mode: 'dry-run', locationId: LOCATION, log: quiet, record };
  await handleInventoryLevelUpdate({ inventory_item_id: Number(store.find(LASER_SP, 'Black', '302mm').itemId.split('/').pop()), location_id: 77777 }, d);
  const order = bundleOrder([{ pair: RACE_JB, colour: 'Black', length: '300mm', size: 26, quantity: 2 }], { id: 990101, number: 9101 });
  await handleBundleOrderCreate(order, d);
  await reconcileAll(store.gql, { ...d, pairs: [LASER_SP, RACE_JB], trigger: 'nightly' });
  const ev = events(up).reverse();   // oldest first for reading
  assert.deepEqual(ev[0], { t: ev[0].t, mode: 'dry-run', kind: 'set', result: 'would set', pair: 'Sapim Laser Straight Pull', colour: 'Black', length: '302mm', builder: 28, sets: ['14: 0 -> 2', '18: 0 -> 1', '20: 0 -> 1', '26: 0 -> 1'], reason: 'stock changed' });
  const o = ev.find((e) => e.kind === 'order');
  assert.deepEqual({ ...o, t: 0 }, { t: 0, mode: 'dry-run', kind: 'order', result: 'would take', order: '#9101', pair: 'Sapim Race J-Bend', colour: 'Black', length: '300mm', units: 52, before: 200, after: 148 });
  const rc = ev.filter((e) => e.kind === 'reconcile');
  assert.deepEqual(rc.map((e) => [e.pair, e.trigger, e.linked, e.noTwin, e.toChange, e.written]), [['Sapim Laser Straight Pull', 'nightly', 7, 0, 4, 0], ['Sapim Race J-Bend', 'nightly', 7, 0, 7, 0]]);
  // on: a real order and its cancellation
  resetBundleClaims();
  const up2 = fakeUpstash(); const rec2 = makeRecorder({ env: UP, mode: 'on', fetchImpl: up2.fetch });
  const s2 = createBundleStore({ builder: [{ pair: RACE_JB, colour: 'Black', length: '300mm', qty: 200 }] });
  const d2 = { gql: s2.gql, mode: 'on', locationId: LOCATION, log: quiet, record: rec2 };
  const o2 = bundleOrder([{ pair: RACE_JB, colour: 'Black', length: '300mm', size: 14, quantity: 1 }], { id: 990102, number: 9102 });
  await handleBundleOrderCreate(o2, d2); resetBundleClaims(); await handleBundleOrderCancelled(o2, d2);
  const k = events(up2).reverse().map((e) => `${e.kind}:${e.result}`);
  assert.deepEqual(k, ['order:took', 'set:set', 'restock:put back', 'set:set']);
});

test('read endpoint: needs CRON_SECRET; newest first; kind and limit filters; 503 without the Upstash settings', async () => {
  const up = fakeUpstash(); const r = makeRecorder({ env: UP, mode: 'dry-run', fetchImpl: up.fetch });
  for (const kind of ['set', 'order', 'failed', 'set', 'reconcile']) await r({ kind });
  const { default: handler } = await import('../api/bundle-stock-record.js');
  const call = async (headers, query, env) => {
    const saved = { ...process.env }; const realFetch = globalThis.fetch; Object.assign(process.env, { CRON_SECRET: 's3cret', ...UP, ...env }); if (env && env.UPSTASH_REDIS_REST_URL === '') delete process.env.UPSTASH_REDIS_REST_URL; globalThis.fetch = up.fetch;
    const res = { code: 200, body: null, headers: {}, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; }, end(b) { this.body = b; return this; }, setHeader(k, v) { this.headers[k] = v; } };
    try { await handler({ method: 'GET', headers, query, url: '/api/bundle-stock-record' }, res); } finally { globalThis.fetch = realFetch; for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]; Object.assign(process.env, saved); }
    return res;
  };
  assert.equal((await call({}, {})).code, 401);
  assert.equal((await call({ authorization: 'Bearer wrong' }, {})).code, 401);
  const all = await call({ authorization: 'Bearer s3cret' }, {});
  assert.equal(all.code, 200); assert.deepEqual(all.body.events.map((e) => e.kind), ['reconcile', 'set', 'failed', 'order', 'set']);
  const f = await call({ authorization: 'Bearer s3cret' }, { kind: 'order,failed', limit: '1' });
  assert.deepEqual(f.body.events.map((e) => e.kind), ['failed']);
  const nc = await call({ authorization: 'Bearer s3cret' }, {}, { UPSTASH_REDIS_REST_URL: '' });
  assert.equal(nc.code, 503); assert.equal(nc.body.error, 'RECORD_NOT_CONFIGURED');
});

test('local webhook run (dry-run): an order event and a stock change both land in the record; a throttled call is NOT stored as a line (only counted)', async () => {
  resetBundleClaims();
  const up = fakeUpstash();
  const store = createBundleStore({ builder: [{ pair: RACE_JB, colour: 'Black', length: '300mm', qty: 200 }] });
  const mock = createMock(loadMockShopify()); const inner = store.fetchFor(mock.fetch); let throttled = 0;
  mock.fetch = async (url, init) => {
    if (String(url).startsWith(UP.UPSTASH_REDIS_REST_URL)) return up.fetch(url, init);
    if (String(init && init.body || '').includes('bundleStockVariants') && throttled < 1) { throttled++; return { ok: true, status: 200, json: async () => ({ errors: [{ message: 'Throttled', extensions: { code: 'THROTTLED' } }] }) }; }
    return inner(url, init);
  };
  const env = { BUNDLE_STOCK_LINK: 'dry-run', BUNDLE_STOCK_RETRY_MS: '5', ...UP };
  const order = bundleOrder([{ pair: RACE_JB, colour: 'Black', length: '300mm', size: 26, quantity: 2 }], { id: 990110, number: 9110 });
  assert.equal((await runWebhook(INDEX, 'orders/create', order, { mock, env })).status, 200);
  const item = Number(store.find(RACE_JB, 'Black', '300mm').itemId.split('/').pop());
  assert.equal((await runWebhook(INDEX, 'inventory_levels/update', { inventory_item_id: item, location_id: 77777, available: 200 }, { mock, env })).status, 200);
  const ev = events(up).reverse();
  assert.deepEqual(ev.map((e) => `${e.kind}:${e.result || e.what}`), ['order:would take', 'set:would set'], 'the retry is not a line in the list');
  assert.equal(ev[0].order, '#9110'); assert.equal(ev[0].units, 52); assert.equal(ev[1].builder, 200);
  assert.equal([...up.counters.values()].reduce((a, b) => a + b, 0), 1, 'the one throttled call was counted');
  assert.deepEqual([store.writes.sets.length, store.writes.adjusts.length, store.writes.tags.length], [0, 0, 0], 'dry-run wrote nothing to the store');
  // the switch off: nothing recorded
  resetBundleClaims(); const before = up.calls;
  await runWebhook(INDEX, 'orders/create', bundleOrder([{ pair: RACE_JB, colour: 'Black', length: '300mm', size: 26, quantity: 1 }], { id: 990111 }), { mock, env: { ...UP, BUNDLE_STOCK_LINK: 'off' } }); // the harness keeps earlier env values, so off is set explicitly
  assert.equal(up.calls, before);
});

test('retry trim (Dec 9): retry events are counted per UTC day and never stored; every other kind still is; the cap and the old shape hold', async () => {
  const up = fakeUpstash(); let i = 0;
  const r = makeRecorder({ env: UP, mode: 'on', fetchImpl: up.fetch, now: () => new Date(Date.UTC(2026, 11, 9, 23, 59, 50 + (i++ % 5))) });
  const kinds = ['set', 'order', 'restock', 'failed', 'reconcile'];
  for (const kind of kinds) await r({ kind, n: kind });
  for (let k = 0; k < 492; k++) await r({ kind: 'retry', what: 'inventory_levels/update', attempt: 1, waitMs: 100, error: 'Throttled' });
  const ev = events(up);
  assert.deepEqual(ev.map((e) => e.kind).reverse(), kinds, 'all five real events are still there, no retry line');
  assert.equal(up.counters.get(RETRY_COUNT_PREFIX + '2026-12-09'), 492, 'counted under the UTC date');
  assert.equal(up.expires.get(RETRY_COUNT_PREFIX + '2026-12-09'), RETRY_COUNT_TTL_S);
  assert.equal(RETRY_COUNT_PREFIX, 'bundle-stock:retries:'); assert.ok(RETRY_COUNT_TTL_S >= 7 * 24 * 3600);
  // old shape unchanged: { t, mode, ...event }
  assert.deepEqual(Object.keys(ev[4]), ['t', 'mode', 'kind', 'n']); assert.equal(ev[4].mode, 'on');
  // the cap still holds at 500 with retries mixed in
  for (let k = 0; k < 520; k++) { await r({ kind: 'set', n: k }); await r({ kind: 'retry', what: 'x' }); }
  const ev2 = events(up);
  assert.equal(ev2.length, RECORD_MAX); assert.equal(ev2[0].n, 519); assert.equal(ev2[499].n, 20); assert.ok(ev2.every((e) => e.kind !== 'retry'));
  // the read side is unchanged: old retry lines already stored are still returned, and kind=retry still filters them
  up.lists.get(RECORD_KEY).unshift(JSON.stringify({ t: 'x', mode: 'on', kind: 'retry', what: 'old' }));
  const old = await readRecord({ env: UP, fetchImpl: up.fetch, kind: 'retry' });
  assert.deepEqual(old.map((e) => e.what), ['old']);
  assert.equal((await readRecord({ env: UP, fetchImpl: up.fetch })).length, RECORD_MAX);
  // off mode and a broken counter: nothing thrown
  assert.equal(makeRecorder({ env: UP, mode: 'off', fetchImpl: up.fetch }), noRecord);
  const warns = []; const bad = makeRecorder({ env: UP, mode: 'on', fetchImpl: fakeUpstash({ fail: 500 }).fetch, log: (m) => warns.push(m) });
  await bad({ kind: 'retry' }); await bad({ kind: 'retry' });
  assert.equal(warns.length, 1);
});
