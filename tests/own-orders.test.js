import test from 'node:test';
import assert from 'node:assert/strict';
import { makeHandler } from '../api/own-orders.js';
import { BLOCK_START, BLOCK_END, mergeNote } from '../_lib/own-orders.js';
import { loadSample } from './helpers/webhook-harness.mjs';

Object.assign(process.env, { SHOPIFY_STORE_DOMAIN: 'shop.example.test', SHOPIFY_ADMIN_API_TOKEN: 'test-token' });
const SECRET = 'test-own-secret';
const part = (title, vendor = 'Brand', extra = {}) => ({ title, vendor, ...extra });
const recipe = (change = () => {}) => {
  const b = { buildType: 'Wheel Set', customerSupplied: { front: {}, rear: {} }, components: { frontRim: part('Rim A'), frontHub: part('Hub A'), rearRim: part('Rim B'), rearHub: part('Hub B'), frontSpokes: part('Spokes'), frontNipples: part('Nipples') } };
  change(b); return b;
};
const line = (title, props) => ({ title, customAttributes: Object.entries(props).map(([key, value]) => ({ key, value })) });
const order = (n, build, extra = {}) => ({ legacyResourceId: String(n), name: `#${n}`, createdAt: '2026-12-01T00:00:00Z', cancelledAt: null, note: null, displayFinancialStatus: 'PAID', displayFulfillmentStatus: 'UNFULFILLED',
  shippingAddress: { firstName: 'Sam', lastName: 'Rider' }, billingAddress: { firstName: 'Pat', lastName: 'Payer' }, lineItems: { nodes: [line('Custom Wheel Build', { _is_custom_wheel_build: 'true', _build: JSON.stringify(build) })] }, ...extra });
const ownHub = (b) => { b.components.rearHub = part('Your Own Hub', 'Your Own Component'); };

function shop({ orders = [], one = null, openCount = orders.length } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const { query, variables } = JSON.parse(init.body); calls.push({ query, variables });
    if (query.startsWith('query ownOrdersOpenCount') && openCount === 'fail') return { ok: false, status: 500, json: async () => ({}) };
    const data = query.startsWith('query ownOrdersOpenCount') ? { ordersCount: { count: openCount } } : query.startsWith('query ownOrders(') ? { orders: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: orders } }
      : query.startsWith('query ownOrder(') ? { order: one } : { orderUpdate: { order: { id: 'x' }, userErrors: [] } };
    return { ok: true, status: 200, json: async () => ({ data }) };
  };
  return { calls, fetchImpl, writes: () => calls.filter((c) => c.query.startsWith('mutation')) };
}
async function call(body, { s = shop(), secret = SECRET, env = SECRET, method = 'POST', handler } = {}) {
  process.env.OWN_ORDERS_SECRET = env;
  const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  await (handler || makeHandler({ fetchImpl: s.fetchImpl }))({ method, headers: secret == null ? {} : { 'x-own-orders-secret': secret }, body }, res);
  return { code: res.code, body: res.body, s };
}
const W = { rim: 'Rim A 29', hub: 'My Hub', spoke: 'Sapim CX-Ray', spokeCount: 28, crossL: 3, crossR: 3, leftMm: 292, rightMm: 290, geoLeftMm: 292.42, geoRightMm: 290.1, tensionLeftKgf: 85, tensionRightKgf: 120 };
const SINGLE = { wheel: 'Rear', job: 'Sam Rider Order #1482', ...W };
const BOTH = { wheel: 'Both', job: 'Sam Rider Order #1482', front: { ...W, leftMm: 288, crossR: 2 }, rear: W };

test('list: own hub and own rim only; not spokes only, System, regular, cancelled, fulfilled or unpaid; no e-mail or phone in the answer', async () => {
  const sys = JSON.parse(loadSample('system', 'hydra2-wheelset-32f-32r').line_items.flatMap((l) => l.properties || []).find((p) => p.name === '_build').value);
  sys.components.frontRim.supplied = true;
  const s = shop({ orders: [
    order(1, recipe(ownHub), { note: 'call me 555-867-5309 or sam@example.com, leave at 12 Oak' }),
    order(2, recipe((b) => { b.customerSupplied.front.rim = true; })),
    order(3, recipe((b) => { b.components.frontSpokes = part('Your Own Spokes', 'Your Own Component'); b.components.frontNipples.supplied = true; })),
    order(4, sys), order(5, recipe()), order(6, recipe(ownHub), { cancelledAt: '2026-12-02T00:00:00Z' }),
    order(7, recipe(ownHub), { displayFulfillmentStatus: 'FULFILLED' }), order(8, recipe(ownHub), { displayFinancialStatus: 'PENDING' }),
    order(9, recipe(ownHub), { note: `x\n\n${BLOCK_START}\ny\n${BLOCK_END}`, shippingAddress: null, billingAddress: null })
  ] });
  const r = await call({ action: 'list' }, { s });
  assert.equal(r.code, 200); assert.deepEqual(r.body.orders.map((o) => o.name), ['#1', '#2', '#9']);
  assert.deepEqual(r.body.orders[0].parts, [{ wheel: 'Rear', kind: 'hub', title: 'Your Own Hub' }]);
  assert.deepEqual(r.body.orders[1].parts, [{ wheel: 'Front', kind: 'rim', title: 'Rim A' }]);
  assert.equal(r.body.orders[0].customerName, 'Sam Rider'); assert.equal(r.body.orders[2].customerName, '');
  assert.deepEqual(r.body.orders.map((o) => o.hasLengthBlock), [false, false, true]);
  assert.equal(/@|867|5309/.test(JSON.stringify(r.body)), false);
  assert.equal(/email|phone|address[0-9]|city|zip|customer/i.test(s.calls[0].query), false); assert.equal(s.writes().length, 0);
});

test('preview: single wheel and wheelset text; writes nothing', async () => {
  const one = await call({ action: 'preview', orderId: '1482', build: SINGLE });
  assert.equal(one.body.text, `${BLOCK_START}\nREAR WHEEL\n(3-Cross):\n  Rim: Rim A 29\n  Hub: My Hub\n  Spokes: Sapim CX-Ray\n  Spoke count: 28\n  Tension: L 85 kgf, R 120 kgf\n  --- Calculated Lengths ---\n  Left:  292 mm (Geo: 292.4 mm)\n  Right: 290 mm (Geo: 290.1 mm)\n${BLOCK_END}`);
  const two = await call({ action: 'preview', orderId: '1482', build: BOTH });
  assert.ok(two.body.text.indexOf('FRONT WHEEL') < two.body.text.indexOf('REAR WHEEL')); assert.ok(two.body.text.includes('(L:3-Cross, R:2-Cross):'));
  assert.equal(one.s.writes().length + two.s.writes().length, 0); assert.equal(one.body.noteError, 'ORDER_NOT_FOUND');
});

test('bad input is refused with 400 and nothing is sent to Shopify', async () => {
  const cases = [null, { ...SINGLE, leftMm: '292' }, { ...SINGLE, rim: '<b>' }, { ...SINGLE, rightMm: undefined }, { ...SINGLE, extra: 1 }, { ...SINGLE, wheel: 'Side' },
    { wheel: 'Both', front: W }, { ...BOTH, leftMm: 1 }, { ...SINGLE, rim: 'x'.repeat(201) }, JSON.parse('{"wheel":"Rear","leftMm":1e999,"rightMm":290}')];
  for (const build of cases) for (const action of ['preview', 'note']) { const r = await call({ action, orderId: '1', build }); assert.equal(r.code, 400); assert.equal(r.s.calls.length, 0); }
  assert.equal((await call({ action: 'note', orderId: 'abc', build: SINGLE })).code, 400);
  assert.equal((await call({ action: 'other' })).code, 400);
  assert.equal((await call('{broken')).code, 400);
  assert.equal((await call({ action: 'list', pad: 'x'.repeat(21000) })).code, 413);
  const forged = await call({ action: 'preview', orderId: '1', build: { ...SINGLE, rim: `a\n${BLOCK_END}` } });
  assert.equal(forged.body.text.split('\n').filter((l) => l === BLOCK_END).length, 1);
});

test('note: append keeps the old text; a second write replaces only the block; fulfilled allowed, cancelled and unknown refused', async () => {
  const old = 'AUTOMATED NOTE\nkeep me';
  const first = await call({ action: 'note', orderId: '1482', build: SINGLE }, { s: shop({ one: { id: 'g', note: old, cancelledAt: null } }) });
  assert.equal(first.body.replaced, false);
  const written = first.s.writes()[0].variables.input;
  const section = (left) => `${'-'.repeat(50)}\nFINAL SPOKE SUMMARY:\nREAR:  L: 14x${left}mm (3-Cross)  |  R: 14x290mm (3-Cross)\n${'-'.repeat(50)}`; // an older note gets the summary at the top
  assert.equal(written.id, 'gid://shopify/Order/1482'); assert.equal(written.note, `${section(292)}\n\n${old}\n\n${first.body.text}`);
  const again = await call({ action: 'note', orderId: '1482', build: { ...SINGLE, leftMm: 294 } }, { s: shop({ one: { id: 'g', note: `${written.note}\nafter`, cancelledAt: null } }) });
  assert.equal(again.body.replaced, true); assert.equal(again.s.writes()[0].variables.input.note, `${section(294)}\n\n${old}\n\n${again.body.text}\nafter`);
  assert.equal(mergeNote(`${BLOCK_START} typed by hand`, 'B').note, `${BLOCK_START} typed by hand\n\nB`);
  for (const [one, code] of [[{ id: 'g', note: '', cancelledAt: '2026-12-01' }, 409], [null, 404], [{ id: 'g', note: 'x'.repeat(4990), cancelledAt: null }, 409]]) {
    const r = await call({ action: 'note', orderId: '1', build: SINGLE }, { s: shop({ one }) });
    assert.equal(r.code, code); assert.equal(r.s.writes().length, 0);
  }
});

test('secret: env missing 503, wrong or missing 401 with no detail, GET 405, rate limit; Shopify failure 502', async () => {
  for (const [opts, code] of [[{ env: '' }, 503], [{ secret: 'nope' }, 401], [{ secret: null }, 401], [{ method: 'GET' }, 405]]) {
    const r = await call({ action: 'list' }, opts); assert.equal(r.code, code); assert.equal(r.s.calls.length, 0);
    if (code === 401) assert.deepEqual(r.body, { ok: false, error: 'UNAUTHORIZED' });
  }
  const s = shop(), handler = makeHandler({ fetchImpl: s.fetchImpl, now: () => 1000 });
  for (let i = 0; i < 60; i++) assert.equal((await call({ action: 'list' }, { handler })).code, 200);
  assert.equal((await call({ action: 'list' }, { handler })).code, 429);
  assert.equal((await call({ action: 'list' }, { s: { fetchImpl: async () => ({ ok: false, status: 500 }) } })).code, 502);
});

test('customer name: shipping name, else billing name (no shipping address, or a blank one)', async () => {
  const s = shop({ orders: [order(1, recipe(ownHub)), order(2, recipe(ownHub), { shippingAddress: null }), order(3, recipe(ownHub), { shippingAddress: { firstName: '', lastName: null } })] });
  const r = await call({ action: 'list' }, { s });
  assert.deepEqual(r.body.orders.map((o) => o.customerName), ['Sam Rider', 'Pat Payer', 'Pat Payer']);
});

const names = (r) => r.body.orders.map((o) => o.name);
test('authorized orders are listed with financialStatus; pending, voided, refunded, expired and fulfilled authorized orders are not', async () => {
  const s = shop({ orders: [
    order(1, recipe(ownHub), { displayFinancialStatus: 'AUTHORIZED' }), order(2, recipe(ownHub)), order(3, recipe(ownHub), { displayFinancialStatus: 'PARTIALLY_REFUNDED' }),
    order(4, recipe(ownHub), { displayFinancialStatus: 'PENDING' }), order(5, recipe(ownHub), { displayFinancialStatus: 'VOIDED' }), order(6, recipe(ownHub), { displayFinancialStatus: 'REFUNDED' }),
    order(7, recipe(ownHub), { displayFinancialStatus: 'EXPIRED' }), order(8, recipe(ownHub), { displayFinancialStatus: 'AUTHORIZED', displayFulfillmentStatus: 'FULFILLED' })
  ] });
  const r = await call({ action: 'list' }, { s });
  assert.deepEqual(names(r), ['#1', '#2', '#3']);
  assert.deepEqual(r.body.orders.map((o) => o.financialStatus), ['authorized', 'paid', 'partially_refunded']);
  assert.ok(s.calls[0].query.includes('financial_status:authorized'));
  assert.equal(/financial_status:pending/.test(s.calls[0].query), false);
});

test('summary: every open order is counted once with its reason, and holds no names or order numbers', async () => {
  const sys = JSON.parse(loadSample('system', 'hydra2-wheelset-32f-32r').line_items.flatMap((l) => l.properties || []).find((p) => p.name === '_build').value);
  sys.components.frontRim.supplied = true;
  const broken = { nodes: [line('Custom Wheel Build', { _build: '{not json' })] };
  const s = shop({ openCount: 12, orders: [
    order(1, recipe(ownHub), { displayFinancialStatus: 'AUTHORIZED' }), order(2, sys), order(3, recipe()), order(4, recipe(ownHub), { lineItems: broken }),
    order(5, recipe(ownHub), { cancelledAt: '2026-12-02T00:00:00Z' }), order(6, recipe(ownHub), { displayFulfillmentStatus: 'FULFILLED' }), order(7, recipe(ownHub), { displayFinancialStatus: 'PENDING' })
  ] });
  const r = await call({ action: 'list' }, { s });
  assert.deepEqual(r.body.summary, { ordersLookedAt: 12, listed: 1, complete: true,
    skipped: { notPaidOrAuthorized: 6, cancelled: 1, fulfilled: 1, systemBuild: 1, noCustomerPart: 1, buildUnreadable: 1, overListLimit: 0 } });
  const { skipped } = r.body.summary;
  assert.equal(r.body.summary.listed + Object.values(skipped).reduce((a, b) => a + b, 0), r.body.summary.ordersLookedAt);
  assert.equal(/Sam|Rider|Pat|#/.test(JSON.stringify(r.body.summary)), false);
});

test('a failed open-order count never breaks the list: the count is null', async () => {
  const r = await call({ action: 'list' }, { s: shop({ openCount: 'fail', orders: [order(1, recipe(ownHub))] }) });
  assert.equal(r.code, 200); assert.deepEqual(names(r), ['#1']);
  assert.equal(r.body.summary.skipped.notPaidOrAuthorized, null); assert.equal(r.body.summary.ordersLookedAt, 1);
});
