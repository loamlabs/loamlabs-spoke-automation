import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runWebhook, createMock, loadSample } from './helpers/webhook-harness.mjs';
import { preconfiguredOrder, preconfiguredMock, preconfiguredBuild } from './helpers/preconfigured-order.mjs';

const INDEX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'api', 'index.js');
const URL_ = 'https://plan.example.test/api/bench-plan';
const ON = { BENCH_PLUS_GRANTS: 'on', BENCH_PLAN_URL: URL_, BENCH_PLAN_SECRET: 'test-bench-secret' };
const OFF = { BENCH_PLUS_GRANTS: '', BENCH_PLAN_URL: '', BENCH_PLAN_SECRET: '' };

async function run(order, env = ON, answer = 'ok') {
  const mock = createMock(preconfiguredMock()), grants = [], inner = mock.fetch;
  mock.fetch = async (u, init) => {
    if (String(u) !== URL_) return inner(u, init);
    grants.push({ headers: init.headers, body: JSON.parse(init.body) });
    if (answer === 'down') throw new Error('connect ECONNREFUSED');
    if (answer === 'error') return { ok: false, status: 503, json: async () => ({ ok: false }) };
    return { ok: true, status: 200, json: async () => ({ ok: true, plan: 'plus', until: '2027-12-25T17:00:00Z', existing: false }) };
  };
  const r = await runWebhook(INDEX, 'orders/create', order, { mock, env });
  return { ...r, grants, html: r.emails.map((e) => e.html).join('\n') };
}
const plusLine = { id: 1, title: 'Bench Plus 1 year', sku: 'BENCH-PLUS-1Y', quantity: 1, price: '1.00', properties: [] };
const regular = () => preconfiguredOrder({ rule: null });
const withBuild = (change) => { const b = preconfiguredBuild(); change(b); return preconfiguredOrder({ rule: null, build: b }); };
const both = () => { const o = regular(); o.line_items.push(plusLine); return o; }; // a wheel build and Bench Plus in one order
const plusOnly = () => ({ ...regular(), note: 'Ring the bell', line_items: [plusLine] });
const GRANTED = 'Bench Plus: granted until Dec 25, 2027';
const FAILED = 'Bench Plus: FAILED to grant for customer@example.com (add by hand)';

test('Bench Plus with a wheel build: exactly one purchase grant, line in email and note', async () => {
  const o = both(); o.email = 'Customer@Example.com';
  const r = await run(o);
  assert.deepEqual(r.grants.map((g) => g.body), [{ email: 'customer@example.com', source: 'purchase', months: 12, orderRef: `${o.id}:purchase` }]);
  assert.equal(r.grants[0].headers['x-bench-plan-secret'], 'test-bench-secret');
  assert.ok(r.note.includes(GRANTED)); assert.ok(r.html.includes(GRANTED)); assert.equal(r.notes.length, 1);
});

test('Plus bought alone: one purchase grant, line added to the order note, no email', async () => {
  const r = await run(plusOnly());
  assert.deepEqual(r.grants.map((g) => g.body.source), ['purchase']);
  assert.equal(r.note, `Ring the bell\n\n${GRANTED}`); assert.equal(r.emails.length, 0); assert.equal(r.status, 200);
});

test('no call: nothing to grant, switch off, env missing, unpaid, test order; the note and emails are unchanged', async () => {
  const base = await run(both(), OFF);
  assert.equal(base.grants.length, 0); assert.equal(/Bench Plus/.test(base.note + base.html), false);
  const other = await run({ ...plusOnly(), line_items: [{ ...plusLine, sku: 'X' }] });
  assert.equal(other.grants.length, 0); assert.equal(other.note, null);
  for (const r of [await run(both(), { ...ON, BENCH_PLUS_GRANTS: 'off' }), await run(both(), { ...ON, BENCH_PLAN_URL: '' }), await run(both(), { ...ON, BENCH_PLAN_SECRET: '' }),
    await run({ ...both(), financial_status: 'pending' }), await run({ ...both(), test: true })]) {
    assert.equal(r.grants.length, 0); assert.equal(/Bench Plus:/.test(r.note + r.html), false); assert.equal(r.status, 200);
  }
});

test('endpoint down or answering an error: the webhook answers 200, the report goes out, the line says FAILED', async () => {
  const plain = await run(both(), OFF);
  for (const answer of ['down', 'error']) {
    const r = await run(both(), ON, answer);
    assert.equal(r.status, 200); assert.equal(/Bench Plus/.test(r.note), false); assert.equal(r.note, plain.note); assert.equal(r.html.split(FAILED).length - 1, 1);
    assert.equal(r.emails.length, plain.emails.length); assert.equal(r.emails[0].subject, plain.emails[0].subject); assert.deepEqual(r.inventoryAdjustments, plain.inventoryAdjustments);
    const alone = await run(plusOnly(), ON, answer);
    assert.equal(alone.notes.length, 0); assert.equal(alone.emails.length, 1); assert.equal(alone.emails[0].subject, 'ACTION REQUIRED: order #90301: Bench Plus not granted'); assert.ok(alone.html.includes(FAILED));
    assert.equal(r.logs.some(([, t]) => t.includes('test-bench-secret')), false);
  }
});

test('a wheel order without Bench Plus makes no call: regular build, own hub / rim / spokes / nipples, ready-made wheelset, System', async () => {
  const own = (part) => (b) => { b.components[part] = { ...b.components[part], title: 'Your Own Part', vendor: 'Your Own Component', supplied: true }; };
  const system = loadSample('system', 'hydra2-wheelset-32f-32r'); system.financial_status = 'paid';
  const ownRear = loadSample('standard', 'rimbrake-front-own-rear-hub'); ownRear.financial_status = 'paid';
  for (const order of [regular(), ...['frontHub', 'rearRim', 'frontSpokes', 'rearNipples'].map((p) => withBuild(own(p))), preconfiguredOrder(), system, ownRear]) {
    const r = await run(order);
    assert.equal(r.grants.length, 0); assert.equal(/Bench Plus/.test(String(r.note) + r.html), false); assert.equal(r.status, 200);
  }
});
