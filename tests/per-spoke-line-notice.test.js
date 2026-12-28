// PER-SPOKE-LINE-NOTICE: perSpokeLineNotice(orderData, buildRecipe) in _lib/order-lines.js. A per-spoke ("Each") spoke line whose quantity is below the build's spoke count is an
// under-charge (SPOKE LINE QUANTITY TOO LOW, with the missing spokes and the about-$), above it an over-charge (TOO HIGH). Old "-" lines and non-spoke lines are never touched; orders without
// Each lines are untouched; the function never throws. Real-shaped order data (the repo's Standard Studio samples are real webhook payloads), plus the whole webhook for the mail wiring.
import './helpers/rims-assessed.mjs'; // DOUBLE-SQUARE
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runWebhook, createMock, loadSample } from './helpers/webhook-harness.mjs';
import { preconfiguredOrder, preconfiguredMock, preconfiguredBuild } from './helpers/preconfigured-order.mjs';
import { findStandardStudioRecipe, standardWheels } from '../_lib/standard-build.js';
import { findSystemBuildRecipe, systemWheels } from '../_lib/system-build.js';
import { perSpokeLineNotice } from '../_lib/order-lines.js';

const INDEX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'api', 'index.js');
const clone = (o) => JSON.parse(JSON.stringify(o));
const SPOKE = 'Sapim D-Light J-Bend';
// std-steel-wheelset-solid: front Silver 32h and rear Black 32h, one spoke line per wheel ("Silver / 290mm" x 32 ...), build id LL-...-STD
const base = () => loadSample('standard', 'std-steel-wheelset-solid');
const recipeOf = (o) => findStandardStudioRecipe(o).recipe;
const spokes = (o) => o.line_items.filter((l) => l.title === SPOKE);
const set = (l, variant, q, price) => { l.variant_title = variant; l.quantity = q; if (price != null) l.price = price; };
const wheelOf = (l, w) => { l.properties = l.properties.map((p) => (p.name === 'Wheel' ? { ...p, value: w } : p)); };
const notice = (o) => perSpokeLineNotice(o, recipeOf(o));
// the order with Each lines: front 32 Silver, rear 32 Black, unit $1.72
const eachOrder = (f = 32, r = 32, price = '1.72') => { const o = base(); const [fl, rl] = spokes(o); set(fl, 'Silver / Each', f, price); set(rl, 'Black / Each', r, price); o.order_number = 1500; return o; };
const mergedOrder = (q, price = '1.72') => { const o = eachOrder(q, 0, price); const [fl, rl] = spokes(o); wheelOf(fl, 'Front/Rear'); set(fl, 'Silver / Each', q, price); o.line_items = o.line_items.filter((l) => l !== rl); return o; };

test('quantity exactly right: separate Front and Rear lines, and one merged Front/Rear line: nothing', () => {
  assert.deepEqual(notice(eachOrder(32, 32)), []);
  assert.deepEqual(notice(mergedOrder(64)), []);
});

test('Each at quantity 1 on both wheels: one TOO LOW notice per wheel with the missing spokes and the about-$ (31 x $1.72 = $53.32)', () => {
  const n = notice(eachOrder(1, 1));
  assert.equal(n.length, 2);
  for (const part of ['SPOKE LINE QUANTITY TOO LOW', '(order #1500)', SPOKE, 'front wheel', 'needs 32 front spokes', 'has quantity 1', '31 spokes are missing', 'under-charged by about $53.32', '31 x $1.72', 'Ask the customer for the difference or cancel']) assert.ok(n[0].includes(part), `${part}: ${n[0]}`);
  assert.ok(n[1].includes('rear wheel') && n[1].includes('needs 32 rear spokes') && n[1].includes('Black'));
});

test('a merged Front/Rear line: too low (names front + rear), too high, and 1 spoke missing reads "is missing"', () => {
  const low = notice(mergedOrder(2));
  assert.equal(low.length, 1);
  for (const part of ['TOO LOW', 'front and rear wheels', 'needs 32 front + 32 rear = 64 spokes', 'has quantity 2', '62 spokes are missing', 'under-charged by about $106.64']) assert.ok(low[0].includes(part), `${part}: ${low[0]}`);
  const high = notice(mergedOrder(68));
  assert.equal(high.length, 1);
  for (const part of ['SPOKE LINE QUANTITY TOO HIGH', '4 spokes are charged that the build does not use', 'over-charged by about $6.88', '4 x $1.72', 'refund the difference']) assert.ok(high[0].includes(part), `${part}: ${high[0]}`);
  assert.ok(notice(mergedOrder(63))[0].includes('1 spoke is missing'));
});

test('separate lines too high on one wheel only, and colour lines of one wheel that add up', () => {
  const o = eachOrder(32, 36);
  const n = notice(o);
  assert.equal(n.length, 1);
  assert.ok(n[0].includes('TOO HIGH') && n[0].includes('rear wheel') && n[0].includes('4 spokes are charged'));
  const split = eachOrder(32, 32); const f = spokes(split)[0]; const extra = clone(f); set(f, 'Silver / Each', 20); set(extra, 'Black / Each', 12); split.line_items.push(extra);
  assert.deepEqual(notice(split), [], 'a custom-coloured wheel with two colour lines that add up to the count is right');
  set(extra, 'Black / Each', 10);
  const short = notice(split);
  assert.equal(short.length, 1);
  assert.ok(short[0].includes('Silver, Black') && short[0].includes('add up to 30') && short[0].includes('2 spokes are missing'));
});

test('a custom-coloured Standard wheel with ONE Each line (most used colour, quantity = all holes): quiet, and no false "do not match" warning from the Studio check', () => {
  const o = loadSample('standard', 'std-steel-front-32h-3cross-two-colors');
  const sp = o.line_items.filter((l) => l.title === SPOKE);
  assert.equal(sp.length, 2);
  set(sp[0], 'Black / Each', 32, '1.72');
  o.line_items = o.line_items.filter((l) => l !== sp[1]);
  assert.deepEqual(notice(o), []);
  assert.deepEqual(standardWheels(recipeOf(o), null, o).flatMap((w) => w.warnings).filter((w) => /cart spoke lines do not match/.test(w)), []);
  set(sp[0], 'Black / Each', 12);
  assert.equal(notice(o).length, 1, 'a real shortage on that wheel is still caught');
});

test('two builds in one order: each build is judged on its own lines (same _BuildID), a second build never inflates the first build\'s total', () => {
  const o = mergedOrder(64);
  const second = clone(o);
  for (const l of second.line_items) l.properties = l.properties.map((p) => (p.name === '_BuildID' ? { ...p, value: 'LL-OTHER-BUILD' } : p));
  second.line_items = second.line_items.filter((l) => l.title === SPOKE || l.properties.some((p) => p.name === '_is_custom_wheel_build'));
  o.line_items.push(...second.line_items);
  assert.equal(o.line_items.filter((l) => l.title === SPOKE).length, 2);
  assert.deepEqual(notice(o), [], 'build A is right; build B is not judged (extraBuildNotice already says the order has a second build)');
  const bad = mergedOrder(2);
  bad.line_items.push(...second.line_items);
  assert.equal(notice(bad).length, 1, 'build A is wrong: exactly one notice, and build B\'s 64 does not hide it');
});

test('old flat "-" lines, older per-colour length lines, non-spoke lines: never touched', () => {
  const flat = eachOrder(32, 32); const [f, r] = spokes(flat); set(f, 'Silver / -', 1); set(r, 'Black / -', 1);
  assert.deepEqual(notice(flat), []);
  const merged = mergedOrder(2); set(spokes(merged)[0], 'Silver / -', 2);
  assert.deepEqual(notice(merged), [], 'a merged flat line at quantity 2');
  assert.deepEqual(notice(base()), [], 'older length lines');
  const rim = eachOrder(32, 32); const rimLine = rim.line_items.find((l) => /rim|Reserve|Carbon|Aluminum/i.test(l.title) && l.title !== SPOKE) || rim.line_items[1];
  const odd = clone(rim); const stray = clone(rimLine); stray.variant_title = 'Black / Each'; stray.quantity = 1; odd.line_items.push(stray);
  assert.deepEqual(notice(odd), [], 'an Each-looking variant on a line that is not this build\'s spoke product is not judged');
});

test('order with a build and no Each lines, no recipe, no spoke count, no price on the line, odd input', () => {
  assert.deepEqual(perSpokeLineNotice(base(), recipeOf(base())), []);
  assert.deepEqual(perSpokeLineNotice(eachOrder(1, 1), null), [], 'no recipe: no spoke product to compare');
  assert.deepEqual(perSpokeLineNotice(eachOrder(1, 1), {}), []);
  const o = eachOrder(1, 1); const rc = clone(recipeOf(o)); delete rc.specs.frontSpokeCount; delete rc.specs.rearSpokeCount;
  assert.deepEqual(perSpokeLineNotice(o, rc), [], 'the recipe has no spoke count: nothing to compare against');
  const noPrice = eachOrder(1, 32); for (const l of spokes(noPrice)) delete l.price;
  const np = perSpokeLineNotice(noPrice, recipeOf(noPrice));
  assert.equal(np.length, 1);
  assert.ok(np[0].includes('31 spokes are missing') && !/under-charged|\$/.test(np[0]), 'no price on the line: the missing spokes are named, no dollar figure is invented');
  for (const bad of [null, undefined, {}, { line_items: null }, { line_items: [] }, { line_items: [null, 5, 'x'] }, 'text']) assert.deepEqual(perSpokeLineNotice(bad, recipeOf(base())), []);
});

test('never throws: an order whose lines cannot be read gives one neutral line', () => {
  const o = eachOrder(1, 1);
  const hostile = { ...o, line_items: o.line_items.map((l) => ({ ...l })) };
  const target = hostile.line_items.find((l) => l.title === SPOKE);
  Object.defineProperty(target, 'quantity', { get() { throw new Error('boom'); }, enumerable: true });
  const n = perSpokeLineNotice(hostile, recipeOf(o));
  assert.equal(n.length, 1);
  assert.ok(/could not be read/.test(n[0]) && /Check them by hand/.test(n[0]));
});

test('System (I9) path: a System order is untouched (its spoke lines are bundle products with "-" variants, never "Each"), and its own cart check is not affected', () => {
  const o = loadSample('system', 'hydra2-rear-32h-only');
  const rc = findSystemBuildRecipe(o).recipe || findSystemBuildRecipe(o);
  assert.deepEqual(perSpokeLineNotice(o, rc), []);
  const before = systemWheels(rc, null, o).flatMap((w) => w.warnings);
  assert.ok(!before.some((w) => /SPOKE LINE QUANTITY/.test(w)));
  const stray = clone(o); const line = clone(stray.line_items[1]); line.title = 'Some Other Spoke'; line.variant_title = 'Black / Each'; line.quantity = 1; stray.line_items.push(line);
  assert.deepEqual(perSpokeLineNotice(stray, rc), []);
  assert.deepEqual(systemWheels(rc, null, stray).flatMap((w) => w.warnings), before, 'the System cart check ignores a line that is not a System spoke bundle');
});

// ---- whole webhook: the notice reaches the note, the email and the subject; nothing changes without Each lines ----
const TEST_SPOKE = 'Test Spoke CX Straight Pull';
function webhookOrder(variantTitle, front, rear, merged = null, price = '1.00') {
  const o = preconfiguredOrder({ build: preconfiguredBuild() });
  const line = (wheel, q) => ({ id: 15200 + q, title: TEST_SPOKE, name: TEST_SPOKE, variant_title: variantTitle, quantity: q, price, product_id: 805, variant_id: 9105, properties: [{ name: 'Wheel', value: wheel }] });
  if (merged != null) o.line_items.push(line('Front/Rear', merged));
  else { o.line_items.push(line('Front', front)); o.line_items.push(line('Rear', rear)); }
  return o;
}
const runOrder = (o) => runWebhook(INDEX, 'orders/create', o, { mock: createMock({ ...preconfiguredMock(), variantLengths: [250, 310] }) });

test('whole webhook: merged line too LOW and too HIGH reach the note WARNINGS, the red email box and the subject; a correct order and an old flat order stay quiet', async () => {
  const low = await runOrder(webhookOrder('Black / Each', 0, 0, 2));
  assert.equal(low.emails[0].subject, 'ACTION REQUIRED: Spoke Calculation Complete for Order #90301');
  for (const part of ['SPOKE LINE QUANTITY TOO LOW', '#90301', TEST_SPOKE, 'needs 24 front + 24 rear = 48 spokes', 'has quantity 2', '46 spokes are missing', 'under-charged by about $46.00']) assert.ok(low.note.includes(part), `${part} in the note`);
  assert.ok(low.emails[0].html.includes('Check this order by hand') && low.emails[0].html.includes('SPOKE LINE QUANTITY TOO LOW'));
  const high = await runOrder(webhookOrder('Black / Each', 0, 0, 50));
  assert.equal(high.emails[0].subject, 'ACTION REQUIRED: Spoke Calculation Complete for Order #90301');
  assert.ok(high.note.includes('SPOKE LINE QUANTITY TOO HIGH') && high.note.includes('over-charged by about $2.00'));
  for (const quiet of [webhookOrder('Black / Each', 0, 0, 48), webhookOrder('Black / -', 1, 1), webhookOrder('Black / Each', 24, 24)]) {
    const r = await runOrder(quiet);
    assert.equal(r.emails[0].subject, 'Spoke Calculation Complete for Order #90301');
    assert.equal(/SPOKE LINE QUANTITY|Per-spoke line check/.test(r.note + r.emails[0].html), false);
  }
});
