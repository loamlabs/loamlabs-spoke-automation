// NIPPLE-PER-COUNT: the order engine reads BOTH nipple models. OLD: one nipple line per wheel at the flat per-wheel price ($19.99 / $25.99), quantity 1 (2 on a merged Front/Rear line).
// NEW: builder nipple lines at a per-nipple price (below $2.00, $0.63 / $0.82), quantity = the wheel's hole count, one line per colour on a mixed wheel.
// Whole webhook (real api/index.js, Shopify and Resend mocked) plus the pure functions. The model is read from the order line, so the engine is safe before the switch.
import './helpers/rims-assessed.mjs'; // DOUBLE-SQUARE
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runWebhook, loadSample, createMock, loadMockShopify } from './helpers/webhook-harness.mjs';
import { preconfiguredOrder, preconfiguredMock } from './helpers/preconfigured-order.mjs';
import { findStandardStudioRecipe, standardWheels } from '../_lib/standard-build.js';
import { buildStandardAdditions } from '../_lib/standard-report.js';
import { nippleLineNotice } from '../_lib/order-lines.js';
import { isConvertedNippleLine, isBuilderNippleLine, wheelUsesPerCountNipples, NIPPLE_PRODUCT_IDS } from '../_lib/nipple-lines.js';

const INDEX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'api', 'index.js');
const MASTER2 = 'std-nip-master2-front4-silver', ONE = 'std-nip-one-color-no-fee', BOTH = 'std-nip-both-wheels-painted-both-fees', BERD5 = 'std-nip-berd5-aluminum-matched', NONE = 'std-nip-none-painted';
const clone = (o) => JSON.parse(JSON.stringify(o));
const order = (n) => clone(loadSample('standard', n));
const recipeOf = (o) => findStandardStudioRecipe(o).recipe;
const metafieldsOf = (o) => new Map(Object.entries(o._sample.metafields));
const mockFor = (o) => createMock({ ...loadMockShopify(), metafields: o._sample.metafields, variantColors: ['Black', 'Black Berd', 'White Berd'], variantLengths: [250, 320] });
const png = async (svg) => Buffer.from(svg);
const additions = (o) => buildStandardAdditions({ recipe: recipeOf(o), orderData: o, componentData: metafieldsOf(o), renderPng: png });
const isNip = (li) => /^Sapim (Brass|Aluminum) Nipples$/.test(li.title);
const wheelProp = (li) => (li.properties || []).find((p) => p.name === 'Wheel');
const setWheel = (li, w) => { li.properties = (li.properties || []).map((p) => (p.name === 'Wheel' ? { ...p, value: w } : p)); };
const text = (html) => String(html).replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ').replace(/&times;/g, '×').replace(/&amp;/g, '&').replace(/\s+/g, ' ');

// Replace the nipple line(s) of an order with per-nipple lines: spec = [{ colour, wheel: 'Front'|'Rear'|'Front/Rear', qty }]; unit = 0.63 (Brass) or 0.82 (Aluminum).
function perNipple(o, spec, unit = '0.63', withProductId = true) {
  const template = o.line_items.find(isNip);
  const at = o.line_items.indexOf(template);
  const lines = spec.map((s) => { const li = clone(template); li.variant_title = s.colour; li.price = unit; li.quantity = s.qty; if (withProductId) li.product_id = /Aluminum/.test(li.title) ? NIPPLE_PRODUCT_IDS[1] : NIPPLE_PRODUCT_IDS[0]; setWheel(li, s.wheel); return li; });
  o.line_items = [...o.line_items.slice(0, at), ...lines, ...o.line_items.slice(at + o.line_items.filter(isNip).length)];
  return o;
}
const setSpokeCounts = (o, n) => { // 24h / 32h wheels: edit the _build recipe of the order
  const b = o.line_items.find((li) => (li.properties || []).some((p) => p.name === '_build'));
  const p = b.properties.find((x) => x.name === '_build'); const r = JSON.parse(p.value);
  r.specs.frontSpokeCount = `${n}h`; r.specs.rearSpokeCount = `${n}h`; p.value = JSON.stringify(r); return o;
};
const solid = (n) => perNipple(order(ONE), [{ colour: 'Silver', wheel: 'Front', qty: n }, { colour: 'Black', wheel: 'Rear', qty: n }]);
const notice = (o) => nippleLineNotice(o, recipeOf(o));

/* ------------------------------------------------------------------ detection */

test('detection: a builder nipple line below $2.00 is per-nipple; the flat $19.99 / $25.99 lines, the $0.75 bundle product and other lines are not', () => {
  assert.deepEqual(NIPPLE_PRODUCT_IDS.slice(0, 2), [9737493905715, 9737495216435]);
  assert.equal(isConvertedNippleLine({ product_id: 9737493905715, title: 'Sapim Brass Nipples', price: '0.63' }), true);
  assert.equal(isConvertedNippleLine({ product_id: 9737495216435, title: 'Sapim Aluminum Nipples', price: '0.82' }), true);
  assert.equal(isConvertedNippleLine({ title: 'Sapim Aluminum Nipples', price: '0.82' }), true, 'no product id on the line: the exact builder title decides');
  assert.equal(isConvertedNippleLine({ product_id: 9737493905715, title: 'Sapim Brass Nipples', price: '19.99' }), false, 'old flat line');
  assert.equal(isConvertedNippleLine({ product_id: 9737495216435, title: 'Sapim Aluminum Nipples', price: '25.99' }), false);
  assert.equal(isConvertedNippleLine({ product_id: 1234, title: 'Sapim Aluminum Spoke Nipples - 14G - 16mm - Double Square', price: '0.75' }), false, 'the customer bundle product is not a builder part');
  assert.equal(isConvertedNippleLine({ title: 'Sapim Aluminum Spoke Nipples - 14G - 16mm - Double Square', price: '0.75' }), false);
  assert.equal(isConvertedNippleLine({ product_id: 5, title: 'Custom Nipple Color Configuration', price: '15.00' }), false);
  assert.equal(isConvertedNippleLine({ product_id: 9737493905715, title: 'Sapim Brass Nipples', price: '0.00' }), false, 'a $0 line is not a priced per-nipple line');
  assert.equal(isBuilderNippleLine(null), false);
});

/* ------------------------------------------------------------------ OLD model: nothing changes */

test('OLD model (every existing sample): no notice, the wheel is not per-count, and the report keeps the pull / put-back wording', async () => {
  for (const n of [MASTER2, ONE, BOTH, BERD5, NONE]) {
    const o = order(n);
    assert.deepEqual(notice(o), [], n);
    assert.equal(wheelUsesPerCountNipples(o, 'front') || wheelUsesPerCountNipples(o, 'rear'), false, n);
  }
  const o = order(MASTER2), front = standardWheels(recipeOf(o), metafieldsOf(o), o)[0];
  assert.equal(front.nipples.perCount, false);
  const add = await additions(o);
  assert.ok(add.noteText.includes('NIPPLES TO PULL (the order deducts a full wheel of the nipple color in the cart line only'), 'old wording kept');
  assert.ok(add.noteText.includes('Brass Black ×28 (the cart line\'s color)') && add.noteText.includes('Put 4 Brass Black back.'));
  assert.ok(!/NIPPLES USED|deducted by the order/.test(add.noteText + text(add.html)));
});

test('OLD model with a repaired mixed wheel (one line, quantity = all 32 nipples in the base colour, still the flat price): old wording, no notice', async () => {
  const o = order(MASTER2);
  const li = o.line_items.find(isNip); setWheel(li, 'Front'); li.quantity = 1;
  assert.deepEqual(notice(o), []);
  assert.ok((await additions(o)).noteText.includes('NIPPLES TO PULL'));
});

/* ------------------------------------------------------------------ NEW model */

test('NEW model, mixed front (Black 28 + Silver 4) and solid rear (Black 32): no notice; the report says "Nipples used ... (deducted by the order)" and no pull / put-back text', async () => {
  const o = perNipple(order(MASTER2), [{ colour: 'Black', wheel: 'Front', qty: 28 }, { colour: 'Silver', wheel: 'Front', qty: 4 }, { colour: 'Black', wheel: 'Rear', qty: 32 }]);
  assert.deepEqual(notice(o), []);
  const front = standardWheels(recipeOf(o), metafieldsOf(o), o)[0];
  assert.equal(front.nipples.perCount, true);
  const add = await additions(o);
  assert.ok(add.noteText.includes('NIPPLES USED (each nipple color has its own order line with the real count; nothing to pull or put back):'));
  assert.ok(add.noteText.includes('Front wheel: Nipples used: Brass Black ×28, Silver ×4 (deducted by the order)'), add.noteText);
  assert.ok(text(add.html).includes('NIPPLES USED') && text(add.html).includes('Nipples used: Brass Black ×28, Silver ×4 (deducted by the order)'));
  assert.ok(!/NIPPLES TO PULL|Put \d+ .* back|NOT in the cart line/.test(add.noteText + text(add.html)));
});

test('NEW model, one merged Front/Rear line (both wheels solid, same colour): right total is quiet, wrong totals say TOO LOW / TOO HIGH with the about-$', () => {
  const merged = (q) => { const o = order(ONE); const [a, b] = o.line_items.filter(isNip); a.variant_title = 'Black'; a.price = '0.63'; a.quantity = q; setWheel(a, 'Front/Rear'); o.line_items = o.line_items.filter((l) => l !== b);
    // both wheels Black: make the Studio-free recipe agree by pointing the rear/front nipple component at Black
    const bl = o.line_items.find((li) => (li.properties || []).some((p) => p.name === '_build')); const p = bl.properties.find((x) => x.name === '_build'); const r = JSON.parse(p.value);
    for (const pos of ['front', 'rear']) { r.components[pos + 'Nipples'].variantTitle = 'Black'; r.components[pos + 'Nipples'].selectedOptions = [{ name: 'Color', value: 'Black' }]; } p.value = JSON.stringify(r); o.order_number = 1501; return o; };
  assert.deepEqual(notice(merged(64)), []);
  const low = notice(merged(2));
  assert.equal(low.length, 1);
  for (const part of ['NIPPLE LINE QUANTITY TOO LOW', '(order #1501)', 'front and rear wheels', 'needs 32 front + 32 rear = 64 nipples', 'has quantity 2', '62 nipples are missing', 'under-charged by about $39.06', '62 x $0.63']) assert.ok(low[0].includes(part), `${part}: ${low[0]}`);
  const high = notice(merged(66));
  assert.ok(high[0].includes('NIPPLE LINE QUANTITY TOO HIGH') && high[0].includes('2 nipples are charged that the build does not use') && high[0].includes('over-charged by about $1.26'));
});

test('NEW model, 24h and 32h: the quantity must equal the wheel\'s hole count (24 on a 24h wheel); 32 on a 24h wheel is TOO HIGH by 8', () => {
  assert.deepEqual(notice(setSpokeCounts(solid(24), 24)), []);
  assert.deepEqual(notice(setSpokeCounts(solid(32), 32)), []);
  const n = notice(setSpokeCounts(solid(32), 24));
  assert.equal(n.length, 2);
  assert.ok(n.every((x) => x.includes('NIPPLE LINE QUANTITY TOO HIGH') && x.includes('8 nipples are charged')));
  const low = notice(setSpokeCounts(solid(20), 24));
  assert.ok(low.every((x) => x.includes('TOO LOW') && x.includes('4 nipples are missing')));
});

test('NEW model, two-wheel order with separate lines: each wheel judged on its own lines; one wheel short does not hide in the other\'s surplus', () => {
  const o = perNipple(order(ONE), [{ colour: 'Silver', wheel: 'Front', qty: 32 }, { colour: 'Black', wheel: 'Rear', qty: 36 }]);
  const n = notice(o);
  assert.equal(n.length, 1);
  assert.ok(n[0].includes('rear wheel') && n[0].includes('TOO HIGH') && n[0].includes('4 nipples'));
});

test('colour check: a right total with the wrong colours (Studio says Black 28 + Silver 4, lines say Black 30 + Silver 2) is flagged; the right split is quiet', () => {
  const ok = perNipple(order(MASTER2), [{ colour: 'Black', wheel: 'Front', qty: 28 }, { colour: 'Silver', wheel: 'Front', qty: 4 }, { colour: 'Black', wheel: 'Rear', qty: 32 }]);
  assert.deepEqual(notice(ok), []);
  const bad = perNipple(order(MASTER2), [{ colour: 'Black', wheel: 'Front', qty: 30 }, { colour: 'Silver', wheel: 'Front', qty: 2 }, { colour: 'Black', wheel: 'Rear', qty: 32 }]);
  const n = notice(bad);
  assert.equal(n.length, 1);
  assert.ok(n[0].includes('NIPPLE LINE COLORS DO NOT MATCH THE BUILD') && n[0].includes('Black x28, Silver x4') && n[0].includes('Black x30, Silver x2'), n[0]);
  const allBlack = perNipple(order(MASTER2), [{ colour: 'Black', wheel: 'Front', qty: 32 }, { colour: 'Black', wheel: 'Rear', qty: 32 }]);
  assert.equal(notice(allBlack).length, 1, 'a mixed wheel paid as one colour is flagged');
});

test('a solid wheel must be one line of ITS colour: Silver 32 on a Black wheel is flagged', () => {
  const o = perNipple(order(ONE), [{ colour: 'Black', wheel: 'Front', qty: 32 }, { colour: 'Black', wheel: 'Rear', qty: 32 }]); // the sample's front nipple is Silver
  const n = notice(o);
  assert.equal(n.length, 1);
  assert.ok(n[0].includes('COLORS DO NOT MATCH') && n[0].includes('front wheel'));
});

test('the bundle product and other builds\' lines are never judged', () => {
  const o = solid(32);
  const extra = clone(o.line_items.find(isNip)); extra.title = 'Sapim Aluminum Spoke Nipples - 14G - 16mm - Double Square'; extra.price = '0.75'; extra.quantity = 40; extra.product_id = 777; setWheel(extra, 'Front/Rear'); o.line_items.push(extra);
  assert.deepEqual(notice(o), []);
  const other = clone(o.line_items.find(isNip)); other.quantity = 1; other.properties = [...other.properties.filter((p) => p.name !== '_BuildID'), { name: '_BuildID', value: 'SOMEONE-ELSE' }]; o.line_items.push(other);
  assert.deepEqual(notice(o), [], 'a line of another build is not ours to judge');
});

test('never throws: broken order data gives one neutral sentence or nothing', () => {
  assert.deepEqual(nippleLineNotice(null, null), []);
  assert.deepEqual(nippleLineNotice({ line_items: 'x' }, {}), []);
  assert.doesNotThrow(() => nippleLineNotice({ line_items: [{ title: 'Sapim Brass Nipples', price: '0.63', quantity: 'many', properties: null }] }, { components: { frontNipples: { title: 'Sapim Brass Nipples' } }, specs: { frontSpokeCount: '32h' } }));
});

/* ------------------------------------------------------------------ whole webhook */

test('whole webhook, NEW model right: same inventory adjustments and same spoke lengths as the OLD-model order, no ACTION REQUIRED, "NIPPLES USED" in the note and the builder email', async () => {
  const oldO = order(MASTER2);
  const newO = perNipple(order(MASTER2), [{ colour: 'Black', wheel: 'Front', qty: 28 }, { colour: 'Silver', wheel: 'Front', qty: 4 }, { colour: 'Black', wheel: 'Rear', qty: 32 }]);
  const a = await runWebhook(INDEX, 'orders/create', oldO, { mock: mockFor(oldO) });
  const b = await runWebhook(INDEX, 'orders/create', newO, { mock: mockFor(newO) });
  assert.equal(a.status, 200); assert.equal(b.status, 200);
  assert.deepEqual(a.inventoryAdjustments, b.inventoryAdjustments, 'steel spoke stock: byte-identical');
  const lengths = (note) => note.slice(0, note.indexOf('--------------------------------------------------\nSPOKE COLORS:'));
  assert.equal(lengths(a.note), lengths(b.note), 'spoke lengths and wheel sections: byte-identical');
  assert.ok(!/^ACTION REQUIRED/.test(b.emails[0].subject), b.emails[0].subject);
  assert.ok(a.note.includes('NIPPLES TO PULL') && !a.note.includes('NIPPLES USED'));
  assert.ok(b.note.includes('NIPPLES USED') && b.note.includes('Nipples used: Brass Black ×28, Silver ×4 (deducted by the order)') && !b.note.includes('NIPPLES TO PULL'));
  assert.ok(text(b.emails[0].html).includes('Nipples used: Brass Black ×28, Silver ×4 (deducted by the order)'));
  assert.equal(/NIPPLE LINE/.test(b.note + b.emails[0].html), false);
});

test('whole webhook, one slipped line (a converted variant at quantity 1): NIPPLE LINE QUANTITY TOO LOW in the note WARNINGS, the red box, and ACTION REQUIRED in the subject; stock and lengths unchanged', async () => {
  const good = solid(32), slipped = perNipple(order(ONE), [{ colour: 'Silver', wheel: 'Front', qty: 1 }, { colour: 'Black', wheel: 'Rear', qty: 32 }]);
  slipped.order_number = good.order_number = 90302;
  const a = await runWebhook(INDEX, 'orders/create', good, { mock: mockFor(good) });
  const b = await runWebhook(INDEX, 'orders/create', slipped, { mock: mockFor(slipped) });
  assert.equal(b.status, 200);
  assert.ok(/^ACTION REQUIRED: Spoke Calculation Complete for Order #90302/.test(b.emails[0].subject), b.emails[0].subject);
  assert.ok(b.emails[0].html.includes('Check this order by hand') && b.emails[0].html.includes('NIPPLE LINE QUANTITY TOO LOW') && b.emails[0].html.includes('31 nipples are missing') && b.emails[0].html.includes('$19.53'));
  assert.ok(b.note.includes('NIPPLE LINE QUANTITY TOO LOW'));
  assert.ok(!/^ACTION REQUIRED/.test(a.emails[0].subject));
  assert.deepEqual(a.inventoryAdjustments, b.inventoryAdjustments);
});

test('whole webhook, OLD model order (flat line, quantity 1): no nipple notice, subject unchanged', async () => {
  const o = order(ONE); o.order_number = 90303;
  const r = await runWebhook(INDEX, 'orders/create', o, { mock: mockFor(o) });
  assert.equal(r.status, 200);
  assert.ok(!/^ACTION REQUIRED/.test(r.emails[0].subject));
  assert.equal(/NIPPLE LINE/.test(r.note + r.emails[0].html), false);
});

test('a master / preset order (no nipple lines at all, nipples only in the recipe): no nipple notice, no nipple report, no change', async () => {
  const o = preconfiguredOrder();
  assert.deepEqual(nippleLineNotice(o, JSON.parse(o.line_items[0].properties.find((p) => p.name === '_build').value)), []);
  const r = await runWebhook(INDEX, 'orders/create', o, { mock: createMock(preconfiguredMock()) });
  assert.equal(r.status, 200);
  assert.ok(!/^ACTION REQUIRED/.test(r.emails[0].subject));
  assert.equal(/NIPPLE LINE|NIPPLES USED|NIPPLES TO PULL/.test(r.note + r.emails[0].html), false);
  assert.equal(r.inventoryAdjustments.length, 4, 'the spokes only: the engine still does not deduct nipples for masters (Jerry deducts them by hand)');
});

/* ------------------------------------------------------------------ NIPPLE-LINE-MISSING */
const editRecipe = (o, fn) => {
  const b = o.line_items.find((li) => (li.properties || []).some((p) => p.name === '_build'));
  const p = b.properties.find((x) => x.name === '_build'); const r = JSON.parse(p.value); fn(r, b); p.value = JSON.stringify(r); return o;
};
// ONE is a 32h wheel set in Sapim Brass Nipples: price both wheels per nipple the way the builder saves them
const priced = (o, unitCents = 63) => editRecipe(o, (r) => { for (const pos of ['front', 'rear']) Object.assign(r.components[`${pos}Nipples`], { price: unitCents * 32, perUnit: { unitCents, count: 32 } }); });
const without = (o) => { o.line_items = o.line_items.filter((li) => !isNip(li)); return o; };

test('missing line: a per-nipple wheel set with no nipple line at all is reported once, with the count and the amount', () => {
  const o = without(priced(order(ONE))); o.order_number = 90304;
  const out = notice(o);
  assert.equal(out.length, 1);
  assert.match(out[0], /^NIPPLE LINE MISSING \(order #90304\): Sapim Brass Nipples, front and rear wheels: the build needs 32 front \+ 32 rear = 64 nipples but the order has no nipple line for them/);
  assert.match(out[0], /under-charged by about \$40\.32 \(64 x \$0\.63 before any discount\)/);
});

test('missing line: only the wheel without a line is reported; a merged Front/Rear line covers both', () => {
  const frontOnly = priced(perNipple(order(ONE), [{ colour: 'Silver', wheel: 'Front', qty: 32 }]));
  const out = notice(frontOnly);
  assert.equal(out.length, 1);
  assert.match(out[0], /^NIPPLE LINE MISSING.*rear wheel: the build needs 32 rear nipples but the order has no nipple line for it.*\$20\.16/);
  assert.deepEqual(notice(priced(solid(32))), []);
  const merged = priced(perNipple(order(ONE), [{ colour: 'Black', wheel: 'Front/Rear', qty: 64 }]));
  assert.equal(notice(merged).some((n) => /MISSING/.test(n)), false);
});

test('missing line: a page that counted the nipple once per wheel (price 63, no perUnit) and sent no line is reported too', () => {
  const o = without(editRecipe(order(ONE), (r) => { for (const pos of ['front', 'rear']) r.components[`${pos}Nipples`].price = 63; }));
  assert.match(notice(o).join(' '), /NIPPLE LINE MISSING.*64 nipples/);
});

test('missing line: quiet for flat per-wheel builds, System wheels, preconfigured sets, own / virtual nipples and a wheel the build does not have', () => {
  assert.deepEqual(notice(without(order(ONE))), [], 'flat per-wheel price');
  assert.deepEqual(notice(without(editRecipe(priced(order(ONE)), (r) => { r.system = { any: true }; }))), [], 'I9 System');
  assert.deepEqual(notice(without(editRecipe(priced(order(ONE)), (r, line) => { line.properties.push({ name: '_Preconfigured_Rule', value: 'Any rule' }); }))), [], 'preconfigured one-line set');
  for (const flag of [{ isVirtual: true }, { supplied: true }, { vendor: 'Your Own Component' }]) {
    assert.deepEqual(notice(without(editRecipe(priced(order(ONE)), (r) => { Object.assign(r.components.frontNipples, flag); Object.assign(r.components.rearNipples, flag); }))), [], JSON.stringify(flag));
  }
  const frontBuild = perNipple(order(ONE), [{ colour: 'Silver', wheel: 'Front', qty: 32 }]);
  assert.deepEqual(notice(editRecipe(priced(frontBuild), (r) => { r.buildType = 'Front'; })), [], 'a leftover rear component of a front-only build');
});

test('missing line: another build\'s nipple line does not count for this build', () => {
  const o = priced(solid(32));
  for (const li of o.line_items.filter(isNip)) li.properties = [...li.properties.filter((p) => p.name !== '_BuildID'), { name: '_BuildID', value: 'some-other-build' }];
  assert.match(notice(o).join(' '), /NIPPLE LINE MISSING.*64 nipples/);
});

test('whole webhook, no nipple line: NIPPLE LINE MISSING in the note WARNINGS, the red box, and ACTION REQUIRED in the subject; stock and lengths unchanged', async () => {
  const good = priced(solid(32)), gone = without(priced(order(ONE)));
  good.order_number = gone.order_number = 90305;
  const a = await runWebhook(INDEX, 'orders/create', good, { mock: mockFor(good) });
  const b = await runWebhook(INDEX, 'orders/create', gone, { mock: mockFor(gone) });
  assert.equal(b.status, 200);
  assert.ok(/^ACTION REQUIRED: Spoke Calculation Complete for Order #90305/.test(b.emails[0].subject), b.emails[0].subject);
  assert.ok(b.emails[0].html.includes('Check this order by hand') && b.emails[0].html.includes('NIPPLE LINE MISSING'));
  assert.ok(b.note.includes('NIPPLE LINE MISSING'));
  assert.ok(!/^ACTION REQUIRED/.test(a.emails[0].subject), a.emails[0].subject);
  assert.equal(/NIPPLE LINE/.test(a.note + a.emails[0].html), false);
  assert.deepEqual(a.inventoryAdjustments, b.inventoryAdjustments);
});
