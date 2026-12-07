// SPARES PER SIDE (Dec 7): a spares line may carry `_spare_side` = "rotor" | "drive". Saved orders and fake stores only; nothing touches a real store.
// Order #1466 is the build: front 305 mm rotor / 307 mm drive, rear 284 mm rotor / 282 mm drive, Black + Bronze.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runWebhook, createMock, loadMockShopify } from './helpers/webhook-harness.mjs';
import { makeStore } from './helpers/system-stock-store.mjs';
import { sparesLine, withSpares, sparesOnly, SPARES_PRODUCT_ID } from './helpers/spares-order.mjs';
import { captureSparesLegacy } from './helpers/golden-spares-legacy.mjs';
import { readSpareLines, planSpares, sparesNoteText, sparesHtml, SPARE_SIDE_WORDS, SPARE_SIDE_FOOTNOTE, SPARES_NOTE_HEADING } from '../_lib/system-spares.js';
import { runSystemStock, restockSystemOrder, resetSystemStockClaims } from '../_lib/system-stock.js';
import { buildSystemReport } from '../_lib/system-report.js';
import { buildOrderSheet } from '../_lib/order-sheet.js';
import { findSystemBuildRecipe } from '../_lib/system-build.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const INDEX = path.resolve(here, '..', 'api', 'index.js');
const ENV = { SYSTEM_SPARES_PRODUCT_ID: SPARES_PRODUCT_ID };
const AT = '2026-11-12T12:00:00.000Z';
const quiet = async (fn) => { const l = console.log; console.log = () => {}; try { return await fn(); } finally { console.log = l; } };

const sided = ({ side, ...rest }) => sparesLine({ ...rest, extraProps: side === undefined ? [] : [{ name: '_spare_side', value: side }] });
const line = (wheel, color, qty, side, more = {}) => sided({ wheel, color, qty, side, ...more });
const rep = async (lines, env = ENV) => { const order = withSpares(lines); const report = await quiet(() => buildSystemReport({ recipe: findSystemBuildRecipe(order).recipe, orderData: order, renderPng: async () => Buffer.from('P'), env })); return { order, report }; };
const groupsOf = (plan) => plan.groups.map((g) => [g.color, g.label, g.count]);
const notePart = (note) => note.slice(note.indexOf(SPARES_NOTE_HEADING));
const stockFor = (quantity = 20) => ['Black', 'Bronze', 'Red'].flatMap((color) => ['305mm', '307mm', '284mm', '282mm'].map((length) => ({ color, length, quantity })));
const withStock = () => (resetSystemStockClaims(), createMock({ ...loadMockShopify(), systemStock: { variants: stockFor(20).map((v, i) => ({ id: `gid://shopify/ProductVariant/${7000 + i}`, itemId: `gid://shopify/InventoryItem/${7000 + i}`, ...v })) } }));
const sw = (stock, spares) => { for (const k of ['SYSTEM_SPOKE_STOCK', 'SYSTEM_SPARES', 'SYSTEM_SPARES_PRODUCT_ID']) delete process.env[k]; return { SYSTEM_SPARES_PRODUCT_ID: SPARES_PRODUCT_ID, ...(stock ? { SYSTEM_SPOKE_STOCK: stock } : {}), ...(spares ? { SYSTEM_SPARES: spares } : {}) }; };

const wheelOf = (position, rotor, drive) => ({ position, label: position === 'front' ? 'Front' : 'Rear', counts: { rotor: rotor ? [{ color: 'Black', n: rotor }] : [], drive: drive ? [{ color: 'Black', n: drive }] : [] } });
const pk = (target, model = 'Standard') => ({ target, model, alsoQualifying: [], orderByEmail: target > 303, noStock: !model });
const planFor = (wheels, lengthsByPos, lines) => planSpares({ orderData: withSpares(lines), wheels, lengthsByPos, env: ENV });

/* ------------------------------------------------------------------ lines without a side: unchanged */

test('NOTHING CHANGES for lines without a side: note, email, plan, I9 list, order sheet, stock, record, webhook and the spares-only email are byte for byte what origin/main c59b5f0 made', async () => {
  const golden = JSON.parse(fs.readFileSync(path.join(here, 'fixtures', 'spares-legacy-golden-main.json'), 'utf8'));
  const now = await captureSparesLegacy();
  assert.equal(Object.keys(now).length, 82);
  assert.deepEqual(now, golden);
});

/* ------------------------------------------------------------------ the words and the property */

test('the one list of words (the card uses the same strings): pinned exactly', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(SPARE_SIDE_WORDS)), {
    front: { rotor: 'Rotor side (left)', drive: 'Other side (right)' },
    rear: { rotor: 'Non-drive side (rotor, left)', drive: 'Drive side (cassette, right)' }
  });
  assert.equal(SPARE_SIDE_FOOTNOTE, 'Left and right as you sit on the bike.');
});

test('_spare_side: rotor and drive are read without regard to case or spaces; absent = no side; any other value (blank too) takes nothing and is a red line', () => {
  const r = readSpareLines(withSpares([line('Front', 'Black', 1, 'rotor'), line('Rear', 'Black', 1, ' DRIVE '), line('Rear', 'Red', 1)]), ENV);
  assert.deepEqual(r.lines.map((l) => l.side), ['rotor', 'drive', undefined]); assert.equal('side' in r.lines[2], false); assert.deepEqual(r.problems, []);
  for (const bad of ['left', 'both', '', 'Rotor side (left)']) {
    const x = readSpareLines(withSpares([line('Rear', 'Black', 2, bad)]), ENV);
    assert.equal(x.lines.length, 0, bad); assert.match(x.problems[0], /\(Rear, 2 Black\): the side property says ".*", which is neither rotor nor drive\. Nothing was taken for it/);
  }
});

/* ------------------------------------------------------------------ #1466 */

test('#1466: a chosen side goes to that side\'s own length on both wheels, and one spare can go to either side (split could not do that)', async () => {
  const { report } = await rep([line('Front', 'Black', 1, 'drive'), line('Rear', 'Black', 1, 'rotor')]);
  assert.deepEqual(report.spares.problems, []);
  assert.deepEqual(groupsOf(report.spares), [['Black', '307mm', 1], ['Black', '284mm', 1]]);
  assert.deepEqual(report.spares.i9Items, [{ position: 'front', side: 'drive', color: 'Black', n: 1 }, { position: 'rear', side: 'rotor', color: 'Black', n: 1 }]);
});

test('one color on both sides of both wheels: four rows, nothing overwrites anything; order note in the card\'s words with the footnote; no price, stock or model words', async () => {
  const { report } = await rep([line('Rear', 'Black', 4, 'drive'), line('Front', 'Black', 2, 'drive'), line('Rear', 'Black', 3, 'rotor'), line('Front', 'Black', 1, 'rotor')]);
  assert.deepEqual(report.spares.rows.map((r) => [r.position, r.chosenSide, r.count]), [['front', 'rotor', 1], ['front', 'drive', 2], ['rear', 'rotor', 3], ['rear', 'drive', 4]]);
  assert.equal(notePart(report.note), `${SPARES_NOTE_HEADING}
  Front, Rotor side (left): 1 x Black: 1 x 305 mm
  Front, Other side (right): 2 x Black: 2 x 307 mm
  Rear, Non-drive side (rotor, left): 3 x Black: 3 x 284 mm
  Rear, Drive side (cassette, right): 4 x Black: 4 x 282 mm
  Left and right as you sit on the bike.
`);
  assert.equal(/\$|9\.50|price|stock|Standard|DH|Straight|CHECK|variant|discount/i.test(notePart(report.note)), false);
  assert.ok(report.html.includes('<strong>Rear, Drive side (cassette, right): 4 x Black</strong> &mdash; 4 x 282 mm Standard, side chosen by the customer'));
  assert.ok(report.html.includes('<strong>Front, Rotor side (left): 1 x Black</strong> &mdash; 1 x 305 mm Standard, side chosen by the customer, ordered by email'));
  assert.deepEqual(report.spares.lineIds.map((l) => `${l.wheel} ${l.side}`).sort(), ['front drive', 'front rotor', 'rear drive', 'rear rotor']);
});

test('two lines for the same wheel, color and side are one row; sided and split lines on one wheel add up in the stock groups', async () => {
  const { report } = await rep([line('Front', 'Black', 1, 'rotor'), line('Front', 'Black', 2, 'rotor'), line('Front', 'Black', 2)]);
  assert.deepEqual(report.spares.rows.map((r) => [r.chosenSide || 'split', r.count]), [['split', 2], ['rotor', 3]]);
  assert.deepEqual(groupsOf(report.spares), [['Black', '305mm', 4], ['Black', '307mm', 1]]);
  assert.ok(notePart(report.note).includes('  Front: 2 x Black: 1 x 305 mm, 1 x 307 mm\n  Front, Rotor side (left): 3 x Black: 3 x 305 mm\n  Left and right as you sit on the bike.\n'));
});

/* ------------------------------------------------------------------ Solix, blocked sides, other cases */

const SOLIX = [wheelOf('rear', 8, 16), wheelOf('front', 16, 8)];

test('Solix: a single spare can be taken for the 8-spoke side', () => {
  const lengths = { rear: { modelPick: { left: pk(297), right: pk(300) } }, front: { modelPick: { left: pk(300), right: pk(297) } } };
  const p = planFor(SOLIX, lengths, [line('Rear', 'Black', 1, 'rotor'), line('Front', 'Black', 1, 'drive')]);
  assert.deepEqual(groupsOf(p), [['Black', '297mm', 2]]); assert.deepEqual(p.problems, []);
});

test('a side with no length blocks ONLY its own line: the other side of the same wheel is taken', () => {
  for (const [left, why] of [[null, /no calculated length/], [pk(293, null), /no stocked length for the rotor side \(293 mm\)/]]) {
    const p = planFor([wheelOf('rear', 8, 16)], { rear: { modelPick: { left, right: pk(300) } } }, [line('Rear', 'Black', 2, 'rotor'), line('Rear', 'Black', 3, 'drive'), line('Rear', 'Red', 1, 'drive')]);
    assert.deepEqual(groupsOf(p), [['Black', '300mm', 3], ['Red', '300mm', 1]]);
    assert.equal(p.problems.length, 1); assert.match(p.problems[0], /^Spare spokes for the rear wheel, Non-drive side \(rotor, left\) \(2 Black\): /); assert.match(p.problems[0], why); assert.match(p.problems[0], /Nothing was taken for this line/);
    assert.deepEqual(p.rows.map((r) => !!r.blocked), [true, false, false]);
    assert.ok(sparesNoteText(p).includes('  Rear, Non-drive side (rotor, left): 2 x Black\n  Rear, Drive side (cassette, right): 3 x Black: 3 x 300 mm\n'));
    assert.match(sparesHtml(p), /no length decided/);
  }
});

test('split lines keep their rule (the whole wheel\'s split spares), a sided line on the good side is still taken, and the red line says which were not', () => {
  const p = planFor([wheelOf('rear', 8, 16)], { rear: { modelPick: { left: null, right: pk(300) } } }, [line('Rear', 'Black', 2), line('Rear', 'Red', 1, 'drive')]);
  assert.deepEqual(groupsOf(p), [['Red', '300mm', 1]]);
  assert.equal(p.problems.length, 1); assert.match(p.problems[0], /rear wheel \(2 Black\): .*Nothing was taken for this wheel's spares that name no side/);
  const allBlocked = planFor([wheelOf('rear', 8, 16)], { rear: { modelPick: { left: null, right: pk(300) } } }, [line('Rear', 'Black', 2), line('Rear', 'Red', 1, 'rotor')]);
  assert.deepEqual(allBlocked.groups, []); assert.ok(allBlocked.problems.some((t) => /Nothing was taken for this wheel's spares; decide/.test(t)));
});

test('the same length on both sides: two rows, one stock group', () => {
  const p = planFor([wheelOf('rear', 16, 16)], { rear: { modelPick: { left: pk(290), right: pk(290) } } }, [line('Rear', 'Black', 2, 'rotor'), line('Rear', 'Black', 3, 'drive')]);
  assert.equal(p.rows.length, 2); assert.deepEqual(groupsOf(p), [['Black', '290mm', 5]]);
});

test('other build, missing wheel and above 24: the red lines name the side', () => {
  const p = planFor([wheelOf('front', 14, 14)], { front: { modelPick: { left: pk(290), right: pk(292) } } },
    [line('Rear', 'Black', 1, 'drive', { forBuild: '999001' }), line('Rear', 'Black', 2, 'rotor'), line('Front', 'Black', 25, 'drive')]);
  const text = p.problems.join('\n');
  assert.match(text, /another build \(999001\): 1 Black, Rear, Drive side \(cassette, right\)\./);
  assert.match(text, /rear wheel, Non-drive side \(rotor, left\) \(2 Black\): this build has no rear wheel/);
  assert.match(text, /\(Front, Other side \(right\)\): 25 Black is above the card's maximum of 24/);
  assert.deepEqual(groupsOf(p), [['Black', '292mm', 25]]);
});

test('switch off: sided lines are ignored like every spares line', async () => {
  const { report } = await rep([line('Front', 'Black', 2, 'rotor'), line('Front', 'Black', 2, 'nonsense')], { ...ENV, SYSTEM_SPARES: 'off' });
  assert.deepEqual([report.spares.rows.length, report.spares.groups.length, report.spares.problems.length], [0, 0, 0]); assert.equal(report.note.includes('SPARE SPOKES'), false);
});

/* ------------------------------------------------------------------ I9 list, order sheet, stock, webhook */

test('I9 order list and recalculated order sheet count a chosen side on that side only, the same in both', async () => {
  const lines = () => [line('Front', 'Black', 2, 'drive'), line('Rear', 'Red', 1, 'rotor')];
  const { order, report } = await rep(lines());
  const sheet = await quiet(() => buildOrderSheet({ orderData: JSON.parse(JSON.stringify(order)), calculatedAt: AT, env: ENV }));
  assert.equal(sheet.orderList.text, report.i9OrderList.text);
  const rows = [...sheet.orderList.sections.dealerSpokes.sides, ...sheet.orderList.sections.orderByEmail.sides].flatMap((s) => s.entries.filter((e) => e.customerSpares).map((e) => `${s.position} ${s.side} ${e.color} ${e.customerSpares}`)).sort();
  assert.deepEqual(rows, ['front drive Black 2', 'rear rotor Red 1']);
});

test('ON: one adjustment per variant, the record keeps each line\'s side, cancel puts everything back', async () => {
  const { order, report } = await rep([line('Front', 'Black', 2, 'rotor'), line('Rear', 'Red', 3, 'drive')]);
  resetSystemStockClaims(); const store = makeStore({ variants: stockFor(20) });
  await runSystemStock({ order, wheels: report.wheels, lengthsByPos: report.lengths, gql: store.gql, mode: 'on', locationId: '77777', log: () => {}, spares: { mode: 'on', plan: report.spares } });
  assert.equal(store.qty('Black', '305mm'), 11); assert.equal(store.qty('Black', '307mm'), 13); assert.equal(store.qty('Red', '282mm'), 17); assert.equal(store.qty('Red', '284mm'), 20);
  const rec = JSON.parse(store.calls.records[0].value);
  assert.equal(rec.v, 2); assert.deepEqual(rec.spareLines.map((l) => [l.wheel, l.color, l.side]), [['front', 'Black', 'rotor'], ['rear', 'Red', 'drive']]);
  resetSystemStockClaims(); await restockSystemOrder({ order, gql: store.gql, mode: 'on', locationId: '77777', log: () => {} });
  assert.equal(store.qty('Black', '305mm'), 20); assert.equal(store.qty('Red', '282mm'), 20);
});

test('webhook, stock on + spares log (today\'s live settings): the build is taken, sided spares are only listed; the note and email name the sides', async () => {
  const o = withSpares([line('Front', 'Black', 1, 'drive'), line('Rear', 'Red', 2, 'drive')]);
  const r = await runWebhook(INDEX, 'orders/create', o, { mock: withStock(), env: sw('on', null) });
  assert.equal(r.status, 200); assert.equal(r.inventoryAdjustments.length, 8);
  assert.ok(r.note.includes('Front, Other side (right): 1 x Black: 1 x 307 mm') && r.note.includes('Rear, Drive side (cassette, right): 2 x Red: 2 x 282 mm') && r.note.includes(SPARE_SIDE_FOOTNOTE));
  assert.ok(r.restEmails[0].html.includes('would take (spares, log): 1 from Black / 307mm') && r.restEmails[0].html.includes('would take (spares, log): 2 from Red / 282mm'));
  assert.equal(/ACTION REQUIRED/.test(r.restEmails[0].subject), false);
});

test('webhook: a bad side value puts ACTION REQUIRED in the subject and takes nothing for that line; the build and the good line go on', async () => {
  const o = withSpares([line('Front', 'Black', 1, 'left'), line('Rear', 'Red', 1, 'rotor')]);
  const r = await runWebhook(INDEX, 'orders/create', o, { mock: withStock(), env: sw('on', 'on') });
  assert.equal(r.status, 200); assert.match(r.restEmails[0].subject, /^ACTION REQUIRED/); assert.ok(r.restEmails[0].html.includes('neither rotor nor drive'));
  assert.equal(r.inventoryAdjustments.length, 9, '8 build variants + Red 284');
});

test('webhook, spares only: the short email lists the chosen side', async () => {
  const o = sparesOnly([line('Rear', 'Red', 3, 'rotor'), line('Front', 'Black', 2)]);
  const r = await runWebhook(INDEX, 'orders/create', o, { mock: withStock(), env: sw('on', 'on') });
  assert.ok(r.restEmails[0].html.includes('Rear, Non-drive side (rotor, left): 3 x Red') && r.restEmails[0].html.includes('<li>Front: 2 x Black'));
  assert.equal(r.inventoryAdjustments.length, 0);
});
