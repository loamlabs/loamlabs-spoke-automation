// HUB-CARE: the reminder run with a fake Shopify, a fake Supabase and a fake sender, and the care line in the slip block. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runHubCare, buildEmail, modeOf, ruleForOrder } from '../_lib/hub-care.js';
import { HUB_CARE_RULES } from '../_lib/hub-care-config.js';
import { slipBlock } from '../_lib/slip-block.js';
import handler from '../api/hub-care-reminder.js';

const NOW = Date.parse('2027-03-01T16:30:00Z');
const ago = (days) => new Date(NOW - days * 86400000 - 3600000).toISOString();
const CK = 'Chris King Boost Rear Hub - Centerlock';
const line = (title, build, extra = {}) => ({ title, currentQuantity: 1, customAttributes: build ? [{ key: '_build', value: JSON.stringify(build) }] : [], ...extra });
const build = (hubTitle = CK, more = {}) => ({ buildType: 'Wheel Set', components: { frontHub: { title: 'Chris King Boost Front Hub - Centerlock' }, rearHub: { title: hubTitle } }, ...more });
let seq = 100;
const order = (o = {}) => ({ legacyResourceId: String(++seq), name: `#${seq}`, test: false, email: 'rider@example.com', cancelledAt: null, displayFinancialStatus: 'PAID', displayFulfillmentStatus: 'FULFILLED',
  shippingAddress: null, billingAddress: { firstName: 'Sam' }, fulfillments: [{ createdAt: ago(30), status: 'SUCCESS' }], lineItems: { nodes: [line(CK)] }, ...o });
const shipped = (days, o = {}) => order({ fulfillments: [{ createdAt: ago(days), status: 'SUCCESS' }], ...o });
const ENV = { HUB_CARE_EMAIL: 'on', HUB_CARE_GO_LIVE: '2027-01-01', SHOPIFY_STORE_DOMAIN: 'shop.test', SHOPIFY_ADMIN_API_TOKEN: 't', SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'k', BUILDER_EMAIL_ADDRESS: 'builder@example.com' };

function world(orders, { fail = false, noTable = false } = {}) {
  const rows = new Map(), mail = [], calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push(String(url));
    const json = (data, status = 200) => ({ ok: status < 400, status, json: async () => data });
    if (String(url).includes('shop.test')) return json({ data: { orders: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: orders } } });
    if (noTable) return json({}, 404);
    const u = new URL(url);
    if (init.method === 'POST') { const r = JSON.parse(init.body); if (rows.has(r.order_id)) return json([]); rows.set(r.order_id, r); return json([r]); }
    if (init.method === 'PATCH') { Object.assign(rows.get(u.searchParams.get('order_id').slice(3)), JSON.parse(init.body)); return json(null); }
    return json([...rows.values()]);
  };
  const send = async (o) => { if (fail && o.to !== ENV.BUILDER_EMAIL_ADDRESS) throw new Error('Resend 500: down for rider@example.com'); mail.push(o); return { id: 'x' }; };
  const run = (env = {}, extra = {}) => runHubCare({ env: { ...ENV, ...env }, now: NOW, fetchImpl, send, log: () => {}, ...extra });
  return { rows, mail, calls, run };
}

test('hub bought alone, custom wheel and preconfigured wheelset each get one email with the right words', async () => {
  const pre = line('Reserve 40|44 GR + Chris King R45D Wheelset', build('Chris King R45D Rear Hub - Centerlock'));
  pre.customAttributes.push({ key: '_Preconfigured_Rule', value: 'x' });
  const w = world([order(), order({ lineItems: { nodes: [line('LoamLabs Custom Wheel Build', build())] } }), order({ lineItems: { nodes: [pre] }, billingAddress: null })]);
  const s = await w.run();
  assert.equal(s.sent.length, 3);
  const m = w.mail[0];
  assert.equal(m.report.subject, 'A quick tip for your Chris King rear hub');
  assert.equal(m.from, 'LoamLabs <info@loamlabsusa.com>');
  assert.equal(m.to, 'rider@example.com');
  assert.ok(m.report.html.includes('Hi Sam,') && m.report.html.includes('1.1 Nm') && m.report.html.includes('a T10 Torx key (or a 2.5 mm hex key on some hubs):') && !/chrisking|discount|free|<a /i.test(m.report.html));
  assert.ok(w.mail[2].report.html.includes('Hi there,'));
  assert.ok(buildEmail(HUB_CARE_RULES[0], 'Sam', { HUB_CARE_LINK_CHRIS_KING_REAR: 'https://example.com/how' }).html.includes('href="https://example.com/how"'));
});

test('nothing for: front hub only, own hub, front wheel only, another maker, a refunded line, a part for the hub, a test order', async () => {
  const none = [
    order({ lineItems: { nodes: [line('Chris King Boost Front Hub - Centerlock')] } }),
    order({ lineItems: { nodes: [line('LoamLabs Custom Wheel Build', build(CK, { customerSupplied: { rear: { hub: true } } }))] } }),
    order({ lineItems: { nodes: [line('LoamLabs Custom Wheel Build', build(CK, { buildType: 'Front' }))] } }),
    order({ lineItems: { nodes: [line('DT Swiss 350 Rear Hub - Centerlock')] } }),
    order({ lineItems: { nodes: [line(CK, null, { currentQuantity: 0 })] } }),
    order({ lineItems: { nodes: [line('Chris King Rear Hub Axle Kit')] } }),
    order({ test: true })
  ];
  const w = world(none);
  const s = await w.run();
  assert.deepEqual([s.sent, s.skipped, w.mail.length, w.rows.size], [[], [], 0, 0]);
});

test('cancelled, fully refunded and no email are logged as skipped and get nothing', async () => {
  const w = world([order({ cancelledAt: ago(1) }), order({ displayFinancialStatus: 'REFUNDED' }), order({ email: null })]);
  const s = await w.run();
  assert.equal(w.mail.length, 0);
  assert.deepEqual([...w.rows.values()].map((r) => [r.status, r.reason]), [['skipped', 'cancelled'], ['skipped', 'refunded'], ['skipped', 'no email']]);
});

test('day 27 waits, day 28 and 44 send, day 46 is dropped and logged; the last of two shipments counts; a half-shipped order waits', async () => {
  const orders = [shipped(27), shipped(28), shipped(44), shipped(46), order({ fulfillments: [{ createdAt: ago(40) }, { createdAt: ago(10) }] }), order({ displayFulfillmentStatus: 'PARTIALLY_FULFILLED' })];
  const w = world(orders);
  const s = await w.run();
  assert.deepEqual(s.sent, [orders[1].name, orders[2].name]);
  assert.deepEqual(s.skipped, [`${orders[3].name} (too late)`]);
});

test('two orders of one customer: one each; a second run sends nothing', async () => {
  const w = world([order(), order()]);
  assert.equal((await w.run()).sent.length, 2);
  assert.equal((await w.run()).sent.length, 0);
  assert.equal(w.mail.length, 2);
});

test('a failed send is logged without the address, Jerry is told, and it is not sent again', async () => {
  const w = world([order()], { fail: true });
  assert.equal((await w.run()).failed.length, 1);
  const row = [...w.rows.values()][0];
  assert.equal(row.status, 'failed');
  assert.equal(row.reason.includes('@'), false);
  assert.deepEqual(w.mail.map((m) => m.to), ['builder@example.com']);
  assert.equal((await w.run()).failed.length, 0);
});

test('without the log table nothing is sent to customers', async () => {
  const w = world([order()], { noTable: true });
  await assert.rejects(w.run(), /Supabase/);
  assert.deepEqual(w.mail.map((m) => m.to), ['builder@example.com']);
});

test('off does nothing; dry run and "on" without a go-live date send only the list to Jerry and write nothing', async () => {
  assert.deepEqual(['', 'off', 'on', 'dry-run', 'yes'].map((v) => modeOf({ HUB_CARE_EMAIL: v })), ['off', 'off', 'dry-run', 'dry-run', 'dry-run']);
  const w = world([order()]);
  await w.run({ HUB_CARE_EMAIL: '' });
  assert.deepEqual([w.calls.length, w.mail.length], [0, 0]);
  for (const env of [{ HUB_CARE_EMAIL: 'dry-run' }, { HUB_CARE_GO_LIVE: '' }]) assert.equal((await w.run(env)).wouldSend.length, 1);
  assert.equal((await w.run({}, { askedDryRun: true })).mode, 'dry-run');
  assert.equal(w.rows.size, 0);
  assert.ok(w.mail.every((m) => m.to === 'builder@example.com' && m.report.subject === 'Hub care dry run: would send 1'));
});

test('test mode sends one sample to Jerry and reads no orders', async () => {
  const w = world([order()]);
  await w.run({ HUB_CARE_EMAIL: 'test' });
  assert.deepEqual(w.mail.map((m) => [m.to, m.report.subject]), [['builder@example.com', '[SAMPLE] A quick tip for your Chris King rear hub']]);
  assert.equal(w.calls.length, 0);
});

test('no backfill: shipped before go-live gets nothing and no log row', async () => {
  const w = world([shipped(30)]);
  const s = await w.run({ HUB_CARE_GO_LIVE: '2027-02-20' });
  assert.deepEqual([s.sent, s.skipped, w.rows.size], [[], [], 0]);
});

test('a second maker is one line in the list', () => {
  const rules = [...HUB_CARE_RULES, { id: 'other', maker: 'Onyx', position: 'rear', models: ['Vesper'], delayDays: 28, textId: 'chris-king-rear' }];
  const o = (t) => order({ lineItems: { nodes: [line(t)] } });
  assert.equal(ruleForOrder(o('Onyx Vesper Rear Hub - 6-Bolt'), rules).id, 'other');
  assert.equal(ruleForOrder(o('Onyx Classic Rear Hub - 6-Bolt'), rules), null);
});

test('slip block: the care line is last for a Chris King rear hub, custom and preconfigured, not for front only or own hub', () => {
  const wheel = { calculationSuccessful: true, crossPattern: 2, inputs: { rim: 'Rim A' }, inventory: { left: { length: 280 }, right: { length: 282 } } };
  const block = (recipe, pre) => slipBlock({ recipe: { buildType: 'Wheel Set', ...recipe }, report: { front: wheel, rear: wheel }, preconfigured: pre });
  const LINE = 'Chris King rear hub: please re-check the bearing adjustment after your first 10 to 20 hours of riding (T10 or 2.5 mm hex key, 1.1 Nm).';
  for (const pre of [null, 'Some Wheelset']) assert.ok(block(build(), pre).endsWith(`\n\n${LINE}\nCUSTOMER SLIP END`));
  assert.equal(block(build('DT Swiss 350 Rear Hub')).includes(LINE), false);
  assert.equal(block(build(CK, { buildType: 'Front' })).includes(LINE), false);
  const own = build(); own.components.rearHub.supplied = true;
  assert.equal(block(own).includes(LINE), false);
});

test('the endpoint refuses without the secret and any method but GET', async () => {
  const call = async (method, auth) => { let code; const res = { setHeader() {}, status(c) { code = c; return this; }, json() {}, end() {} }; await handler({ method, headers: { authorization: auth }, url: '/' }, res); return code; };
  process.env.CRON_SECRET = 's';
  assert.equal(await call('GET', 'Bearer no'), 401);
  assert.equal(await call('POST', 'Bearer s'), 405);
  delete process.env.CRON_SECRET;
});

test('BMX rear hub: no email and no slip line, alone or in a wheel; the other six still do; with a listed hub too, one email', async () => {
  const BMX = 'Chris King BMX Rear Hub - 6-Bolt';
  const OTHERS = ['R45D Rear Hub - Centerlock', 'R45 Rear Hub - 10x130mm QR', 'Boost Rear Hub - Centerlock', 'Boost Rear Hub - 6-Bolt', 'Superboost Rear Hub - Centerlock', 'Superboost Rear Hub - 6-Bolt'].map((t) => `Chris King ${t}`);
  const none = world([order({ lineItems: { nodes: [line(BMX)] } }), order({ lineItems: { nodes: [line('LoamLabs Custom Wheel Build', build(BMX))] } })]);
  assert.deepEqual([(await none.run()).sent, none.mail.length, none.rows.size], [[], 0, 0]);
  const six = world(OTHERS.map((t) => order({ lineItems: { nodes: [line(t)] } })));
  assert.equal((await six.run()).sent.length, 6);
  const both = world([order({ lineItems: { nodes: [line(BMX), line(CK)] } })]);
  assert.equal((await both.run()).sent.length, 1);
  assert.equal(both.mail.length, 1);
  const wheel = { calculationSuccessful: true, crossPattern: 2, inputs: { rim: 'Rim A' }, inventory: { left: { length: 180 }, right: { length: 182 } } };
  const block = (hub) => slipBlock({ recipe: { ...build(hub), buildType: 'Rear' }, report: { rear: wheel } });
  assert.equal(block(BMX).includes('bearing adjustment'), false);
  for (const t of OTHERS) assert.ok(block(t).includes('bearing adjustment'), t);
});
