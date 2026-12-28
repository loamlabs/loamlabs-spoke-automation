// LONG-SPOKE-FEE: one "Long Spoke Cutting" fee per wheel that needs a spoke over the vendor's length (310 mm). The engine checks the cart line (ACTION REQUIRED in the builder email)
// and lists the spokes to cut to order, by colour. Nothing of it goes into the order note.
import './helpers/rims-assessed.mjs'; // DOUBLE-SQUARE
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runWebhook, loadSample, loadMockShopify, createMock } from './helpers/webhook-harness.mjs';
import { parseFeeSetting, longSpokeFee, longFeeUnits, checkLongSpokeFee, addCutToOrderSection, LONG_FEE_TITLE } from '../_lib/long-spoke-fee.js';

const INDEX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'api', 'index.js');
const clone = (o) => JSON.parse(JSON.stringify(o));
const ALPINA = 'gid://shopify/ProductVariant/7001';
const SAPIM = 'gid://shopify/ProductVariant/7002';
const feeVariant = (id, vendor, price = '15.00', over = '310') => ({ id, title: vendor, price, selectedOptions: [{ name: 'Title', value: vendor }], overMm: over === null ? null : { value: over } });
const PRODUCT = (variants = [feeVariant(ALPINA, 'Alpina')]) => ({ id: 'gid://shopify/Product/700', title: LONG_FEE_TITLE, status: 'ACTIVE', variants: { nodes: variants } });
const SETTING = () => parseFeeSetting(PRODUCT());

/* ------------------------------------------------------------------ the rule for one wheel */

test('rule: over 310 is a fee, 310 itself is not; either side counts; one unit per wheel', () => {
  const fee = (lengths) => longSpokeFee({ lengths, vendor: 'Alpina', setting: SETTING() });
  assert.equal(fee([310, 310]).status, 'none');
  assert.equal(fee([290, 288]).status, 'none');
  for (const l of [[312, 310], [310, 312], [338, 336]]) assert.deepEqual(fee(l), { status: 'fee', variantId: ALPINA, vendor: 'Alpina', amount: 15, quantity: 1, overMm: 310, longest: Math.max(...l) });
});

test('rule: vendor match ignores case and spaces; a vendor with no variant (Berd, Sapim) has no fee and no warning', () => {
  assert.equal(longSpokeFee({ lengths: [320, 320], vendor: ' alpina ', setting: SETTING() }).status, 'fee');
  for (const vendor of ['Berd', 'Sapim']) assert.equal(longSpokeFee({ lengths: [320, 322], vendor, setting: SETTING() }).status, 'none', vendor);
});

test('rule: amount and length come from the vendor\'s own variant, so a new vendor needs no code', () => {
  const setting = parseFeeSetting(PRODUCT([feeVariant(ALPINA, 'Alpina'), feeVariant(SAPIM, 'Sapim', '20.00', '300')]));
  assert.deepEqual([302, 312].map((n) => longSpokeFee({ lengths: [n, n], vendor: 'Sapim', setting }).amount), [20, 20]);
  assert.equal(longSpokeFee({ lengths: [302, 302], vendor: 'Alpina', setting }).status, 'none');
});

test('rule: a setting that cannot be read is a warning, never a guess; it only speaks up when a length is over 310', () => {
  const bad = [
    parseFeeSetting(null), parseFeeSetting({ variants: { nodes: [] } }), undefined,
    parseFeeSetting(PRODUCT([feeVariant(ALPINA, 'Alpina', '15.00', null)])),
    parseFeeSetting(PRODUCT([feeVariant(ALPINA, 'Alpina', '0.00')])),
    parseFeeSetting(PRODUCT([feeVariant(ALPINA, 'Alpina'), feeVariant(SAPIM, 'Alpina')]))
  ];
  bad.forEach((setting, i) => {
    const r = longSpokeFee({ lengths: [322, 320], vendor: 'Alpina', setting });
    assert.equal(r.status, 'unknown', String(i)); assert.ok(r.warning, String(i)); assert.equal(r.amount, undefined);
  });
  assert.equal(longSpokeFee({ lengths: [290, 292], vendor: 'Alpina', setting: parseFeeSetting(null) }).status, 'none');
  assert.equal(longSpokeFee({ lengths: [322, 322], vendor: '', setting: SETTING() }).status, 'unknown');
  assert.equal(longSpokeFee({ lengths: [], vendor: 'Alpina', setting: SETTING() }).status, 'unknown');
});

/* ------------------------------------------------------------------ the cart's lines */

const line = (wheel, q = 1, o = {}) => ({ title: LONG_FEE_TITLE, variant_title: 'Alpina', variant_id: 7001, price: '15.00', quantity: q, properties: [{ name: '_BuildID', value: 'B1' }, ...(wheel ? [{ name: 'Wheel', value: wheel }] : [])], ...o });
const orderWith = (...lines) => ({ line_items: [{ title: 'Custom Wheel Build', quantity: 1, properties: [{ name: '_is_custom_wheel_build', value: 'true' }, { name: '_BuildID', value: 'B1' }] }, ...lines] });
const count = (r) => [r.units.front.length, r.units.rear.length, r.loose.length];

test('lines: Front, Rear, and the merged Front/Rear line with quantity 2', () => {
  const both = { front: ALPINA, rear: ALPINA };
  assert.deepEqual(count(longFeeUnits(orderWith(line('Front'), line('Rear')), both, SETTING())), [1, 1, 0]);
  assert.deepEqual(count(longFeeUnits(orderWith(line('Front/Rear', 2)), both, SETTING())), [1, 1, 0]);
  assert.deepEqual(count(longFeeUnits(orderWith(line('Front/Rear', 1)), both, SETTING())), [1, 0, 0]);
  assert.deepEqual(count(longFeeUnits(orderWith(line('Front/Rear', 1)), { rear: ALPINA }, SETTING())), [0, 1, 0]);
  assert.deepEqual(count(longFeeUnits(orderWith(line('Front/Rear', 3)), both, SETTING())), [1, 1, 1]);
  assert.deepEqual(count(longFeeUnits(orderWith(line(null)), both, SETTING())), [0, 0, 1]);
  assert.deepEqual(count(longFeeUnits(orderWith(line('Front', 1, { properties: [{ name: '_BuildID', value: 'OTHER' }, { name: 'Wheel', value: 'Front' }] })), both, SETTING())), [0, 0, 0]);
  assert.deepEqual(count(longFeeUnits(orderWith(line('Front', 1, { title: 'Renamed' })), both, SETTING())), [1, 0, 0]); // found by variant id
});

/* ------------------------------------------------------------------ the order check */

const wheel = (l, r) => ({ calculationSuccessful: true, lengths: { left: { rounded: l }, right: { rounded: r } } });
const recipe = (vendor = 'Alpina') => ({
  buildType: 'Wheel Set', specs: { frontSpokeCount: '32h', rearSpokeCount: '32h' },
  components: Object.fromEntries(['front', 'rear'].map((p) => [p + 'Spokes', { title: 'Alpina Extralight Round J-Bend', vendor, variantId: 'S', selectedOptions: [{ name: 'Color', value: 'Black' }] }]))
});
const check = (order, report, o = {}) => checkLongSpokeFee({ orderData: order, buildRecipe: o.recipe || recipe(), buildReport: report, setting: o.setting || SETTING() });
const LONG_SET = () => ({ front: wheel(320, 322), rear: wheel(322, 320) });

test('check: wheel set with both wheels long and a quantity-2 line: no notice, both wheels listed to cut', () => {
  const r = check(orderWith(line('Front/Rear', 2)), LONG_SET());
  assert.deepEqual(r.notices, []);
  assert.deepEqual(r.cuts.map((c) => [c.position, c.rows.map((x) => `${x.side} ${x.count}x${x.length} ${x.color}`)]),
    [['front', ['left 16x320 Black', 'right 16x322 Black']], ['rear', ['left 16x322 Black', 'right 16x320 Black']]]);
});

test('check: one wheel over, one under: one fee, only that wheel listed; the fee on the short wheel is not expected', () => {
  const report = { front: wheel(290, 292), rear: wheel(312, 310) };
  const ok = check(orderWith(line('Rear')), report);
  assert.deepEqual(ok.notices, []);
  assert.deepEqual(ok.cuts.map((c) => [c.position, c.rows.map((x) => `${x.side} ${x.count}x${x.length}`)]), [['rear', ['left 16x312']]]); // the 310 side is stocked
  const wrongWheel = check(orderWith(line('Front')), report).notices;
  assert.equal(wrongWheel.length, 2);
  assert.match(wrongWheel[0], /^LONG SPOKE FEE NOT EXPECTED: Front wheel \(290 \/ 292 mm\)/);
  assert.match(wrongWheel[1], /^LONG SPOKE FEE MISSING: Rear wheel \(312 \/ 310 mm, Alpina spokes over 310 mm\).*\$15\.00/);
});

test('check: missing, extra, twice, wrong variant, wrong amount, loose line', () => {
  const one = (order, report = { front: wheel(320, 322) }, o) => check(order, report, o).notices;
  assert.match(one(orderWith())[0], /^LONG SPOKE FEE MISSING/);
  assert.match(one(orderWith(line('Front')), { front: wheel(290, 290) })[0], /^LONG SPOKE FEE NOT EXPECTED/);
  assert.match(one(orderWith(line('Front', 2)))[0], /^LONG SPOKE FEE CHARGED TWICE/);
  assert.match(one(orderWith(line('Front', 1, { variant_id: 7002, variant_title: 'Sapim' })))[0], /^LONG SPOKE FEE WRONG: /);
  assert.match(one(orderWith(line('Front', 1, { price: '12.00' })))[0], /^LONG SPOKE FEE WRONG AMOUNT: .*\$12\.00.*\$15\.00/);
  assert.match(one(orderWith(line('Front'), line(null)))[0], /^LONG SPOKE FEE NOT EXPECTED: the order has 1 more/);
  assert.match(one(orderWith(line('Front'), line('Rear')))[0], /^LONG SPOKE FEE NOT EXPECTED: .*no rear wheel/);
});

test('check: vendor with no fee variant (Berd): nothing, and a fee line there is not expected', () => {
  const o = { recipe: recipe('Berd') };
  const r = check(orderWith(), LONG_SET(), o);
  assert.deepEqual([r.notices, r.cuts], [[], []]);
  assert.match(check(orderWith(line('Front')), LONG_SET(), o).notices[0], /^LONG SPOKE FEE NOT EXPECTED/);
});

test('check: fee product unreadable: a notice for each long wheel, nothing listed, nothing for short wheels', () => {
  const setting = parseFeeSetting(null);
  const r = check(orderWith(line('Front/Rear', 2)), LONG_SET(), { setting });
  assert.equal(r.notices.length, 2);
  assert.match(r.notices[0], /^LONG SPOKE FEE NOT CHECKED: Front wheel \(320 \/ 322 mm\): the fee setting could not be read .*The order has 1 "Long Spoke Cutting" unit/);
  assert.deepEqual(r.cuts, []);
  assert.deepEqual(check(orderWith(), { front: wheel(290, 292), rear: wheel(290, 292) }, { setting }).notices, []);
});

test('check: a wheel whose lengths were not calculated: silent without a fee line, "not verified" with one', () => {
  const report = { front: { calculationSuccessful: false, error: 'own hub' } };
  assert.deepEqual(check(orderWith(), report).notices, []);
  assert.match(check(orderWith(line('Front')), report).notices[0], /^LONG SPOKE FEE NOT VERIFIED/);
});

test('check: never throws on bad data', () => {
  assert.doesNotThrow(() => checkLongSpokeFee({}));
  assert.match(checkLongSpokeFee({ buildReport: { front: { calculationSuccessful: true, lengths: {} } }, setting: SETTING() }).notices[0], /could not run/);
});

test('block: nothing to cut leaves the email byte for byte', () => {
  assert.equal(addCutToOrderSection('<div class="container">x</div>', []), '<div class="container">x</div>');
  assert.equal(addCutToOrderSection('<div class="container">x</div>', undefined), '<div class="container">x</div>');
});

/* ------------------------------------------------------------------ through the webhook */

const ERD_LONG = 662; // gives 322 / 324 mm class lengths on the sample hub; 596 gives about 290
function longOrder(name, { vendor = 'Alpina', fees = [] } = {}) {
  const o = clone(loadSample('standard', name));
  const build = o.line_items.find((li) => li.properties?.some((p) => p.name === '_build'));
  const p = build.properties.find((x) => x.name === '_build');
  const r = JSON.parse(p.value);
  const buildId = build.properties.find((x) => x.name === '_BuildID').value;
  for (const pos of ['front', 'rear']) {
    const s = r.components[pos + 'Spokes'];
    if (!s) continue;
    for (const li of o.line_items) if (li.title === s.title) li.title = li.name = 'Alpina Extralight Round J-Bend';
    s.title = 'Alpina Extralight Round J-Bend'; s.vendor = vendor;
  }
  p.value = JSON.stringify(r);
  fees.forEach(([w, q]) => o.line_items.push({ id: 990000 + q, title: LONG_FEE_TITLE, name: LONG_FEE_TITLE, variant_title: 'Alpina', variant_id: 7001, price: '15.00', quantity: q, properties: [{ name: '_BuildID', value: buildId }, { name: 'Wheel', value: w }] }));
  return { order: o, recipe: r };
}
function mockFor(recipe, { front = ERD_LONG, rear = ERD_LONG, product = PRODUCT() } = {}) {
  const data = loadMockShopify();
  data.variantLengths = [230, 340];
  for (const [pos, erd] of [['front', front], ['rear', rear]]) {
    const rim = recipe.components[pos + 'Rim'];
    if (!rim) continue;
    const id = rim.variantId;
    const other = recipe.components[(pos === 'front' ? 'rear' : 'front') + 'Rim'];
    if (other && other.variantId === id && front !== rear) throw new Error('the sample uses one rim for both wheels');
    data.metafields[id] = { ...data.metafields[id], rim_erd: String(erd) };
  }
  data.longSpokeFee = product;
  return createMock(data);
}
const run = async (order, mock) => {
  const res = await runWebhook(INDEX, 'orders/create', order, { mock });
  assert.equal(res.emails.length, 1);
  return { ...res, subject: res.emails[0].subject, html: res.emails[0].html };
};
const FEE_TEXT = /Long Spoke|LONG SPOKE|Cut to order|cut to order/i;

test('webhook: both wheels long with the quantity-2 line: no action, the block lists both wheels, the note says nothing, stock taken as usual', async () => {
  const { order, recipe: r } = longOrder('steel-jbend-wheelset', { fees: [['Front/Rear', 2]] });
  const res = await run(order, mockFor(r));
  assert.deepEqual(res.calls.longFeeQueries, ['long-spoke-cutting']);
  assert.doesNotMatch(res.subject, /ACTION REQUIRED/);
  assert.match(res.html, /Cut to order \(spokes over 310 mm\)/);
  assert.match(res.html, /<strong>Front wheel<\/strong>/); assert.match(res.html, /<strong>Rear wheel<\/strong>/);
  assert.doesNotMatch(res.html, /LONG SPOKE FEE/);
  assert.doesNotMatch(res.note, FEE_TEXT);
  assert.equal(res.inventoryAdjustments.length, 4);
});

test('webhook: long wheels and no fee line: ACTION REQUIRED in the email only', async () => {
  const { order, recipe: r } = longOrder('steel-jbend-wheelset');
  const res = await run(order, mockFor(r));
  assert.match(res.subject, /^ACTION REQUIRED: /);
  assert.match(res.html, /LONG SPOKE FEE MISSING: Front wheel/); assert.match(res.html, /LONG SPOKE FEE MISSING: Rear wheel/);
  assert.doesNotMatch(res.note, FEE_TEXT);
});

test('webhook: front long, rear normal (non-Studio build): one fee, only the front listed', async () => {
  const { order, recipe: r } = longOrder('steel-jbend-wheelset', { fees: [['Front', 1]] });
  const res = await run(order, mockFor(r, { rear: 596 }));
  assert.doesNotMatch(res.subject, /ACTION REQUIRED/);
  assert.match(res.html, /<strong>Front wheel<\/strong>/);
  assert.doesNotMatch(res.html, /<strong>Rear wheel<\/strong> \(Alpina/);
});

test('webhook: two-colour Studio wheel: split by the Studio counts per side, with the stock warning; the colour fee is untouched', async () => {
  const { order, recipe: r } = longOrder('std-steel-front-32h-3cross-two-colors', { fees: [['Front', 1]] });
  const res = await run(order, mockFor(r));
  assert.doesNotMatch(res.subject, /ACTION REQUIRED/);
  const block = res.html.slice(res.html.indexOf('Cut to order'), res.html.indexOf('Spoke Report for Order'));
  const rows = [...block.matchAll(/<tr><td>(Left|Right)<\/td><td><strong>(\d+) x (\d+)mm<\/strong><\/td><td>(\w+)<\/td><\/tr>/g)].map((m) => `${m[1]} ${m[2]} ${m[4]}`);
  assert.deepEqual(rows.sort(), ['Left 10 Silver', 'Left 6 Black', 'Right 10 Black', 'Right 6 Silver']); // the sample's maps: rotor 10 Silver + 6 Black, drive 10 Black + 6 Silver
  assert.match(block, /Stock was taken from the cart color \(Black\)/);
  assert.doesNotMatch(res.note, FEE_TEXT);
});

test('webhook: no variant for the vendor (Berd product setting without a Sapim variant): silent', async () => {
  const { order, recipe: r } = longOrder('steel-jbend-wheelset', { vendor: 'Sapim' });
  const res = await run(order, mockFor(r));
  assert.doesNotMatch(res.html, FEE_TEXT); assert.doesNotMatch(res.subject, /ACTION REQUIRED/);
});

test('webhook: fee product unreadable: long wheels are flagged, short wheels are not', async () => {
  const a = longOrder('steel-jbend-wheelset', { fees: [['Front/Rear', 2]] });
  const long = await run(a.order, mockFor(a.recipe, { product: null }));
  assert.match(long.subject, /^ACTION REQUIRED: /);
  assert.match(long.html, /LONG SPOKE FEE NOT CHECKED/);
  assert.doesNotMatch(long.note, FEE_TEXT);
  const b = longOrder('steel-jbend-wheelset');
  const short = await run(b.order, mockFor(b.recipe, { front: 596, rear: 596, product: null }));
  assert.doesNotMatch(short.html, FEE_TEXT); assert.doesNotMatch(short.subject, /ACTION REQUIRED/);
});

test('webhook: an ordinary order is the same email with or without the fee product', async () => {
  const order = loadSample('standard', 'steel-jbend-wheelset');
  const withProduct = createMock({ ...loadMockShopify(), longSpokeFee: PRODUCT() });
  const a = await run(clone(order), withProduct), b = await run(clone(order), createMock(loadMockShopify()));
  assert.equal(a.html, b.html); assert.equal(a.subject, b.subject); assert.equal(a.note, b.note);
});
