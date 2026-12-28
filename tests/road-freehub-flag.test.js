// ROAD-FREEHUB-FLAG: "ORDER ROAD FREEHUB BODY" in the builder email, its subject and the order sheet, never in the order note. Fake orders and fake stores only.
import './helpers/rims-assessed.mjs'; // DOUBLE-SQUARE
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runWebhook, createMock, loadSample, loadMockShopify } from './helpers/webhook-harness.mjs';
import { preconfiguredOrder, preconfiguredMock } from './helpers/preconfigured-order.mjs';
import { sparesLine, sparesOnly, SPARES_PRODUCT_ID } from './helpers/spares-order.mjs';
import { roadBodyNotices } from '../_lib/order-lines.js';
import { buildOrderSheet } from '../_lib/order-sheet.js';

const INDEX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'api', 'index.js');
const run = (order, mock = createMock(preconfiguredMock()), env) => runWebhook(INDEX, 'orders/create', order, { mock, ...(env ? { env } : {}) });
const XDR = 'XD-R road freehub body (12x148 hub)', HGR = 'HG road freehub body (12x148 hub)';
const body = (title, variant_title, quantity = 1) => ({ id: Math.floor(Math.random() * 1e9), title, name: `${title} - ${variant_title}`, variant_title, quantity, properties: [{ name: '_BuildID', value: '900001' }] });
const DT = 'ORDER ROAD FREEHUB BODY: DT Swiss XD-R (DT Swiss Ratchet EXP Freehub).';
const withBody = (o, ...lines) => { o.line_items.push(...lines); return o; };
const html = (r) => r.emails.map((e) => e.html).join('\n');

test('helper: type and maker; rear bodies only come from 12x148 lines; counts add up; odd titles print in full', () => {
  assert.deepEqual(roadBodyNotices({ line_items: [body('DT Swiss Ratchet EXP Freehub', XDR)] }), [DT]);
  assert.deepEqual(roadBodyNotices({ line_items: [body('DT Swiss Ratchet Freehub', HGR), body('Onyx Freehub', XDR, 2), body('Onyx Freehub', XDR)] }),
    ['ORDER ROAD FREEHUB BODY: DT Swiss HG-R (DT Swiss Ratchet Freehub).', 'ORDER ROAD FREEHUB BODY: Onyx XD-R x3 (Onyx Freehub).']);
  assert.deepEqual(roadBodyNotices({ line_items: [body('Some Body Kit', XDR)] }), [`ORDER ROAD FREEHUB BODY: Some Body Kit - ${XDR}.`]);
  assert.deepEqual(roadBodyNotices({ line_items: [body('DT Swiss Ratchet Freehub', 'XD-R'), body('Onyx Freehub', 'HG-R')] }), [], 'the ordinary bodies say nothing');
  for (const o of [null, {}, { line_items: [null] }, preconfiguredOrder()]) assert.deepEqual(roadBodyNotices(o), []);
});

test('helper: no line names the body, so the build recipe is read', () => {
  const o = preconfiguredOrder();
  const p = o.line_items[0].properties.find((x) => x.name === '_build');
  const b = JSON.parse(p.value); b.components.rearComponentFreehub = { title: 'Onyx Freehub', variantTitle: HGR }; p.value = JSON.stringify(b);
  assert.deepEqual(roadBodyNotices(o), ['ORDER ROAD FREEHUB BODY: Onyx HG-R (Onyx Freehub).']);
});

test('wheel build with a road body: red box first, ACTION REQUIRED, order note and stock exactly as without it', async () => {
  const plain = await run(preconfiguredOrder());
  const r = await run(withBody(preconfiguredOrder(), body('DT Swiss Ratchet EXP Freehub', XDR)));
  assert.ok(html(r).includes(`<strong>Check this order by hand:</strong> ${DT}`));
  assert.match(r.emails[0].subject, /^ACTION REQUIRED: /);
  assert.equal(r.note, plain.note); assert.ok(!r.note.includes('ORDER ROAD'));
  assert.deepEqual(r.inventoryAdjustments, plain.inventoryAdjustments);
  assert.ok(!html(plain).includes('ORDER ROAD'));
});

test('two wheelsets in one order, each with a body: both are counted', async () => {
  const o = preconfiguredOrder();
  o.line_items.push(JSON.parse(JSON.stringify(o.line_items[0])), body('Onyx Freehub', XDR), body('Onyx Freehub', XDR));
  const r = await run(o);
  assert.ok(html(r).includes('ORDER ROAD FREEHUB BODY: Onyx XD-R x2 (Onyx Freehub).'));
  assert.ok(!r.note.includes('ORDER ROAD'));
});

test('System build order that also has a road body line: in the internal email and subject, not the note', async () => {
  const o = loadSample('system', 'hydra2-bundle-front-custom-rear-solid');
  withBody(o, body('DT Swiss Ratchet EXP Freehub', XDR));
  const r = await run(o, createMock(loadMockShopify()));
  assert.ok(html(r).includes(DT)); assert.ok(r.emails.some((e) => /^ACTION REQUIRED: /.test(e.subject)));
  assert.ok(!String(r.note).includes('ORDER ROAD'));
});

test('order sheet: in orderChecks; absent without such a body', () => {
  assert.ok(buildOrderSheet({ orderData: withBody(preconfiguredOrder(), body('DT Swiss Ratchet EXP Freehub', XDR)) }).orderChecks.includes(DT));
  assert.ok(!JSON.stringify(buildOrderSheet({ orderData: preconfiguredOrder() })).includes('ORDER ROAD'));
});

test('no wheel build but loose spares on the order: the spares email carries the line', async () => {
  const env = { SYSTEM_SPARES_PRODUCT_ID: SPARES_PRODUCT_ID, SYSTEM_SPARES: 'on' };
  const o = sparesOnly([sparesLine({ wheel: 'Front', color: 'Black', qty: 2 })]);
  const plain = await run(o, createMock(loadMockShopify()), env);
  const r = await run(withBody(JSON.parse(JSON.stringify(o)), body('Onyx Freehub', HGR)), createMock(loadMockShopify()), env);
  assert.ok(html(r).includes('ORDER ROAD FREEHUB BODY: Onyx HG-R (Onyx Freehub).')); assert.match(r.emails[0].subject, /^ACTION REQUIRED: Spare spokes/);
  assert.ok(!html(plain).includes('ORDER ROAD')); assert.doesNotMatch(plain.emails[0].subject, /ACTION/);
});

test('hub bought alone with a road body: one short internal email, nothing written', async () => {
  const o = preconfiguredOrder(); o.line_items = [body('Onyx Freehub', XDR, 2), body('DT Swiss Ratchet Freehub', HGR)];
  const r = await run(o);
  assert.equal(r.status, 200); assert.equal(r.emails.length, 1); assert.ok(!r.note); assert.deepEqual(r.inventoryAdjustments, []);
  assert.equal(r.emails[0].subject, 'ACTION REQUIRED: order #90301: road freehub body to order');
  assert.ok(html(r).includes('ORDER ROAD FREEHUB BODY: Onyx XD-R x2 (Onyx Freehub).'));
  assert.ok(html(r).includes('ORDER ROAD FREEHUB BODY: DT Swiss HG-R (DT Swiss Ratchet Freehub).'));
});

test('hub bought alone without a road body: still no email', async () => {
  const o = preconfiguredOrder(); o.line_items = [body('Onyx Freehub', 'XD-R')];
  const r = await run(o);
  assert.equal(r.status, 200); assert.equal(r.emails.length, 0); assert.ok(!r.note);
});

test('the road email is sent even with spare spokes switched off', async () => {
  const o = preconfiguredOrder(); o.line_items = [body('Onyx Freehub', XDR)];
  const r = await run(o, createMock(preconfiguredMock()), { SYSTEM_SPARES: 'off' });
  assert.equal(r.emails.length, 1); delete process.env.SYSTEM_SPARES;
});

test('the report email cannot be sent: the plain failure email carries the red line; without a road body it does not', async () => {
  const fail = (o) => runWebhook(INDEX, 'orders/create', o, { mock: createMock(preconfiguredMock()), sdkError: 'sdk down' });
  const withIt = await fail(withBody(preconfiguredOrder(), body('Onyx Freehub', XDR)));
  const without = await fail(preconfiguredOrder());
  const e = withIt.restEmails[0];
  assert.match(e.subject, /^ACTION REQUIRED: .*REPORT FAILED/); assert.ok(e.html.includes('<strong>Check this order by hand:</strong> ORDER ROAD FREEHUB BODY: Onyx XD-R (Onyx Freehub).'));
  assert.ok(!without.restEmails[0].html.includes('ORDER ROAD')); assert.doesNotMatch(without.restEmails[0].subject, /ACTION/);
});
