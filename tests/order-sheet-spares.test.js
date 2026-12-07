// SYSTEM-SPARES on the RECALCULATED order sheet (Dec 7): its I9 order list carries the customer's spare spokes exactly as the email's list does; without spares nothing changes.
// Shopify is a fake fetch that answers the sheet's two read queries; nothing touches a real store.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildOrderSheet } from '../_lib/order-sheet.js';
import { sheetForOrder, ORDER_QUERY } from '../_lib/order-sheet-api.js';
import { buildSystemReport } from '../_lib/system-report.js';
import { findSystemBuildRecipe } from '../_lib/system-build.js';
import { order1466, sparesLine, withSpares, SPARES_PRODUCT_ID } from './helpers/spares-order.mjs';

const AT = '2026-11-12T12:00:00.000Z';
const quietly = (fn) => { const l = console.log, w = console.warn; console.log = () => {}; console.warn = () => {}; const done = () => { console.log = l; console.warn = w; }; try { const r = fn(); if (r && typeof r.then === 'function') return r.finally(done); done(); return r; } catch (e) { done(); throw e; } };
const withEnv = async (extra, fn) => { const keys = ['SYSTEM_SPARES', 'SYSTEM_SPARES_PRODUCT_ID']; const old = keys.map((k) => process.env[k]); keys.forEach((k) => delete process.env[k]); Object.assign(process.env, extra); try { return await fn(); } finally { keys.forEach((k, i) => { if (old[i] === undefined) delete process.env[k]; else process.env[k] = old[i]; }); } };
const ON = { SYSTEM_SPARES_PRODUCT_ID: SPARES_PRODUCT_ID };
const spared = () => withSpares([sparesLine({ wheel: 'Front', color: 'Black', qty: 3 }), sparesLine({ wheel: 'Rear', color: 'Red', qty: 2 })]);
const emailReport = (o) => quietly(() => buildSystemReport({ recipe: findSystemBuildRecipe(o).recipe, orderData: o, renderPng: async () => Buffer.from('P') }));

// the order as the Admin API answers ORDER_QUERY (product id per line, as the query now asks for it)
const nodeOf = (o) => ({ id: `gid://shopify/Order/${o.id || 1}`, name: `#${o.order_number}`, legacyResourceId: String(o.id || 1), createdAt: AT, cancelledAt: null,
  lineItems: { nodes: o.line_items.map((li) => ({ id: `gid://shopify/LineItem/${li.id}`, title: li.title, name: li.name || li.title, variantTitle: li.variant_title || '', quantity: li.quantity, sku: li.sku || '', product: li.product_id != null ? { legacyResourceId: String(li.product_id) } : null, variant: li.variant_id != null ? { legacyResourceId: String(li.variant_id) } : null, customAttributes: (li.properties || []).map((p) => ({ key: p.name, value: String(p.value) })) })) } });
const fakeShopify = (o, seen) => async (url, init) => {
  const body = JSON.parse(init.body); seen.push(body.query);
  const json = (data) => ({ ok: true, status: 200, json: async () => ({ data }) });
  return body.query === ORDER_QUERY ? json({ orders: { nodes: [nodeOf(o)] } }) : json({ nodes: [] });
};
const recalculated = async (o, seen = []) => (await quietly(() => sheetForOrder(String(o.order_number), { fetchImpl: fakeShopify(o, seen), domain: 'test.myshopify.com', token: 't', now: () => AT }))).sheet;

test('the order query asks for the product id of each line (read only, no customer field)', () => {
  assert.match(ORDER_QUERY, /product \{ legacyResourceId \}/);
  assert.equal(/mutation|email|phone|address|customer\b|note\b/i.test(ORDER_QUERY.replace(/customAttributes/g, '')), false);
});

test('a recalculated sheet (through the endpoint path) for an order with spares carries the SAME I9 list as the email: text, cart link, sections, customerSpares per row', async () => {
  await withEnv(ON, async () => {
    const o = spared();
    const email = (await emailReport(o)).i9OrderList;
    const sheet = await recalculated(o);
    assert.equal(sheet.orderListStatus, 'present');
    assert.equal(sheet.orderList.text, email.text); assert.equal(sheet.orderList.cartLink, email.linkUrl); assert.equal(sheet.orderList.cartLinkAdds, email.linkAdds); assert.equal(sheet.orderList.orderByEmailText, email.thomasText);
    assert.deepEqual(sheet.orderList.sections, JSON.parse(JSON.stringify(email.sections)));
    assert.ok(sheet.orderList.text.includes('Black 7 +1 spare +2 customer spares = 10'));
    assert.equal(sheet.orderList.sections.dealerSpokes.cartLink.totals.customerSpares, 2);
    const rows = [...sheet.orderList.sections.dealerSpokes.sides, ...sheet.orderList.sections.orderByEmail.sides].flatMap((s) => s.entries.filter((e) => e.customerSpares).map((e) => `${s.position} ${s.side} ${e.color} ${e.customerSpares}`)).sort();
    assert.deepEqual(rows, ['front drive Black 1', 'front rotor Black 2', 'rear drive Red 1', 'rear rotor Red 1']);
  });
});

test('spares are added only when the app would add them in the email: switch off or product id not set leaves the list without them (and equal to the email)', async () => {
  for (const env of [{ ...ON, SYSTEM_SPARES: 'off' }, {}]) {
    await withEnv(env, async () => {
      const o = spared();
      const sheet = await recalculated(o);
      assert.equal(sheet.orderList.text, (await emailReport(o)).i9OrderList.text);
      assert.equal(sheet.orderList.text.includes('customer spare'), false);
    });
  }
});

test('no spares lines: the recalculated sheet is byte for byte the same whether or not the spares settings are there', async () => {
  const plain = order1466();
  const without = await withEnv({}, () => recalculated(plain));
  const withSettings = await withEnv(ON, () => recalculated(plain));
  assert.equal(JSON.stringify(withSettings), JSON.stringify(without));
  assert.equal(JSON.stringify(without).includes('customerSpares'), false);
});

test('the saved path is unchanged: with the email report passed in, the list is the report\'s own list', async () => {
  await withEnv(ON, async () => {
    const o = spared();
    const report = await emailReport(o);
    const marked = { ...report, i9OrderList: { ...report.i9OrderList, text: 'THE EMAIL OWN TEXT' } };
    const sheet = quietly(() => buildOrderSheet({ orderData: o, calculatedAt: AT, mode: 'as-sent', systemReport: marked }));
    assert.equal(sheet.orderList.text, 'THE EMAIL OWN TEXT');
  });
});
