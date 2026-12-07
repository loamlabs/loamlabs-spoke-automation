// SYSTEM-SPOKE-STOCK + SPOKE-STOCK-ALERTS (Dec 6): System spokes are deducted per model, length and color from the "Industry Nine SYSTEM Spokes" product (log mode by default),
// and every spoke deduction can put an "Order these spokes" section into that order's report email. Saved orders and fake stores only; nothing touches a real store.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runWebhook, createMock, loadMockShopify } from './helpers/webhook-harness.mjs';
import { preconfiguredOrder, preconfiguredMock, preconfiguredBuild, preconfiguredMetafields, PRE } from './helpers/preconfigured-order.mjs';
import { makeStore, fullStock } from './helpers/system-stock-store.mjs';
import { systemStockMode, lengthLabel, planSystemDeduction, runSystemStock, restockSystemOrder, resetSystemStockClaims, systemStockHtml, DEDUCTED_TAG, RESTOCKED_TAG } from '../_lib/system-stock.js';
import { makeAlert, triggerFor, addStockAlertSection, alertLine, computeStockAlerts, DEFAULT_ALERT_TRIGGER } from '../_lib/stock-alerts.js';
import { buildSystemReport } from '../_lib/system-report.js';
import { findSystemBuildRecipe } from '../_lib/system-build.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const INDEX = path.resolve(here, '..', 'api', 'index.js');
const order1466 = () => JSON.parse(fs.readFileSync(path.join(here, 'fixtures', 'order-1466.json'), 'utf8'));
const quiet = async (fn) => { const l = console.log; console.log = () => {}; try { return await fn(); } finally { console.log = l; } };
const report1466 = async () => { const o = order1466(); return { order: o, report: await quiet(() => buildSystemReport({ recipe: findSystemBuildRecipe(o).recipe, orderData: o, renderPng: async () => Buffer.from('P') })) }; };
const LABELS = ['305mm', '307mm', '284mm', '282mm'];
const stock1466 = (quantity = 20, extra = {}) => ['Black', 'Bronze'].flatMap((color) => LABELS.map((length) => ({ color, length, quantity, ...extra })));
const silent = () => {};
const run = async (store, mode, rep, extra = {}) => { resetSystemStockClaims(); return runSystemStock({ order: rep.order, wheels: rep.report.wheels, lengthsByPos: rep.report.lengths, gql: store.gql, mode, locationId: '77777', log: silent, ...extra }); };

/* ------------------------------------------------------------------ labels, mode, plan */

test('the switch: unset or unknown = log, "off" and "on" (any case, spaces) are themselves', () => {
  assert.equal(systemStockMode({}), 'log'); assert.equal(systemStockMode({ SYSTEM_SPOKE_STOCK: 'banana' }), 'log'); assert.equal(systemStockMode({ SYSTEM_SPOKE_STOCK: '' }), 'log');
  assert.equal(systemStockMode({ SYSTEM_SPOKE_STOCK: 'off' }), 'off'); assert.equal(systemStockMode({ SYSTEM_SPOKE_STOCK: ' ON ' }), 'on'); assert.equal(systemStockMode({ SYSTEM_SPOKE_STOCK: 'log' }), 'log');
});

test('Length labels carry the model: Standard "282mm", DH Gauge "278mm DH", Straight Gauge "270mm SG" and "296.5mm SG"; unknown model or length gives none', () => {
  assert.equal(lengthLabel('Standard', 282), '282mm'); assert.equal(lengthLabel('DH Gauge', 278), '278mm DH'); assert.equal(lengthLabel('Straight Gauge', 270), '270mm SG');
  assert.equal(lengthLabel('Straight Gauge', 296.5), '296.5mm SG'); assert.equal(lengthLabel('Standard', '305'), '305mm');
  assert.equal(lengthLabel('Mystery', 282), null); assert.equal(lengthLabel('Standard', null), null); assert.equal(lengthLabel('Standard', 0), null);
});

const W = (position, rotor, drive) => ({ position, label: position === 'front' ? 'Front' : 'Rear', counts: { rotor, drive } });
test('plan: two models on one wheel give two variants; colors on a side are separate; the same color + label from two sides is ONE deduction', () => {
  const wheels = [W('rear', [{ color: 'Black', n: 8 }], [{ color: 'Black', n: 8 }])];
  const two = planSystemDeduction(wheels, { rear: { modelPick: { left: { model: 'Straight Gauge', target: 295 }, right: { model: 'Standard', target: 300 } } } });
  assert.deepEqual(two.groups.map((g) => [g.color, g.label, g.count]), [['Black', '295mm SG', 8], ['Black', '300mm', 8]]);
  const same = planSystemDeduction([W('front', [{ color: 'Black', n: 7 }], [{ color: 'Black', n: 7 }])], { front: { modelPick: { left: { model: 'Standard', target: 300 }, right: { model: 'Standard', target: 300 } } } });
  assert.deepEqual(same.groups.map((g) => [g.color, g.label, g.count, g.sides.length]), [['Black', '300mm', 14, 2]]);
  const mixed = planSystemDeduction([W('rear', [{ color: 'Black', n: 5 }, { color: 'Red', n: 3 }], [])], { rear: { modelPick: { left: { model: 'DH Gauge', target: 278 }, right: null } } });
  assert.deepEqual(mixed.groups.map((g) => [g.color, g.label, g.count]), [['Black', '278mm DH', 5], ['Red', '278mm DH', 3]]);
});

test('plan: a side with no stocked length or no computed length takes nothing and says so in one line', () => {
  const wheels = [W('rear', [{ color: 'Black', n: 8 }], [{ color: 'Black', n: 8 }]), W('front', [{ color: 'Black', n: 7 }], [{ color: 'Black', n: 7 }])];
  const p = planSystemDeduction(wheels, { rear: { modelPick: { left: { model: null, noStock: true, target: 293 }, right: { model: 'Standard', target: 300 } } }, front: null });
  assert.deepEqual(p.groups.map((g) => g.label), ['300mm']);
  assert.deepEqual(p.lines, ['Rear rotor side: nothing to deduct, no stocked length (293 mm)', 'Front rotor side: nothing to deduct, the spoke length was not computed', 'Front drive side: nothing to deduct, the spoke length was not computed']);
  assert.doesNotThrow(() => planSystemDeduction(undefined, undefined)); assert.deepEqual(planSystemDeduction(null, null), { groups: [], lines: [] });
});

/* ------------------------------------------------------------------ log mode and the #1466 replay */

test('LOG mode: nothing is written (no adjustment, no tag, no record); the table says "would take" with before and after', async () => {
  const rep = await report1466(), store = makeStore({ variants: stock1466(20) });
  const r = await run(store, 'log', rep);
  assert.equal(store.calls.adjust.length, 0); assert.equal(store.calls.tags.length, 0); assert.equal(store.calls.records.length, 0); assert.equal(store.calls.notes.length, 0);
  assert.ok(r.table.length === 8 && r.table.every((t) => t.status === 'would take'));
  assert.equal(store.qty('Black', '305mm'), 20, 'stock unchanged');
  assert.ok(r.alerts.length === 0);
  assert.match(systemStockHtml(r), /log only: nothing was deducted/);
});

test('order #1466 replayed in log mode: would take 7 + 7 of 305mm and 307mm (front) and 8 + 8 of 284mm and 282mm (rear), Black and Bronze, all Standard labels', async () => {
  const rep = await report1466(), store = makeStore({ variants: stock1466(20) });
  const r = await run(store, 'log', rep);
  const rows = r.table.map((t) => `${t.color} ${t.label} ${t.count} (${t.before} -> ${t.after})`).sort();
  assert.deepEqual(rows, [
    'Black 282mm 8 (20 -> 12)', 'Black 284mm 8 (20 -> 12)', 'Black 305mm 7 (20 -> 13)', 'Black 307mm 7 (20 -> 13)',
    'Bronze 282mm 8 (20 -> 12)', 'Bronze 284mm 8 (20 -> 12)', 'Bronze 305mm 7 (20 -> 13)', 'Bronze 307mm 7 (20 -> 13)'
  ]);
  assert.ok(r.table.every((t) => t.model === 'Standard' && !/DH|SG/.test(t.label)));
  assert.equal(r.lines.length, 0);
});

test('a variant that does not exist in the store: "No stock variant for <Color> <label>", the others go on, nothing throws', async () => {
  const rep = await report1466(); const variants = stock1466(20).filter((v) => !(v.color === 'Bronze' && v.length === '307mm'));
  const store = makeStore({ variants }); const r = await run(store, 'on', rep);
  assert.deepEqual(r.lines, ['No stock variant for Bronze 307mm']);
  assert.equal(r.table.find((t) => t.color === 'Bronze' && t.label === '307mm').status, 'no variant');
  assert.equal(store.calls.adjust.length, 7); assert.equal(store.qty('Black', '307mm'), 13);
  const none = await run(makeStore({ variants: [] }), 'log', rep); assert.equal(none.lines.length, 8); assert.ok(none.lines.every((l) => /^No stock variant for /.test(l)));
});

test('the old "Color / -" variants are never read or deducted (only "Color x <label>" is searched)', async () => {
  const rep = await report1466(); const store = makeStore({ variants: [...stock1466(20), { color: 'Black', length: '-', quantity: 50 }] });
  await run(store, 'on', rep);
  assert.equal(store.qty('Black', '-'), 50); assert.ok(store.calls.reads.every((q) => !/"-"/.test(q)));
});

test('a side with no stocked length (no model sells it) takes nothing and says so; the other side is still taken', async () => {
  const wheels = [W('rear', [{ color: 'Black', n: 8 }], [{ color: 'Black', n: 8 }])];
  const store = makeStore({ variants: fullStock(['300mm']) }); resetSystemStockClaims();
  const r = await runSystemStock({ order: { admin_graphql_api_id: 'gid://shopify/Order/1', order_number: 1 }, wheels, lengthsByPos: { rear: { modelPick: { left: { model: null, noStock: true, target: 293 }, right: { model: 'Standard', target: 300 } } } }, gql: store.gql, mode: 'on', locationId: '77777', log: silent });
  assert.deepEqual(r.lines, ['Rear rotor side: nothing to deduct, no stocked length (293 mm)']); assert.equal(store.calls.adjust.length, 1); assert.equal(store.calls.adjust[0].delta, -8);
});

/* ------------------------------------------------------------------ on mode */

test('ON mode: every group is taken with a negative delta from the right variant at the right location; the tag goes on BEFORE the first adjustment; what was taken is kept on the order', async () => {
  const rep = await report1466(), store = makeStore({ variants: stock1466(20) });
  const order = [];
  const gql = async (q, v) => { if (q.includes('systemStockTag(')) order.push('tag'); if (q.includes('inventoryAdjustQuantities')) order.push('adjust'); return store.gql(q, v); };
  resetSystemStockClaims(); const r = await runSystemStock({ order: rep.order, wheels: rep.report.wheels, lengthsByPos: rep.report.lengths, gql, mode: 'on', locationId: '77777', log: silent });
  assert.equal(order[0], 'tag'); assert.equal(order.filter((x) => x === 'adjust').length, 8);
  assert.deepEqual(store.calls.tags[0].tags, [DEDUCTED_TAG]);
  assert.deepEqual(store.calls.adjust.map((a) => a.delta).sort((a, b) => a - b), [-8, -8, -8, -8, -7, -7, -7, -7]);
  assert.ok(store.calls.adjust.every((a) => a.location === 'gid://shopify/Location/77777' && a.order === rep.order.admin_graphql_api_id));
  assert.equal(store.qty('Black', '282mm'), 12); assert.equal(store.qty('Bronze', '305mm'), 13);
  assert.equal(r.table.every((t) => t.status === 'took'), true);
  const kept = JSON.parse(store.calls.records[0].value); assert.equal(kept.items.length, 8); assert.equal(store.calls.records[0].key, 'system_spoke_stock');
});

test('duplicate delivery in ON mode: a second run on the same instance (claim) and on another instance (order tag) takes nothing more', async () => {
  const rep = await report1466(), store = makeStore({ variants: stock1466(20) });
  await run(store, 'on', rep); assert.equal(store.calls.adjust.length, 8);
  const sameInstance = await runSystemStock({ order: rep.order, wheels: rep.report.wheels, lengthsByPos: rep.report.lengths, gql: store.gql, mode: 'on', locationId: '77777', log: silent });
  assert.equal(sameInstance.skipped, 'duplicate (claim)');
  const otherInstance = await run(store, 'on', rep); // claims reset = a cold instance
  assert.equal(otherInstance.skipped, 'duplicate (tag)'); assert.equal(store.calls.adjust.length, 8); assert.equal(store.qty('Black', '305mm'), 13);
});

test('two models on one wheel in ON mode: both variants are taken', async () => {
  const wheels = [W('rear', [{ color: 'Black', n: 8 }], [{ color: 'Black', n: 8 }])];
  const store = makeStore({ variants: [{ color: 'Black', length: '295mm SG', quantity: 30 }, { color: 'Black', length: '300mm', quantity: 30 }] }); resetSystemStockClaims();
  const r = await runSystemStock({ order: { admin_graphql_api_id: 'gid://shopify/Order/2', order_number: 2 }, wheels, lengthsByPos: { rear: { modelPick: { left: { model: 'Straight Gauge', target: 295 }, right: { model: 'Standard', target: 300 } } } }, gql: store.gql, mode: 'on', locationId: '77777', log: silent });
  assert.equal(store.qty('Black', '295mm SG'), 22); assert.equal(store.qty('Black', '300mm'), 22); assert.deepEqual(r.table.map((t) => t.status), ['took', 'took']);
});

test('a refused adjustment is reported as FAILED with "take them off by hand"; it is not recorded for a cancel, raises no alert and nothing throws', async () => {
  const rep = await report1466(), store = makeStore({ variants: stock1466(2), failAdjust: true });
  const r = await run(store, 'on', rep);
  assert.ok(r.lines.length === 8 && r.lines.every((l) => /FAILED: \d+ x .* were NOT taken \(simulated refusal\)\. Take them off by hand\./.test(l)));
  assert.equal(r.alerts.length, 0); assert.equal(store.calls.records.length, 0); assert.equal(store.qty('Black', '305mm'), 2);
});

test('the store cannot be read: a line per variant, no adjustment, no exception', async () => {
  const rep = await report1466(), store = makeStore({ variants: stock1466(20), failRead: true });
  const r = await run(store, 'on', rep);
  assert.equal(store.calls.adjust.length, 0); assert.equal(r.lines.length, 8); assert.match(r.lines[0], /could not read/);
});

test('a record that cannot be saved is reported (the cancel would need a hand fix); the deduction itself stays done', async () => {
  const rep = await report1466(), store = makeStore({ variants: stock1466(20), failRecord: true });
  const r = await run(store, 'on', rep);
  assert.equal(store.calls.adjust.length, 8); assert.ok(r.lines.some((l) => /could not be saved on the order/.test(l)));
});

test('mode off does nothing at all; a missing order id in ON mode takes nothing', async () => {
  const rep = await report1466(), store = makeStore({ variants: stock1466(20) });
  assert.equal((await run(store, 'off', rep)).skipped, 'off'); assert.equal(store.calls.reads.length, 0);
  resetSystemStockClaims(); const r = await runSystemStock({ order: {}, wheels: rep.report.wheels, lengthsByPos: rep.report.lengths, gql: store.gql, mode: 'on', locationId: '77777', log: silent });
  assert.equal(store.calls.adjust.length, 0); assert.ok(r.lines[0].includes('order id is missing'));
});

/* ------------------------------------------------------------------ cancellation */

test('cancelled order that took spokes in ON mode: exactly those spokes are put back, once; a second cancel changes nothing', async () => {
  const rep = await report1466(), store = makeStore({ variants: stock1466(20) });
  await run(store, 'on', rep);
  resetSystemStockClaims();
  const c = await restockSystemOrder({ order: rep.order, gql: store.gql, mode: 'on', locationId: '77777', log: silent });
  assert.equal(c.restocked.length, 8); assert.equal(store.qty('Black', '305mm'), 20); assert.equal(store.qty('Bronze', '282mm'), 20);
  assert.ok(store.state.tags[rep.order.admin_graphql_api_id].includes(RESTOCKED_TAG));
  assert.match(store.state.notes[rep.order.admin_graphql_api_id], /SYSTEM SPOKE STOCK RESTOCK: 7 x 305mm \(Black\) put back/);
  resetSystemStockClaims(); const again = await restockSystemOrder({ order: rep.order, gql: store.gql, mode: 'on', locationId: '77777', log: silent });
  assert.equal(again.skipped, 'already restocked'); assert.equal(store.calls.adjust.length, 16);
});

test('cancelled order made in LOG mode (no tag): nothing to put back, nothing written; the switch off does nothing; a missing record gets a hand-fix line', async () => {
  const rep = await report1466(), store = makeStore({ variants: stock1466(20) });
  await run(store, 'log', rep); resetSystemStockClaims();
  const c = await restockSystemOrder({ order: rep.order, gql: store.gql, mode: 'log', locationId: '77777', log: silent });
  assert.equal(c.skipped, 'never deducted'); assert.equal(store.calls.adjust.length, 0); assert.equal(store.calls.tags.length, 0);
  assert.equal((await restockSystemOrder({ order: rep.order, gql: store.gql, mode: 'off', locationId: '77777', log: silent })).skipped, 'off');
  const lost = makeStore({ variants: stock1466(20), tags: { [rep.order.admin_graphql_api_id]: [DEDUCTED_TAG] } }); resetSystemStockClaims();
  const l = await restockSystemOrder({ order: rep.order, gql: lost.gql, mode: 'on', locationId: '77777', log: silent });
  assert.ok(l.lines[0].includes('could not be read. Put the spokes back by hand')); assert.equal(lost.calls.adjust.length, 0);
});

/* ------------------------------------------------------------------ alerts (pure) */

test('alert trigger: the variant threshold when it is a whole number, otherwise 5; monitoring "false" switches the variant off', () => {
  assert.deepEqual(triggerFor('12', null), { trigger: 12, monitoringOff: false, usedDefault: false });
  for (const bad of [null, undefined, '', 'abc', '-3', '2.5']) assert.deepEqual(triggerFor(bad, null), { trigger: DEFAULT_ALERT_TRIGGER, monitoringOff: false, usedDefault: true });
  assert.equal(DEFAULT_ALERT_TRIGGER, 5); assert.equal(triggerFor('9', ' FALSE ').monitoringOff, true); assert.equal(triggerFor('9', 'true').monitoringOff, false); assert.equal(triggerFor('9', 'yes').monitoringOff, false);
});

test('alert: explicit threshold, default of 5, already under before the order, short by N when negative, monitoring false, exactly at the trigger is not under', () => {
  const base = { product: 'Industry Nine SYSTEM Spokes', color: 'Black', label: '282mm' };
  const a = makeAlert({ ...base, before: 40, after: 32, thresholdValue: '36' }); assert.equal(a.trigger, 36); assert.match(alertLine(a), /^Industry Nine SYSTEM Spokes, Black, 282mm: 40 before, 32 after, trigger 36$/);
  const d = makeAlert({ ...base, before: 10, after: 2 }); assert.equal(d.trigger, 5); assert.equal(d.usedDefault, true);
  const under = makeAlert({ ...base, before: 3, after: -5 }); assert.equal(under.short, 5); assert.match(alertLine(under), /3 before, -5 after, short by 5, trigger 5$/);
  assert.equal(makeAlert({ ...base, before: 20, after: 2, monitoringValue: 'false' }), null);
  assert.equal(makeAlert({ ...base, before: 20, after: 5 }), null, 'at the trigger is not under it');
  assert.equal(makeAlert({ ...base, before: 20, after: 4 }).after, 4);
  assert.match(alertLine(makeAlert({ ...base, before: 10, after: 2, notDeducted: true })), /\(not deducted yet\)$/);
  assert.equal(makeAlert({ ...base, before: NaN, after: 2 }), null);
});

test('the email section: its own block with the heading "Order these spokes", at the top of the container; no alerts leave the html alone; text is escaped; no prices', () => {
  const html = '<html><div class="container"><h1>Report</h1></div></html>';
  assert.equal(addStockAlertSection(html, []), html); assert.equal(addStockAlertSection(html, undefined), html);
  const out = addStockAlertSection(html, [makeAlert({ product: 'A <b>', color: 'Black', label: '282mm', before: 10, after: 2 })]);
  assert.ok(out.indexOf('Order these spokes') > out.indexOf('<div class="container">') && out.indexOf('Order these spokes') < out.indexOf('<h1>Report</h1>'));
  assert.ok(out.includes('A &lt;b&gt;') && !out.includes('<b>')); assert.equal(/\$|discount|cheap|best/i.test(out), false);
});

/* ------------------------------------------------------------------ alerts in the System step */

test('System step alerts: default of 5, explicit threshold, already under, monitoring false; LOG lines say "(not deducted yet)", ON lines do not', async () => {
  const rep = await report1466();
  const variants = [
    { color: 'Black', length: '305mm', quantity: 10 },                     // 10 - 7 = 3: under the default 5
    { color: 'Bronze', length: '305mm', quantity: 30, threshold: 25 },     // 30 - 7 = 23: under its own 25
    { color: 'Black', length: '307mm', quantity: 4 },                      // already under (4), goes to -3
    { color: 'Bronze', length: '307mm', quantity: 6, monitoring: false },  // would be under (-1) but monitoring is off
    { color: 'Black', length: '284mm', quantity: 13 },                     // 13 - 8 = 5: at the trigger, no alert
    { color: 'Bronze', length: '284mm', quantity: 30 }, { color: 'Black', length: '282mm', quantity: 30 }, { color: 'Bronze', length: '282mm', quantity: 30 }
  ];
  const log = await run(makeStore({ variants }), 'log', rep);
  assert.deepEqual(log.alerts.map(alertLine).sort(), [
    'Industry Nine SYSTEM Spokes, Black, 305mm: 10 before, 3 after, trigger 5 (not deducted yet)',
    'Industry Nine SYSTEM Spokes, Black, 307mm: 4 before, -3 after, short by 3, trigger 5 (not deducted yet)',
    'Industry Nine SYSTEM Spokes, Bronze, 305mm: 30 before, 23 after, trigger 25 (not deducted yet)'
  ]);
  const on = await run(makeStore({ variants }), 'on', rep);
  assert.ok(on.alerts.length === 3 && on.alerts.every((a) => !a.notDeducted) && !alertLine(on.alerts[0]).includes('not deducted yet'));
});

/* ------------------------------------------------------------------ the whole webhook */

const withStock = (variants, extra = {}) => (resetSystemStockClaims(), createMock({ ...loadMockShopify(), systemStock: { variants: variants.map((v, i) => ({ id: `gid://shopify/ProductVariant/${7000 + i}`, itemId: `gid://shopify/InventoryItem/${7000 + i}`, ...v })) }, ...extra }));

test('webhook, default (log): #1466 writes no inventory, no tag, no record; the builder email has the "would take" table and "(not deducted yet)" alert lines; the note has none of it; 200', async () => {
  const mock = withStock(stock1466(6));
  const r = await runWebhook(INDEX, 'orders/create', order1466(), { mock });
  assert.equal(r.status, 200); assert.equal(r.inventoryAdjustments.length, 0); assert.equal(r.tagAdds.length, 0); assert.equal(r.records.length, 0);
  const html = r.restEmails[0].html;
  assert.ok(html.includes('System spoke stock (log only: nothing was deducted)') && html.includes('would take: 7 from Black / 305mm (before 6, after -1)'));
  assert.ok(html.includes('Order these spokes') && html.includes('short by 1') && html.includes('(not deducted yet)'));
  assert.equal(/Order these spokes|would take|stock/i.test(r.note), false, 'the order note is not changed by the stock step');
  assert.equal(r.notes.length, 1);
});

test('webhook, ON: #1466 takes 8 groups after the note is written, tags the order, saves the record; the email says what was taken; one internal email; the answer does not wait', async () => {
  const mock = withStock(stock1466(20));
  const r = await runWebhook(INDEX, 'orders/create', order1466(), { mock, env: { SYSTEM_SPOKE_STOCK: 'on' } });
  assert.equal(r.status, 200); assert.equal(r.inventoryAdjustments.length, 8); assert.equal(r.tagAdds.length, 1); assert.equal(r.records.length, 1);
  assert.equal(r.restEmails.length, 1); assert.ok(r.restEmails[0].html.includes('took: 7 from Black / 305mm (before 20, after 13)'));
  assert.equal(r.atReply.inventoryAdjustments, 0, 'the answer to Shopify does not wait for the System stock');
});

test('webhook, ON: the same order delivered twice (cold instance) takes the spokes once; cancel then puts them back', async () => {
  const mock = withStock(stock1466(20)); const o = order1466();
  await runWebhook(INDEX, 'orders/create', o, { mock, env: { SYSTEM_SPOKE_STOCK: 'on' } });
  resetSystemStockClaims(); // a cold instance: only the order tag stops the second delivery
  const second = await runWebhook(INDEX, 'orders/create', o, { mock, env: { SYSTEM_SPOKE_STOCK: 'on' } });
  assert.equal(second.inventoryAdjustments.length, 8, 'still the first 8: nothing more was taken');
  resetSystemStockClaims();
  const cancel = await runWebhook(INDEX, 'orders/cancelled', o, { mock, env: { SYSTEM_SPOKE_STOCK: 'on' } });
  assert.equal(cancel.status, 200); assert.equal(cancel.inventoryAdjustments.length, 16);
  assert.equal(cancel.inventoryAdjustments.slice(8).every((a) => a.changes[0].delta > 0), true);
});

test('webhook, a store with none of the variants: log and ON still finish, the email lists "No stock variant for ...", the order is answered', async () => {
  for (const env of [{}, { SYSTEM_SPOKE_STOCK: 'on' }]) {
    const r = await runWebhook(INDEX, 'orders/create', order1466(), { mock: withStock([]), env });
    assert.equal(r.status, 200); assert.equal(r.restEmails.length, 1); assert.ok(r.restEmails[0].html.includes('No stock variant for Black 305mm')); assert.equal(r.inventoryAdjustments.length, 0);
  }
});

test('webhook, switch off: no stock read at all and no section in the email', async () => {
  const r = await runWebhook(INDEX, 'orders/create', order1466(), { mock: withStock(stock1466(2)), env: { SYSTEM_SPOKE_STOCK: 'off' } });
  assert.equal(r.stockReads.length, 0); assert.equal(/Order these spokes|System spoke stock/.test(r.restEmails[0].html), false);
});

/* ------------------------------------------------------------------ steel (Sapim) alerts, Berd off */

const preRun = (steelStock, { flag } = {}) => {
  const mf = preconfiguredMetafields(); if (flag !== undefined) mf[PRE.spokes] = { ...mf[PRE.spokes], deduct_length_stock: flag };
  return runWebhook(INDEX, 'orders/create', preconfiguredOrder({}), { mock: createMock({ ...preconfiguredMock(mf), steelStock }) });
};
const SECTION = 'Order these spokes';

test('steel path: plenty of stock = no section; the existing deduction is the same as before', async () => {
  const r = await preRun({ '*': { quantity: 100 } });
  assert.equal(r.inventoryAdjustments.length, 4); assert.equal(r.emails[0].html.includes(SECTION), false);
});

test('steel path: default of 5, explicit threshold, already under, monitoring false, each in the same email as the report (no extra email, note unchanged)', async () => {
  const dflt = await preRun({ '*': { quantity: 3 } });
  assert.ok(dflt.emails[0].html.includes(SECTION) && /trigger 5/.test(dflt.emails[0].html)); assert.equal(dflt.emails.length, 1);
  const explicit = await preRun({ '*': { quantity: 20, threshold: 30, product: 'Sapim Race' } });
  assert.ok(explicit.emails[0].html.includes('Sapim Race, ') && /trigger 30/.test(explicit.emails[0].html));
  const under = await preRun({ '*': { quantity: -4 } });
  assert.ok(/short by 4/.test(under.emails[0].html));
  const off = await preRun({ '*': { quantity: 1, monitoring: false } });
  assert.equal(off.emails[0].html.includes(SECTION), false);
  assert.equal(dflt.note.includes(SECTION), false, 'not in the order note');
});

test('steel path: the alert text has product, color, length, before, after, trigger; no price words', async () => {
  const r = await preRun({ '*': { quantity: 3, product: 'Sapim CX-Ray J-Bend' } });
  const m = /<li>(Sapim CX-Ray J-Bend, [^<]*)<\/li>/.exec(r.emails[0].html); assert.ok(m, 'a line is present');
  assert.match(m[1], /^Sapim CX-Ray J-Bend, [A-Za-z ]+, \d+mm: \d+ before, 3 after, trigger 5$/);
  assert.equal(/\$|discount|price/i.test(m[1]), false);
});

test('Berd with "No": no deduction, so no stock read and no alert section', async () => {
  const b = preconfiguredBuild(); for (const k of ['frontSpokes', 'rearSpokes']) b.components[k] = { ...b.components[k], title: 'Berd PolyLight Spokes', vendor: 'Berd', selectedOptions: [{ name: 'Color', value: 'Black Berd' }, { name: 'Length', value: '-' }] };
  const mf = preconfiguredMetafields(); mf[PRE.spokes] = { ...mf[PRE.spokes], deduct_length_stock: 'No' };
  const r = await runWebhook(INDEX, 'orders/create', preconfiguredOrder({ build: b }), { mock: createMock({ ...preconfiguredMock(mf), variantColors: ['Black Berd'], variantLengths: [250, 310], steelStock: { '*': { quantity: 0 } } }) });
  assert.equal(r.inventoryAdjustments.length, 0); assert.equal(r.emails[0].html.includes(SECTION), false);
});

test('computeStockAlerts never throws: a failing read gives a problem text and no alerts', async () => {
  const bad = await computeStockAlerts(async () => { throw new Error('boom'); }, [{ variantId: 'gid://x/1', count: 2, color: 'Black', label: '300mm' }]);
  assert.deepEqual(bad.alerts, []); assert.match(bad.problem, /could not be read \(boom\)/);
  assert.deepEqual(await computeStockAlerts(async () => ({}), []), { alerts: [], problem: null });
  assert.deepEqual((await computeStockAlerts(async () => ({ nodes: [] }), [{ variantId: 'gid://x/1', count: 2, color: 'B', label: '1mm' }])).alerts, []);
  assert.doesNotThrow(() => computeStockAlerts(null, null));
});
