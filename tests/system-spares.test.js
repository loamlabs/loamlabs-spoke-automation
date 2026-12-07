// SYSTEM-SPARES (Dec 6): spare spokes a customer adds to a System build order. Saved orders and fake stores only; nothing touches a real store.
// Order #1466 (tests/fixtures/order-1466.json, never edited) is the build: front 28h (305 mm rotor / 307 mm drive), rear 32h (284 mm rotor / 282 mm drive), Black + Bronze, all Standard.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runWebhook, createMock, loadMockShopify } from './helpers/webhook-harness.mjs';
import { makeStore } from './helpers/system-stock-store.mjs';
import { capture1466 } from './helpers/golden-1466.mjs';
import { order1466, sparesLine, withSpares, sparesOnly, SPARES_PRODUCT_ID, BUILD_ID } from './helpers/spares-order.mjs';
import { spareSpokesMode, sparesProductId, sparesProductConfigured, SPARES_PRODUCT_ID_PLACEHOLDER, looksLikeSpares, readSpareLines, splitSpares, planSpares, sparesNoteText, sparesHtml, SPARES_NOTE_HEADING } from '../_lib/system-spares.js';
import { planSystemDeduction, runSystemStock, restockSystemOrder, resetSystemStockClaims, systemStockHtml, DEDUCTED_TAG } from '../_lib/system-stock.js';
import { buildSystemReport } from '../_lib/system-report.js';
import { findSystemBuildRecipe } from '../_lib/system-build.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const INDEX = path.resolve(here, '..', 'api', 'index.js');
const ENV = { SYSTEM_SPARES_PRODUCT_ID: SPARES_PRODUCT_ID };
const quiet = async (fn) => { const l = console.log; console.log = () => {}; try { return await fn(); } finally { console.log = l; } };
const silent = () => {};
const rep = async (lines, env = ENV, base) => { const order = withSpares(lines, base); const report = await quiet(() => buildSystemReport({ recipe: findSystemBuildRecipe(order).recipe, orderData: order, renderPng: async () => Buffer.from('P'), env })); return { order, report }; };
const LABELS = ['305mm', '307mm', '284mm', '282mm'];
const stockFor = (quantity = 20, colors = ['Black', 'Bronze', 'Red']) => colors.flatMap((color) => LABELS.map((length) => ({ color, length, quantity })));
const withStock = (variants) => (resetSystemStockClaims(), createMock({ ...loadMockShopify(), systemStock: { variants: variants.map((v, i) => ({ id: `gid://shopify/ProductVariant/${7000 + i}`, itemId: `gid://shopify/InventoryItem/${7000 + i}`, ...v })) } }));
// the webhook always starts from a clean switch state; each call names the three settings it wants
const WH = (extra = {}) => { for (const k of ['SYSTEM_SPOKE_STOCK', 'SYSTEM_SPARES', 'SYSTEM_SPARES_PRODUCT_ID']) delete process.env[k]; return { ...extra }; };
const sw = (stock, spares, product = SPARES_PRODUCT_ID) => WH({ ...(stock ? { SYSTEM_SPOKE_STOCK: stock } : {}), ...(spares ? { SYSTEM_SPARES: spares } : {}), ...(product ? { SYSTEM_SPARES_PRODUCT_ID: product } : {}) });

/* ------------------------------------------------------------------ switch, product id, classification */

test('the switch: unset or unknown = log, "off" and "on" (any case, spaces) are themselves', () => {
  assert.equal(spareSpokesMode({}), 'log'); assert.equal(spareSpokesMode({ SYSTEM_SPARES: 'banana' }), 'log'); assert.equal(spareSpokesMode({ SYSTEM_SPARES: '' }), 'log');
  assert.equal(spareSpokesMode({ SYSTEM_SPARES: 'off' }), 'off'); assert.equal(spareSpokesMode({ SYSTEM_SPARES: ' ON ' }), 'on'); assert.equal(spareSpokesMode({ SYSTEM_SPARES: 'log' }), 'log');
});

test('the product id is a config value: digits or a gid; unset or odd text is the placeholder, which is never "configured"', () => {
  assert.equal(sparesProductId({}), SPARES_PRODUCT_ID_PLACEHOLDER); assert.equal(sparesProductConfigured({}), false);
  assert.equal(sparesProductId({ SYSTEM_SPARES_PRODUCT_ID: '123' }), '123'); assert.equal(sparesProductId({ SYSTEM_SPARES_PRODUCT_ID: 'gid://shopify/Product/456' }), '456');
  assert.equal(sparesProductId({ SYSTEM_SPARES_PRODUCT_ID: 'abc' }), SPARES_PRODUCT_ID_PLACEHOLDER); assert.equal(sparesProductConfigured({ SYSTEM_SPARES_PRODUCT_ID: '123' }), true);
  assert.match(SPARES_PRODUCT_ID_PLACEHOLDER, /SET/);
});

test('UNSET PRODUCT ID (fails loudly): a spares-looking line with no configured product id takes nothing and says why in red; it is never silently ignored', async () => {
  const lines = [sparesLine({ wheel: 'Front', color: 'Black', qty: 2 })];
  const r = readSpareLines(withSpares(lines), {});
  assert.equal(r.lines.length, 0); assert.equal(r.looking, 1); assert.match(r.problems[0], /spares product id is not set \(env SYSTEM_SPARES_PRODUCT_ID\)/);
  const { report } = await rep(lines, {});
  assert.equal(report.spares.groups.length, 0); assert.equal(report.spares.rows.length, 0); assert.match(report.spares.problems[0], /not set/);
  assert.ok(report.html.includes('spares product id is not set'), 'the red line is in the email');
});

test('classification: product id + marker "1" = spares; marker without the product, product without the marker, bad color, no wheel, no color, another build, zero quantity', () => {
  const ok = sparesLine({ wheel: 'Front', color: 'Black', qty: 2 });
  assert.equal(looksLikeSpares(ok, ENV), true); assert.equal(looksLikeSpares({ title: 'Industry Nine SYSTEM Spokes', properties: [] }, ENV), false);
  const r = readSpareLines(withSpares([ok]), ENV); assert.deepEqual(r.lines.map((l) => [l.wheel, l.color, l.qty, l.forBuild]), [['front', 'Black', 2, BUILD_ID]]); assert.deepEqual(r.problems, []);
  const bad = (line, re) => { const x = readSpareLines(withSpares([line]), ENV); assert.equal(x.lines.length, 0, re); assert.match(x.problems.join(' '), re); };
  bad(sparesLine({ productId: '111' }), /carries the spare spokes marker but is not the spares product/);
  bad(sparesLine({ marker: null }), /has no spare spokes marker/);
  bad(sparesLine({ marker: '0' }), /has no spare spokes marker/);
  bad(sparesLine({ color: 'Black', variantTitle: 'Red' }), /color property says Black but the variant says Red/);
  bad(sparesLine({ wheel: 'Both' }), /no Front or Rear/);
  bad(sparesLine({ color: '' }), /no color property/);
  const zero = readSpareLines(withSpares([sparesLine({ qty: 0 })]), ENV); assert.equal(zero.lines.length, 0); assert.deepEqual(zero.problems, []);
  assert.equal(readSpareLines(withSpares([sparesLine({ wheel: 'rear', color: 'black', variantTitle: ' BLACK ' })]), ENV).lines.length, 1, 'wheel and color compare without case and spaces');
  assert.equal(readSpareLines(withSpares([sparesLine({ forBuild: `${BUILD_ID}-ACC` })]), ENV).lines.length, 1, 'a "-ACC" build id is the same build');
});

test('another build: a line for a different build id is reported, not computed; no build id is read only when the order has exactly one build', () => {
  const other = readSpareLines(withSpares([sparesLine({ forBuild: '999001' })]), ENV);
  assert.equal(other.lines.length, 0); assert.equal(other.other.length, 1);
  const none = readSpareLines(withSpares([sparesLine({ forBuild: null })]), ENV); assert.equal(none.lines.length, 1, 'one build in the order: the spares are for it');
  const o2 = withSpares([sparesLine({ forBuild: null })]); const second = JSON.parse(JSON.stringify(o2.line_items[0])); second.id = 1; o2.line_items.push(second);
  assert.equal(readSpareLines(o2, ENV).lines.length, 0); assert.match(readSpareLines(o2, ENV).problems.join(' '), /names no build and the order has 2 builds/);
});

/* ------------------------------------------------------------------ the split */

const wheelOf = (position, rotor, drive) => ({ position, label: position === 'front' ? 'Front' : 'Rear', counts: { rotor: rotor ? [{ color: 'Black', n: rotor }] : [], drive: drive ? [{ color: 'Black', n: drive }] : [] } });
test('split: even counts halve; an odd extra goes to the side with MORE spokes; equal sides: rear drive, front rotor; a side with no spokes gets none', () => {
  assert.deepEqual(splitSpares(wheelOf('rear', 16, 16), 2), { rotor: 1, drive: 1 });
  assert.deepEqual(splitSpares(wheelOf('rear', 16, 16), 3), { rotor: 1, drive: 2 }, 'rear equal: the extra is on the drive side');
  assert.deepEqual(splitSpares(wheelOf('front', 14, 14), 3), { rotor: 2, drive: 1 }, 'front equal: the extra is on the rotor side');
  assert.deepEqual(splitSpares(wheelOf('rear', 8, 16), 3), { rotor: 1, drive: 2 }, 'Solix: the 16 spoke side gets the extra');
  assert.deepEqual(splitSpares(wheelOf('front', 16, 8), 5), { rotor: 3, drive: 2 });
  assert.deepEqual(splitSpares(wheelOf('rear', 16, 16), 1), { rotor: 0, drive: 1 });
  assert.deepEqual(splitSpares(wheelOf('front', 14, 14), 1), { rotor: 1, drive: 0 });
  assert.deepEqual(splitSpares(wheelOf('rear', 0, 16), 4), { rotor: 0, drive: 4 }); assert.deepEqual(splitSpares(wheelOf('rear', 16, 0), 4), { rotor: 4, drive: 0 });
  assert.deepEqual(splitSpares(wheelOf('rear', 16, 16), 0), { rotor: 0, drive: 0 }); assert.deepEqual(splitSpares(null, 2), { rotor: 1, drive: 1 });
});

/* ------------------------------------------------------------------ the plan on #1466 */

test('#1466: 2 front Black = one 305 (rotor) and one 307 (drive); 3 rear Red = 1 x 284 and 2 x 282; a color the build does not use is just another color', async () => {
  const { report } = await rep([sparesLine({ wheel: 'Front', color: 'Black', qty: 2 }), sparesLine({ wheel: 'Rear', color: 'Red', qty: 3 })]);
  const s = report.spares;
  assert.deepEqual(s.problems, []); assert.equal(s.present, true);
  assert.deepEqual(s.groups.map((g) => [g.color, g.label, g.count]), [['Black', '305mm', 1], ['Black', '307mm', 1], ['Red', '284mm', 1], ['Red', '282mm', 2]]);
  assert.deepEqual(s.rows.map((r) => [r.label, r.color, r.count, r.blocked]), [['Front', 'Black', 2, null], ['Rear', 'Red', 3, null]]);
  assert.ok(s.rows[0].parts.every((p) => p.model === 'Standard')); assert.equal(s.rows[0].parts[0].orderByEmail, true, '305 and 307 are above 303: ordered by email, as for the build');
  assert.deepEqual(s.i9Items.map((x) => [x.position, x.side, x.color, x.n]), [['front', 'rotor', 'Black', 1], ['front', 'drive', 'Black', 1], ['rear', 'rotor', 'Red', 1], ['rear', 'drive', 'Red', 2]]);
});

test('two lines for the same wheel and color are one row (quantities added); lines are spread over wheels and colors', async () => {
  const { report } = await rep([sparesLine({ wheel: 'Front', color: 'Black', qty: 1 }), sparesLine({ wheel: 'Front', color: 'Black', qty: 1 }), sparesLine({ wheel: 'Front', color: 'Bronze', qty: 2 })]);
  assert.deepEqual(report.spares.rows.map((r) => [r.color, r.count]), [['Black', 2], ['Bronze', 2]]);
  assert.equal(report.spares.lineIds.length, 3);
});

test('the build\'s groups and the spares share ONE group per color + length (one adjustment per variant); nothing changes without spares', async () => {
  const { order, report } = await rep([sparesLine({ wheel: 'Front', color: 'Black', qty: 3 }), sparesLine({ wheel: 'Front', color: 'Red', qty: 2 })]);
  const merged = planSystemDeduction(report.wheels, report.lengths, report.spares.groups);
  const g = (c, l) => merged.groups.find((x) => x.color === c && x.label === l);
  assert.deepEqual([g('Black', '305mm').count, g('Black', '305mm').build, g('Black', '305mm').spares], [9, 7, 2]); assert.deepEqual([g('Black', '307mm').count, g('Black', '307mm').spares], [8, 1]);
  assert.deepEqual([g('Red', '305mm').count, g('Red', '305mm').build, g('Red', '305mm').spares], [1, 0, 1], 'a color the build does not use is a new group');
  assert.equal(new Set(merged.groups.map((x) => `${x.color}|${x.label}`)).size, merged.groups.length);
  const plain = planSystemDeduction(report.wheels, report.lengths); assert.equal(plain.groups.length, 8); assert.ok(plain.groups.every((x) => x.spares === 0 && x.count === x.build));
  assert.deepEqual(planSystemDeduction(report.wheels, report.lengths, []).groups.map((x) => x.count), plain.groups.map((x) => x.count));
});

test('quantity above the card maximum of 24 is still taken and gets a red "check" line', async () => {
  const { report } = await rep([sparesLine({ wheel: 'Rear', color: 'Black', qty: 30 })]);
  assert.equal(report.spares.rows[0].count, 30); assert.equal(report.spares.groups.reduce((s, g) => s + g.count, 0), 30);
  assert.match(report.spares.problems.join(' '), /30 Black is above the card's maximum of 24/);
});

test('switch off: spares are ignored completely (empty plan, no section, no note part, no I9 change)', async () => {
  const { report } = await rep([sparesLine({ wheel: 'Front', color: 'Black', qty: 2 })], { ...ENV, SYSTEM_SPARES: 'off' });
  assert.deepEqual([report.spares.present, report.spares.rows.length, report.spares.groups.length, report.spares.problems.length], [false, 0, 0, 0]);
  assert.equal(report.html.includes('Spare spokes'), false); assert.equal(report.note.includes('SPARE SPOKES'), false); assert.equal(report.i9OrderList.totals.customerSpares, undefined);
});

/* ------------------------------------------------------------------ cases that take nothing */

const synthOrder = (lines = [sparesLine({ wheel: 'Rear', color: 'Black', qty: 2 })]) => withSpares(lines);
const pk = (target, model = 'Standard', extra = {}) => ({ target, model, alsoQualifying: [], orderByEmail: target > 303, noStock: !model, ...extra });
const planFor = (wheels, lengthsByPos, lines) => planSpares({ orderData: synthOrder(lines), wheels, lengthsByPos, env: ENV });

test('a side with no stocked length (no model sells it): the whole wheel\'s spares take nothing; one red line; the other wheel is unaffected', () => {
  const wheels = [wheelOf('rear', 16, 16), wheelOf('front', 14, 14)];
  const lengths = { rear: { modelPick: { left: pk(293, null), right: pk(300) } }, front: { modelPick: { left: pk(290), right: pk(292) } } };
  const p = planFor(wheels, lengths, [sparesLine({ wheel: 'Rear', color: 'Black', qty: 2 }), sparesLine({ wheel: 'Front', color: 'Black', qty: 2 })]);
  assert.deepEqual(p.groups.map((g) => [g.label, g.count]), [['290mm', 1], ['292mm', 1]], 'only the front is taken');
  assert.equal(p.problems.length, 1); assert.match(p.problems[0], /rear wheel \(2 Black\): no stocked length for the rotor side \(293 mm\)\. Nothing was taken for this wheel's spares/);
  assert.equal(p.rows.find((r) => r.position === 'rear').blocked !== null, true); assert.equal(p.i9Items.filter((x) => x.position === 'rear').length, 2, 'the I9 list still needs them');
});

test('a side that is not computed (Solix 8-spoke side): 2 spares need both sides, so nothing is taken; 1 spare goes to the 16-spoke side only and is taken', () => {
  const wheels = [wheelOf('rear', 8, 16)];
  const lengths = { rear: { modelPick: { left: null, right: pk(296) } } };
  const two = planFor(wheels, lengths, [sparesLine({ wheel: 'Rear', color: 'Black', qty: 2 })]);
  assert.deepEqual(two.groups, []); assert.match(two.problems[0], /the rotor side has no calculated length/);
  const one = planFor(wheels, lengths, [sparesLine({ wheel: 'Rear', color: 'Black', qty: 1 })]);
  assert.deepEqual(one.groups.map((g) => [g.label, g.count]), [['296mm', 1]]); assert.deepEqual(one.problems, []);
});

test('no lengths at all (Hush 28h CHECK / not calculated): nothing is taken and the red line says so, for every color of that wheel', () => {
  const p = planFor([wheelOf('rear', 14, 14)], { rear: { pending: true, modelPick: undefined } }, [sparesLine({ wheel: 'Rear', color: 'Black', qty: 2 }), sparesLine({ wheel: 'Rear', color: 'Red', qty: 2 })]);
  assert.deepEqual(p.groups, []); assert.equal(p.problems.length, 1); assert.match(p.problems[0], /2 Black, 2 Red.*no calculated length/);
  const none = planFor([wheelOf('rear', 14, 14)], undefined, [sparesLine({ wheel: 'Rear', color: 'Black', qty: 2 })]); assert.deepEqual(none.groups, []); assert.equal(none.problems.length, 1);
});

test('a single-wheel build: spares for the wheel that is not in the build take nothing and say so; the wheel that is there works', () => {
  const p = planFor([wheelOf('front', 14, 14)], { front: { modelPick: { left: pk(290), right: pk(292) } } }, [sparesLine({ wheel: 'Rear', color: 'Black', qty: 2 }), sparesLine({ wheel: 'Front', color: 'Black', qty: 2 })]);
  assert.deepEqual(p.groups.map((g) => g.label), ['290mm', '292mm']); assert.match(p.problems.join(' '), /rear wheel \(2 Black\): this build has no rear wheel/);
});

test('two models on one wheel: each side takes its own variant label (DH, Straight Gauge); a CHECK line marks the row; targets above 303 are marked "ordered by email"', () => {
  const lengths = { rear: { checkBeforeBuilding: true, lines: ['CHECK: Drive side: thread-out'], modelPick: { left: pk(278, 'DH Gauge'), right: pk(296.5, 'Straight Gauge') } }, front: { modelPick: { left: pk(305), right: pk(307) } } };
  const p = planFor([wheelOf('rear', 16, 16), wheelOf('front', 14, 14)], lengths, [sparesLine({ wheel: 'Rear', color: 'Black', qty: 2 }), sparesLine({ wheel: 'Front', color: 'Black', qty: 2 })]);
  assert.deepEqual(p.groups.map((g) => [g.label, g.count]), [['278mm DH', 1], ['296.5mm SG', 1], ['305mm', 1], ['307mm', 1]]);
  assert.equal(p.rows.find((r) => r.position === 'rear').check, true); assert.equal(p.rows.find((r) => r.position === 'front').check, false);
  const html = sparesHtml(p); assert.match(html, /ordered by email/); assert.match(html, /see the CHECK line of this wheel above/);
});

test('spares for a second build in the order: not computed, red line; the first build\'s spares are fine', () => {
  const p = planSpares({ orderData: synthOrder([sparesLine({ forBuild: '999001', wheel: 'Rear', color: 'Black', qty: 2 }), sparesLine({ wheel: 'Rear', color: 'Red', qty: 2 })]), wheels: [wheelOf('rear', 16, 16)], lengthsByPos: { rear: { modelPick: { left: pk(284), right: pk(282) } } }, env: ENV });
  assert.deepEqual(p.groups.map((g) => g.color), ['Red', 'Red']); assert.match(p.problems.join(' '), /another build \(999001\): 2 Black, Rear\. Only the first build of an order is calculated/);
});

/* ------------------------------------------------------------------ note, email section */

test('the order note part: heading, colors and lengths only (no stock words, no models, no money); a blocked wheel lists the count without lengths; no spares = no part', async () => {
  const { report } = await rep([sparesLine({ wheel: 'Front', color: 'Black', qty: 3 }), sparesLine({ wheel: 'Rear', color: 'Red', qty: 2 })]);
  assert.ok(report.note.includes(`${SPARES_NOTE_HEADING}\n  Front: 3 x Black: 2 x 305 mm, 1 x 307 mm\n  Rear: 2 x Red: 1 x 284 mm, 1 x 282 mm\n`));
  const part = report.note.slice(report.note.indexOf('SPARE SPOKES'));
  assert.equal(/\$|9\.50|price|stock|Standard|DH|Straight|CHECK|variant|discount/i.test(part), false, 'customer-visible text: colors and lengths only');
  const blocked = sparesNoteText({ mode: 'log', rows: [{ label: 'Rear', color: 'Black', count: 2, blocked: 'x', parts: [] }] });
  assert.equal(blocked, `${SPARES_NOTE_HEADING}\n  Rear: 2 x Black\n`);
  assert.equal(sparesNoteText({ mode: 'log', rows: [] }), ''); assert.equal(sparesNoteText({ mode: 'off', rows: [{}] }), '');
  const plain = (await rep([])).report; assert.equal(plain.note.includes('SPARE SPOKES'), false);
});

test('the email section: marked as loose spokes NOT for the wheel, per side with length and model, red lines for problems; nothing when there are no spares', async () => {
  const { report } = await rep([sparesLine({ wheel: 'Front', color: 'Black', qty: 2 }), sparesLine({ wheel: 'Rear', color: 'Black', qty: 2, productId: '111' })]);
  assert.ok(report.html.includes('loose spokes for the customer, NOT for the wheel build'));
  assert.ok(report.html.includes('Front: 2 x Black') && report.html.includes('1 x 305 mm Standard (rotor side)') && report.html.includes('1 x 307 mm Standard (drive side)'));
  assert.ok(report.html.includes('not the spares product'));
  assert.equal(sparesHtml({ mode: 'log', rows: [], problems: [] }), ''); assert.equal(sparesHtml(null), '');
  assert.equal(sparesHtml(report.spares).includes('log only'), true); assert.equal((await rep([])).report.html.includes('Spare spokes'), false);
});

test('the I9 order list and cart link: customer spares are added per side on top of the build and the one own spare, marked as their own kind, and counted in the totals and the link', async () => {
  const none = (await rep([])).report.i9OrderList;
  const { report } = await rep([sparesLine({ wheel: 'Front', color: 'Black', qty: 3 }), sparesLine({ wheel: 'Rear', color: 'Red', qty: 2 })]);
  const l = report.i9OrderList;
  assert.ok(l.text.includes('Black 7 +1 spare +2 customer spares = 10')); assert.ok(l.text.includes('Black 7 +1 spare +1 customer spare = 9'));
  assert.ok(l.text.includes('Red 0 +1 customer spare = 1'));
  assert.equal(l.totals.customerSpares, 2, 'the link holds only the rear Red (284 and 282 are on the I9 dealer list); the front 305 and 307 go to the email text for Thomas'); assert.equal(l.totals.spokes, none.totals.spokes + 2); assert.equal(l.totals.spares, none.totals.spares);
  assert.ok(l.linkAdds.includes('and 2 customer spares')); assert.ok(l.thomasText.includes('305 mm: 10 Black, 7 Bronze; 307 mm: 9 Black, 7 Bronze'), 'the front spares are in the text for Thomas'); assert.ok(l.linkUrl && l.linkUrl !== none.linkUrl);
  assert.equal(none.totals.customerSpares, undefined); assert.equal(none.linkAdds.includes('customer'), false);
  assert.ok(l.text.includes('Hi Thomas') === none.text.includes('Hi Thomas'));
  assert.equal(l.sections.dealerSpokes.cartLink.totals.customerSpares, 2);
});

/* ------------------------------------------------------------------ stock: one combined adjustment, record v2, restock */

const runStock = async (rp, store, { mode = 'on', sparesMode = 'on', record = null } = {}) => { resetSystemStockClaims(); return runSystemStock({ order: rp.order, wheels: rp.report.wheels, lengthsByPos: rp.report.lengths, gql: store.gql, mode, locationId: '77777', log: silent, record, spares: { mode: sparesMode, plan: rp.report.spares } }); };
const bigStock = (q = 20, extra = {}) => stockFor(q).map((v) => ({ ...v, ...extra }));

test('ON + spares ON: build and spares are ONE adjustment per variant (Black 305mm: 7 build + 2 spares = 9), the tag first, the record v2 with build / spares / the spares lines', async () => {
  const rp = await rep([sparesLine({ wheel: 'Front', color: 'Black', qty: 3 }), sparesLine({ wheel: 'Rear', color: 'Red', qty: 2 })]);
  const store = makeStore({ variants: bigStock(20) });
  const r = await runStock(rp, store);
  const adj = store.calls.adjust; assert.equal(adj.length, 8 + 2 + 0, '8 build groups + the 2 Red rear variants (305/307 Black are shared)'); assert.equal(new Set(adj.map((a) => a.itemId)).size, adj.length, 'no variant twice');
  assert.equal(store.qty('Black', '305mm'), 11); assert.equal(store.qty('Black', '307mm'), 12); assert.equal(store.qty('Red', '284mm'), 19); assert.equal(store.qty('Red', '282mm'), 19);
  assert.equal(store.calls.tags.length, 1); assert.deepEqual(store.calls.tags[0].tags, [DEDUCTED_TAG]);
  const rec = JSON.parse(store.calls.records[0].value);
  assert.equal(rec.v, 2); const b305 = rec.items.find((i) => i.color === 'Black' && i.label === '305mm'); assert.deepEqual([b305.count, b305.build, b305.spares], [9, 7, 2]);
  assert.equal(rec.items.find((i) => i.color === 'Bronze' && i.label === '305mm').spares, undefined, 'a variant without spares keeps the old item shape');
  assert.equal(rec.spareLines.length, 2); assert.deepEqual(Object.keys(rec.spareLines[0]).sort(), ['color', 'lineId', 'wheel']);
  const row = r.table.find((x) => x.color === 'Black' && x.label === '305mm'); assert.deepEqual([row.status, row.count, row.build, row.spares, row.before, row.after], ['took', 9, 7, 2, 20, 11]);
  assert.match(systemStockHtml(r), /took: 9 \(7 build \+ 2 spares\) from Black \/ 305mm \(before 20, after 11\)/);
});

test('no spares: the record is v1 exactly as before and the table rows have no build/spares split', async () => {
  const rp = await rep([]); const store = makeStore({ variants: bigStock(20) }); const r = await runStock(rp, store);
  assert.equal(JSON.parse(store.calls.records[0].value).v, 1); assert.ok(JSON.parse(store.calls.records[0].value).items.every((i) => i.spares === undefined && i.build === undefined));
  assert.ok(r.table.every((x) => x.spares === undefined)); assert.equal(store.calls.adjust.length, 8);
});

test('cancel puts back build + spares together, once, with the old restock code reading the new record', async () => {
  const rp = await rep([sparesLine({ wheel: 'Front', color: 'Black', qty: 3 }), sparesLine({ wheel: 'Rear', color: 'Red', qty: 2 })]);
  const store = makeStore({ variants: bigStock(20) }); await runStock(rp, store);
  resetSystemStockClaims(); const c = await restockSystemOrder({ order: rp.order, gql: store.gql, mode: 'on', locationId: '77777', log: silent });
  assert.equal(c.restocked.length, 10); assert.equal(store.qty('Black', '305mm'), 20); assert.equal(store.qty('Red', '282mm'), 20); assert.equal(store.qty('Bronze', '284mm'), 20);
  assert.match(store.state.notes[rp.order.admin_graphql_api_id], /SYSTEM SPOKE STOCK RESTOCK: 9 x 305mm \(Black\) put back/);
  resetSystemStockClaims(); assert.equal((await restockSystemOrder({ order: rp.order, gql: store.gql, mode: 'on', locationId: '77777', log: silent })).skipped, 'already restocked');
});

test('a second delivery (cold instance) takes build + spares once: the order tag stops it', async () => {
  const rp = await rep([sparesLine({ wheel: 'Front', color: 'Black', qty: 2 })]); const store = makeStore({ variants: bigStock(20) });
  await runStock(rp, store); const first = store.calls.adjust.length; const again = await runStock(rp, store);
  assert.equal(again.skipped, 'duplicate (tag)'); assert.equal(store.calls.adjust.length, first);
});

test('stock ON but spares LOG: the build is taken, the spares are only listed as "would take (spares, log)" rows; no spares adjustment, no spares in the record, no spares alert', async () => {
  const rp = await rep([sparesLine({ wheel: 'Front', color: 'Black', qty: 3 }), sparesLine({ wheel: 'Rear', color: 'Red', qty: 2 })]);
  const store = makeStore({ variants: bigStock(20) }); const r = await runStock(rp, store, { sparesMode: 'log' });
  assert.equal(store.calls.adjust.length, 8); assert.equal(store.qty('Black', '305mm'), 13); assert.equal(store.qty('Red', '284mm'), 20);
  assert.equal(JSON.parse(store.calls.records[0].value).v, 1); assert.equal(r.table.filter((x) => x.logOnly).length, 4);
  assert.ok(r.table.filter((x) => x.logOnly).every((x) => x.status === 'would take (spares, log)'));
  assert.match(systemStockHtml(r), /would take \(spares, log\): 2 from Black \/ 305mm \(before 13, after 11\)/);
});

test('stock LOG (default): build and spares are shown together as "would take" with the combined count; nothing is written', async () => {
  const rp = await rep([sparesLine({ wheel: 'Front', color: 'Black', qty: 3 })]); const store = makeStore({ variants: bigStock(20) });
  const r = await runStock(rp, store, { mode: 'log', sparesMode: 'log' });
  assert.equal(store.calls.adjust.length, 0); assert.equal(store.calls.tags.length, 0); assert.equal(store.calls.records.length, 0);
  assert.match(systemStockHtml(r), /would take: 9 \(7 build \+ 2 spares\) from Black \/ 305mm/);
});

test('spares OFF: the same as no spares at all (spares groups are not even read)', async () => {
  const rp = await rep([sparesLine({ wheel: 'Front', color: 'Black', qty: 3 })]); const store = makeStore({ variants: bigStock(20) });
  const r = await runStock(rp, store, { sparesMode: 'off' }); assert.equal(store.calls.adjust.length, 8); assert.equal(store.qty('Black', '305mm'), 13); assert.ok(r.table.every((x) => !x.spares));
});

test('the alert counts the spares: Black 305mm had 9, build 7 + spares 2 leaves 0, under the default of 5; a missing spares variant is one line and the others go on', async () => {
  const rp = await rep([sparesLine({ wheel: 'Front', color: 'Black', qty: 3 }), sparesLine({ wheel: 'Rear', color: 'Red', qty: 2 })]);
  const variants = bigStock(20).map((v) => (v.color === 'Black' && v.length === '305mm' ? { ...v, quantity: 9 } : v)).filter((v) => !(v.color === 'Red' && v.length === '282mm'));
  const store = makeStore({ variants }); const r = await runStock(rp, store);
  assert.ok(r.alerts.some((a) => a.color === 'Black' && a.label === '305mm' && a.before === 9 && a.after === 0 && a.usedDefault));
  assert.ok(r.lines.includes('No stock variant for Red 282mm')); assert.equal(store.qty('Red', '284mm'), 19);
});

test('spares only for a wheel (the build has no length for it): nothing for those spares, the build is unchanged', async () => {
  const rp = await rep([sparesLine({ wheel: 'Front', color: 'Black', qty: 2 })]); rp.report.lengths.front.modelPick = { left: null, right: rp.report.lengths.front.modelPick.right };
  const plan = planSpares({ orderData: rp.order, wheels: rp.report.wheels, lengthsByPos: rp.report.lengths, env: ENV });
  assert.deepEqual(plan.groups, []); assert.equal(plan.problems.length, 1);
});

/* ------------------------------------------------------------------ the whole webhook */

test('NOTHING CHANGES without spares: #1466 in log mode and in ON mode is byte for byte what origin/main (5dc6e64) produced: note, internal email (apart from the marked I9 build guide block added Dec 7), adjustments, tag, record', async () => {
  const golden = JSON.parse(fs.readFileSync(path.join(here, 'fixtures', 'order-1466-golden-nospares.json'), 'utf8'));
  WH(); resetSystemStockClaims();
  const now = await capture1466(INDEX);
  // I9-BUILD-GUIDE: the ONLY difference allowed is the block between its two markers: exactly one in each internal email, removed before comparing (the block's own text is pinned in tests/system-build-guide.test.js)
  for (const mode of ['log', 'on']) for (const e of now[mode].emails) {
    assert.equal(e.html.split('<!-- i9-guide -->').length, 2, 'one block'); assert.equal(e.html.split('<!-- /i9-guide -->').length, 2);
    e.html = e.html.replace(/<!-- i9-guide -->[\s\S]*?<!-- \/i9-guide -->/, '');
  }
  assert.deepEqual(now.log, golden.log); assert.deepEqual(now.on, golden.on);
  assert.equal(golden.on.adjustments.length, 8); assert.equal(golden.log.adjustments.length, 0);
});

test('webhook, default (log): spares show in the email section and in the order note, nothing is deducted, the subject stays; one internal email; 200', async () => {
  const o = withSpares([sparesLine({ wheel: 'Front', color: 'Black', qty: 3 }), sparesLine({ wheel: 'Rear', color: 'Red', qty: 2 })]);
  const r = await runWebhook(INDEX, 'orders/create', o, { mock: withStock(stockFor(20)), env: sw(null, null) });
  assert.equal(r.status, 200); assert.equal(r.inventoryAdjustments.length, 0); assert.equal(r.tagAdds.length, 0); assert.equal(r.records.length, 0);
  assert.equal(r.restEmails.length, 1); const e = r.restEmails[0];
  assert.equal(/ACTION REQUIRED/.test(e.subject), false); assert.ok(e.html.includes('loose spokes for the customer, NOT for the wheel build'));
  assert.ok(e.html.includes('would take: 9 (7 build + 2 spares) from Black / 305mm (before 20, after 11)'));
  assert.ok(r.note.includes('SPARE SPOKES (loose, not in the wheel):') && r.note.includes('Front: 3 x Black: 2 x 305 mm, 1 x 307 mm'));
  assert.equal(r.notes.length, 1);
});

test('webhook, ON + ON: build and spares are taken together (10 adjustments, none twice), tagged once, record v2; cancel puts it all back', async () => {
  const o = withSpares([sparesLine({ wheel: 'Front', color: 'Black', qty: 2 }), sparesLine({ wheel: 'Rear', color: 'Red', qty: 2 })]);
  const mock = withStock(stockFor(20));
  const r = await runWebhook(INDEX, 'orders/create', o, { mock, env: sw('on', 'on') });
  assert.equal(r.status, 200); assert.equal(r.inventoryAdjustments.length, 10); assert.equal(r.tagAdds.length, 1); assert.equal(r.records.length, 1);
  assert.equal(r.inventoryAdjustments.filter((a) => a.changes[0].delta === -1).length, 2, 'the two Red variants: 1 spare each');
  assert.equal(r.inventoryAdjustments.filter((a) => a.changes[0].delta === -8).length, 6, 'the 4 rear build variants (8 each) and Black 305 and 307 (7 build + 1 spare)');
  assert.equal(r.inventoryAdjustments.filter((a) => a.changes[0].delta === -7).length, 2, 'Bronze 305 and 307: the build only');
  assert.equal(JSON.parse(r.records[0].value).v, 2); assert.ok(r.restEmails[0].html.includes('took: 8 (7 build + 1 spares) from Black / 305mm'));
  resetSystemStockClaims();
  const cancel = await runWebhook(INDEX, 'orders/cancelled', o, { mock, env: sw('on', 'on') });
  assert.equal(cancel.inventoryAdjustments.length, 20); assert.ok(cancel.inventoryAdjustments.slice(10).every((a) => a.changes[0].delta > 0));
  assert.equal(cancel.inventoryAdjustments.slice(10).reduce((s, a) => s + a.changes[0].delta, 0), 8 * 6 + 7 * 2 + 2);
});

test('webhook, ON stock + LOG spares (the safe first step): only the build is taken; the email lists the spares as "would take (spares, log)"', async () => {
  const o = withSpares([sparesLine({ wheel: 'Front', color: 'Black', qty: 2 })]);
  const r = await runWebhook(INDEX, 'orders/create', o, { mock: withStock(stockFor(20)), env: sw('on', null) });
  assert.equal(r.inventoryAdjustments.length, 8);
  assert.equal(r.inventoryAdjustments.filter((a) => a.changes[0].delta === -7).length, 4, 'the front build variants only: no spare on them'); assert.equal(r.inventoryAdjustments.filter((a) => a.changes[0].delta === -8).length, 4, 'the rear build variants');
  assert.ok(r.restEmails[0].html.includes('would take (spares, log): 1 from Black / 305mm'));
});

test('webhook: a spares line that cannot be taken puts ACTION REQUIRED in the subject and the red text at the top; the order is answered and the build still works', async () => {
  const o = withSpares([sparesLine({ wheel: 'Front', color: 'Black', qty: 2, marker: null })]);
  const r = await runWebhook(INDEX, 'orders/create', o, { mock: withStock(stockFor(20)), env: sw('on', 'on') });
  assert.equal(r.status, 200); assert.match(r.restEmails[0].subject, /^ACTION REQUIRED/); assert.ok(r.restEmails[0].html.includes('has no spare spokes marker'));
  assert.equal(r.inventoryAdjustments.length, 8, 'the build is taken as always');
});

test('webhook: the product id is NOT set but a spares line arrives: nothing for spares, loud red line, ACTION REQUIRED', async () => {
  const o = withSpares([sparesLine({ wheel: 'Front', color: 'Black', qty: 2 })]);
  const r = await runWebhook(INDEX, 'orders/create', o, { mock: withStock(stockFor(20)), env: sw('on', 'on', null) });
  assert.match(r.restEmails[0].subject, /^ACTION REQUIRED/); assert.ok(r.restEmails[0].html.includes('spares product id is not set')); assert.equal(r.inventoryAdjustments.length, 8);
  assert.equal(r.note.includes('SPARE SPOKES'), false);
});

test('webhook: spares switch OFF = today (no section, no note part, no change), even with spares lines on the order', async () => {
  const o = withSpares([sparesLine({ wheel: 'Front', color: 'Black', qty: 2 })]);
  const r = await runWebhook(INDEX, 'orders/create', o, { mock: withStock(stockFor(20)), env: sw('on', 'off') });
  assert.equal(r.inventoryAdjustments.length, 8); assert.equal(/Spare spokes|SPARE SPOKES/.test(r.restEmails[0].html + r.note), false);
});

test('webhook: a second build in the order: the second build\'s spares are a red line and take nothing; the first build is computed as before', async () => {
  const o = withSpares([sparesLine({ forBuild: '999001', wheel: 'Front', color: 'Black', qty: 2 })]);
  const r = await runWebhook(INDEX, 'orders/create', o, { mock: withStock(stockFor(20)), env: sw('on', 'on') });
  assert.equal(r.inventoryAdjustments.length, 8); assert.match(r.restEmails[0].subject, /^ACTION REQUIRED/); assert.ok(r.restEmails[0].html.includes('another build (999001)'));
});

test('webhook, SPARES ONLY (no build in the order): one short internal email, nothing taken, nothing tagged, nothing written to the order; a duplicate delivery sends no second email; switch off sends none', async () => {
  const o = sparesOnly([sparesLine({ wheel: 'Front', color: 'Black', qty: 2 }), sparesLine({ wheel: 'Rear', color: 'Red', qty: 3 })]);
  const mock = withStock(stockFor(20));
  const r = await runWebhook(INDEX, 'orders/create', o, { mock, env: sw('on', 'on') });
  assert.equal(r.status, 200); assert.equal(r.restEmails.length, 1); assert.match(r.restEmails[0].subject, /^Spare spokes with no build: order #1466/);
  assert.ok(r.restEmails[0].html.includes('no wheel build') && r.restEmails[0].html.includes('Front: 2 x Black') && r.restEmails[0].html.includes('Rear: 3 x Red') && r.restEmails[0].html.includes(`for build ${BUILD_ID}`));
  assert.equal(r.inventoryAdjustments.length, 0); assert.equal(r.tagAdds.length, 0); assert.equal(r.records.length, 0); assert.equal(r.notes.length, 0); assert.equal(r.stockReads.length, 0);
  const dup = await runWebhook(INDEX, 'orders/create', o, { mock, env: sw('on', 'on'), keepDedupe: true });
  assert.equal(dup.restEmails.length, 1, 'same mock, same instance: still the one email from the first delivery');
  const off = await runWebhook(INDEX, 'orders/create', o, { mock: withStock(stockFor(20)), env: sw('on', 'off') });
  assert.equal(off.restEmails.length, 0);
});

test('webhook: an order with no build and no spares sends nothing (as before); an ordinary non-spares line named like spokes is not spares', async () => {
  const o = order1466(); o.line_items = o.line_items.filter((l) => !(l.properties || []).some((p) => p.name === '_is_custom_wheel_build'));
  const r = await runWebhook(INDEX, 'orders/create', o, { mock: withStock(stockFor(20)), env: sw('on', 'on') });
  assert.equal(r.restEmails.length, 0); assert.equal(r.status, 200);
});

test('a cancelled spares-only order takes nothing back (nothing was taken)', async () => {
  const o = sparesOnly([sparesLine({ wheel: 'Front', color: 'Black', qty: 2 })]);
  const r = await runWebhook(INDEX, 'orders/cancelled', o, { mock: withStock(stockFor(20)), env: sw('on', 'on') });
  assert.equal(r.status, 200); assert.equal(r.inventoryAdjustments.length, 0);
});
