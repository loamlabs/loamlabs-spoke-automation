// STANS-ROWS (Jerry, Nov 7): Stan's Arch MK4 and Flow MK4 29" 32h used to BORROW the Wanderer 29" row (TR309, H2 32h, ERD 600, 299/300). Since 2026-11-14 (Jerry) they are on the offset-aware
// ESTIMATE rule (_lib/rim-length-estimate.js): matched to the same Wanderer row (ERD gap 0, offset gap +0.5 and +1.0), 300 / 300 (the 299 is rounded up: correction +0.04 / +0.09 mm); marked "estimated".
// The data and the internal marker say so; the "check ERD" compare stays quiet at the store ERD 600; ENVE M630, WTB i30 and Light Bicycle AM928 get no row (NOT CALCULATED).
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runWebhook, loadSample, createMock, loadMockShopify } from './helpers/webhook-harness.mjs';
import { chartLengthsForRim, RIM_VARIANT_MAP, CHART_ROWS } from '../_lib/i9-system-chart.js';

const INDEX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'api', 'index.js');
const clone = (o) => JSON.parse(JSON.stringify(o));
const ARCH = '51797701067059', FLOW = '51797701263667', FUSE = '51797702967603';
const MARK = { [ARCH]: 'estimated from I9 Wanderer 29" TR309 (ERD gap 0 mm, offset gap +0.5 mm): verify', [FLOW]: 'estimated from I9 Wanderer 29" TR309 (ERD gap 0 mm, offset gap +1 mm): verify' };
const SRCLINE = "ESTIMATED from I9 System chart 2026, row Wanderer 29\" TR309 (this rim is not in I9's chart)";
const rimComp = (id, title) => ({ variantId: `gid://shopify/ProductVariant/${id}`, title, variantTitle: '29" / 32h / Black', vendor: "Stan's", selectedOptions: [{ name: 'Size', value: '29"' }, { name: 'Spoke Count', value: '32h' }, { name: 'Color', value: 'Black' }] });
function order(rim) {
  const o = clone(loadSample('system', 'hydra2-wheelset-32f-32r')); const p = o.line_items.flatMap((l) => l.properties || []).find((x) => x.name === '_build'); const b = JSON.parse(p.value);
  b.components.frontRim = { ...b.components.frontRim, ...rim }; b.components.rearRim = { ...b.components.rearRim, ...rim }; p.value = JSON.stringify(b); return o;
}
const withErd = (rim, erd) => createMock({ ...loadMockShopify(), metafields: { [rim.variantId]: { rim_erd: erd, rim_spoke_hole_offset: '2.5', _parent_product_id: 'gid://shopify/Product/8482354168115' } } });
const run = (o, mock) => runWebhook(INDEX, 'orders/create', o, mock ? { mock } : undefined);
const mail = (r) => r.emails.map((e) => e.html).join(' ').replace(/<[^>]+>/g, ' ').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' '); // the internal email as text

test('data: both rims are matched to the Wanderer 29" row TR309 (ERD 600, H2 32h, I9 299/300) and carry the estimate 300 / 300 (not "borrowed" any more)', () => {
  const wanderer = CHART_ROWS.findIndex((r) => r.partNumber === 'TR309' && r.hub === 'H2 32h');
  assert.ok(wanderer >= 0 && CHART_ROWS[wanderer].erd === 600 && CHART_ROWS[wanderer].driveColumn === 299 && CHART_ROWS[wanderer].nonDriveColumn === 300);
  for (const [id, name, offGap] of [[ARCH, 'Arch MK4', 0.5], [FLOW, 'Flow MK4', 1]]) {
    assert.equal(RIM_VARIANT_MAP[id].row, wanderer, name); assert.equal(RIM_VARIANT_MAP[id].borrowed, undefined); assert.equal(RIM_VARIANT_MAP[id].estimated.offsetGap, offGap);
    const hit = chartLengthsForRim(`gid://shopify/ProductVariant/${id}`); assert.equal(hit.driveColumn, 300); assert.equal(hit.nonDriveColumn, 300); assert.equal(hit.borrowed, undefined); assert.equal(hit.estimated.gap, 0); assert.match(hit.variantTitle, new RegExp(name));
  }
  // unknown ids stay out; the two 28h MK4 29" variants are no longer "not in the chart": since 2026-11-14 they carry ESTIMATED lengths (nearest I9 H2 28h row, see tests/estimated-lengths.test.js)
  assert.equal(chartLengthsForRim('1'), null, 'unknown ids stay out');
  for (const id of ['51797701034291', '51797701230899']) assert.ok(chartLengthsForRim(id).estimated, 'the 28h MK4 29" variants are estimated, not I9-listed');
});

// SYSTEM-FORMULA (Dec 6): these rims have no I9 chart row, so the lengths come from the formula (L_geo + 2.8 mm, rounded up to a whole mm) from the store ERD and I9's hub numbers
// (the old "estimated from the nearest I9 row" numbers, 300 / 300, are only the fallback when the formula cannot run). Expected values worked out independently:
//   ERD 600: front (Hydra2 Boost front 15x110, crossing 3.5, 16 per side) rotor 297.65 -> 301, drive 299.31 -> 303; rear (Boost 12x148) rotor 298.44 -> 302, drive 296.27 -> 300
//   ERD 604: front 299.63 -> 303 and 301.29 -> 305; rear 300.42 -> 304 and 298.25 -> 302
test('orders: Arch MK4 and Flow MK4 29" 32h on a Hydra2 32h wheel set get the FORMULA lengths (front 301 / 303, rear 302 / 300 at ERD 600), no "estimated" marker, formula source in the internal email', async () => {
  for (const [id, title] of [[ARCH, "Stan's Arch MK4 Alloy Rim"], [FLOW, "Stan's Flow MK4 Alloy Rim"]]) {
    const rim = rimComp(id, title); const r = await run(order(rim), withErd(rim, '600.0'));
    assert.equal(r.status, 200); assert.equal(r.inventoryAdjustments.length, 0);
    const [front, rear] = r.note.split('\n\nREAR   ');
    assert.ok(front.includes('  Rotor side  301 mm:  ') && front.includes('  Drive side  303 mm:  '), `${title} front`); assert.ok(rear.includes('  Rotor side  302 mm:  ') && rear.includes('  Drive side  300 mm:  '), `${title} rear`);
    assert.ok(mail(r).includes("source: formula, this rim is not in I9's chart"), 'formula source line (internal email)');
    assert.ok(mail(r).includes('calculated 297.65 + 2.8') && mail(r).includes('calculated 296.27 + 2.8'), 'the calculated lengths are in the internal email');
    assert.equal(/estimated|Lengths /i.test(r.note.replace(/Lengths not calculated/g, '')), false, 'no "estimated" marker in the note: it is a formula length now');
    assert.ok(r.note.includes('  Rotor side: 16 spokes, 301 mm, Standard'), 'model line in the note');
    assert.equal(/check ERD|store ERD/.test(r.note + mail(r)), false, 'the store ERD is the ERD used: no stale-ERD compare');
  }
});

test('the formula uses the store ERD as it is: at 604 every side is 2 mm longer than at 600 (front 303 / 305, rear 304 / 302), nothing is flagged', async () => {
  const rim = rimComp(ARCH, "Stan's Arch MK4 Alloy Rim"); const r = await run(order(rim), withErd(rim, '604.0'));
  const [front, rear] = r.note.split('\n\nREAR   ');
  assert.ok(front.includes('  Rotor side  303 mm:  ') && front.includes('  Drive side  305 mm:  '), 'front'); assert.ok(rear.includes('  Rotor side  304 mm:  ') && rear.includes('  Drive side  302 mm:  '), 'rear');
  assert.equal(/check ERD|store ERD/.test(r.note + mail(r)), false);
});

test('ENVE M630, WTB i30 and Light Bicycle AM928 (no I9 data) and the other Stan\'s variants stay NOT CALCULATED', async () => {
  for (const [id, title] of [['51000000000001', 'ENVE M630 Rim'], ['51000000000002', 'WTB ST i30 Rim'], ['51000000000003', 'Light Bicycle AM928 Rim'], ['51797699264819', 'Astral Wanderlust GEN2 Alloy Rim 650b (28h variant: no I9 row and no estimate, left without a row by Jerry on 2026-11-15)']]) {
    const r = await run(order(rimComp(id, title))); assert.ok(mail(r).includes('NOT CALCULATED'), title); assert.equal(r.note.includes('NOT CALCULATED'), false, title);
  }
});

test('Arch MK4 as a customer-supplied rim: the formula lengths from the ERD the library holds for it (600) plus the customer-supplied lines', async () => {
  const o = order({ ...rimComp(ARCH, "Stan's Arch MK4 Alloy Rim"), supplied: true });
  const p = o.line_items.flatMap((l) => l.properties || []).find((x) => x.name === '_build'); const b = JSON.parse(p.value); b.customerSupplied = { front: { rim: true, hub: false }, rear: { rim: true, hub: false } }; p.value = JSON.stringify(b);
  const r = await run(o);
  assert.ok(r.note.includes('CUSTOMER-SUPPLIED PARTS: front rim')); assert.ok(r.note.includes('  Rotor side  301 mm:  ')); assert.ok(mail(r).includes("source: formula, this rim is not in I9's chart"));
  void FUSE;
});
