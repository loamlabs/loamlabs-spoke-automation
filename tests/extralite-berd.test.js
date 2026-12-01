// EXTRALITE-BERD (Jerry, Dec 1): (1) custom.berd_length_adjust_mm on a hub variant (or product) is added to the Berd length before rounding; blank = 0; steel never sees it.
// (2) every non-hook-flange Berd wheel carries the line "USE BERD TANGENTIAL STRAIGHT-PULL INSERTS" (note, builder email row); hook flange wheels and steel wheels do not.
// (3) an estimated Extralite hub with Berd spokes prints the Berd wording instead of "may be up to 4 mm long (round lengths UP)"; with steel spokes it prints the old sentence, unchanged.
// Real api/index.js with Shopify and Resend mocked (no network).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runWebhook, createMock } from './helpers/webhook-harness.mjs';
import { preconfiguredOrder, preconfiguredMock, preconfiguredBuild, preconfiguredMetafields, PRE } from './helpers/preconfigured-order.mjs';
import { ESTIMATED_HUB_VARIANTS } from '../_lib/estimated-extralite-hubs.js';
import { hubInputsExtras, estimatedHubLine, BERD_INSERT_LINE, BERD_EXTRALITE_LINE } from '../_lib/hub-order-lines.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const INDEX = path.resolve(here, '..', 'api', 'index.js');
const gid = (id) => `gid://shopify/ProductVariant/${id}`;
const IDS = Object.keys(ESTIMATED_HUB_VARIANTS);
const FRONT_EX = IDS.find((i) => /Front Hub/.test(ESTIMATED_HUB_VARIANTS[i].title)), REAR_EX = IDS.find((i) => /Rear Hub/.test(ESTIMATED_HUB_VARIANTS[i].title));
const OLD_SENTENCE = 'may be up to 4 mm long (round lengths UP until measured)';
const NEW_BERD_LINE = /Berd spoke length follows Extralite's table for Berd with inserts/;

function build({ berd, frontId, rearId }) {
  const b = preconfiguredBuild();
  if (berd) for (const k of ['frontSpokes', 'rearSpokes']) b.components[k] = { ...b.components[k], title: 'Berd PolyLight Spokes', vendor: 'Berd', selectedOptions: [{ name: 'Color', value: 'Black Berd' }, { name: 'Length', value: '-' }] };
  if (frontId) b.components.frontHub = { ...b.components.frontHub, variantId: gid(frontId) };
  if (rearId) b.components.rearHub = { ...b.components.rearHub, variantId: gid(rearId) };
  return b;
}
function metafields({ hubType = 'Straight Pull', frontId, rearId, variantAdjust, productAdjust, berd } = {}) {
  const mf = preconfiguredMetafields();
  if (berd) mf[PRE.spokes] = { ...mf[PRE.spokes], spoke_type: 'Berd', spoke_hub_interface: 'All', deduct_length_stock: 'No' };
  for (const [pos, id] of [['frontHub', frontId], ['rearHub', rearId]]) {
    const src = PRE[pos]; const target = id ? gid(id) : src;
    mf[target] = { ...mf[src], hub_type: hubType };
    if (variantAdjust !== undefined) mf[target].berd_length_adjust_mm = variantAdjust;
    if (productAdjust !== undefined) mf[target].berd_length_adjust_mm = mf[target].berd_length_adjust_mm ?? productAdjust;
  }
  return mf;
}
const run = (opts = {}) => runWebhook(INDEX, 'orders/create', preconfiguredOrder({ build: build(opts) }), { mock: createMock({ ...preconfiguredMock(metafields(opts)), variantColors: ['Black', 'Black Berd'], variantLengths: [250, 330] }) });
const text = (h) => h.replace(/<style[\s\S]*?<\/style>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&#39;|&apos;/g, "'").replace(/\s+/g, ' ');
const berdGeo = (note) => [...note.matchAll(/(Left|Right) \(Raw BERD\): ([\d.]+) mm/g)].map((m) => Number(m[2]));
const summary = (note) => note.split('FINAL SPOKE SUMMARY:\n')[1].split('\n-----')[0];

test('adjust field: blank, 0, text and a hook-style missing value all print today\'s Berd numbers; a number moves the raw Berd length by exactly that much (both sides, both wheels) and the rounded length with it', async () => {
  const ref = await run({ berd: true });
  assert.equal(ref.status, 200); assert.equal(berdGeo(ref.note).length, 4);
  for (const v of ['', '0', '0.0', 'abc']) {
    const r = await run({ berd: true, variantAdjust: v });
    assert.equal(r.note, ref.note, `value "${v}": note byte-identical`);
    assert.equal(r.note.includes('Berd length adjustment'), false);
  }
  for (const adj of ['-5.8', '-2', '1.5']) {
    const r = await run({ berd: true, variantAdjust: adj });
    const a = berdGeo(ref.note), b = berdGeo(r.note);
    b.forEach((x, i) => assert.ok(Math.abs(x - a[i] - Number(adj)) < 0.011, `${adj}: ${a[i]} -> ${x}`));
    assert.equal((r.note.match(/includes this hub's Berd length adjustment of/g) || []).length, 2, 'one line per wheel');
    assert.ok(r.note.includes(`adjustment of ${Number(adj).toFixed(1)} mm`));
    // rounded = round(raw) - 2, as before
    const sum = summary(r.note); const nums = [...sum.matchAll(/12x(\d+)mm/g)].map((m) => Number(m[1]));
    assert.deepEqual(nums, b.map((x) => Math.round(x) - 2));
    assert.equal(r.inventoryAdjustments.length, ref.inventoryAdjustments.length, 'stock logic unchanged');
    assert.deepEqual(r.emails.map((e) => [e.subject, e.to]), ref.emails.map((e) => [e.subject, e.to]));
    assert.ok(text(r.emails[0].html).includes('Berd hub adjustment ' + Number(adj).toFixed(1) + ' mm'), 'a row in the builder email');
  }
});

test('adjust field: only the hub that carries it moves (front hub only); the other wheel is untouched', async () => {
  // (product value versus variant value: fetchComponentData merges the product's metafields first and the variant's over them, the same for every hub field, so the variant wins and a product value is the fallback; nothing new here)
  const ref = await run({ berd: true });
  const mf = metafields({ berd: true });
  mf[PRE.frontHub] = { ...mf[PRE.frontHub], berd_length_adjust_mm: '-3.0' };
  const r = await runWebhook(INDEX, 'orders/create', preconfiguredOrder({ build: build({ berd: true }) }), { mock: createMock({ ...preconfiguredMock(mf), variantColors: ['Black', 'Black Berd'], variantLengths: [250, 330] }) });
  const a = berdGeo(ref.note), b = berdGeo(r.note);
  assert.ok(Math.abs(b[0] - a[0] + 3) < 0.011 && Math.abs(b[1] - a[1] + 3) < 0.011, 'front moved');
  assert.equal(b[2], a[2]); assert.equal(b[3], a[3]);
  assert.equal((r.note.match(/Berd length adjustment/g) || []).length, 1);
});

test('steel spokes: the adjust field is ignored (lengths and note byte-identical), no insert line, old Extralite sentence unchanged', async () => {
  const ref = await run({ berd: false });
  const r = await run({ berd: false, variantAdjust: '-6.0' });
  assert.equal(r.note, ref.note);
  assert.equal(r.note.includes('USE BERD'), false); assert.equal(r.note.includes('Berd length adjustment'), false);
  const ex = await run({ berd: false, frontId: FRONT_EX, rearId: REAR_EX, variantAdjust: '-6.0' });
  assert.equal((ex.note.match(/CHECK BEFORE BUILDING: Extralite hub geometry is estimated/g) || []).length, 2);
  assert.equal((ex.note.match(/may be up to 4 mm long \(round lengths UP until measured\)/g) || []).length, 2, 'steel keeps the old sentence on both wheels');
  assert.equal(ex.note.includes('USE BERD'), false); assert.equal(NEW_BERD_LINE.test(ex.note), false);
});

for (const hubType of ['Straight Pull', 'Classic Flange']) {
  test(`insert line: Berd on a ${hubType} hub carries "${BERD_INSERT_LINE}" on each wheel, under the Hub line, in the note and the builder email; lengths unchanged`, async () => {
    const r = await run({ berd: true, hubType });
    assert.equal(r.status, 200);
    assert.equal((r.note.match(/USE BERD TANGENTIAL STRAIGHT-PULL INSERTS/g) || []).length, 2);
    for (const sec of r.note.split(/FRONT WHEEL|REAR WHEEL/).slice(1)) {
      assert.ok(sec.includes(`\n  ${BERD_INSERT_LINE}\n`));
      assert.ok(sec.indexOf('  Hub:') < sec.indexOf('USE BERD') && sec.indexOf('USE BERD') < sec.indexOf('  Spokes:'));
    }
    assert.equal((text(r.emails[0].html).match(/Berd inserts USE BERD TANGENTIAL STRAIGHT-PULL INSERTS/g) || []).length, 2);
    // removing the new line gives the note of before: nothing else changed
    assert.equal(r.note.replace(/  USE BERD TANGENTIAL STRAIGHT-PULL INSERTS\n/g, '').includes('USE BERD'), false);
    assert.match(r.emails[0].subject, /Order #90301/); assert.equal(/ACTION REQUIRED/.test(r.emails[0].subject), false);
  });
}

test('insert line: not on a Hook Flange hub, not on steel spokes', async () => {
  const hook = await run({ berd: true, hubType: 'Hook Flange' });
  assert.equal(hook.status, 200); assert.equal(hook.note.includes('USE BERD'), false); assert.equal(text(hook.emails[0].html).includes('Berd inserts'), false);
  const steel = await run({ berd: false, hubType: 'Straight Pull' });
  assert.equal(steel.note.includes('USE BERD'), false); assert.equal(text(steel.emails[0].html).includes('Berd inserts'), false);
});

test('Extralite hub + Berd: the Berd wording replaces the "round UP" sentence on that wheel, the insert line is there, the length follows the adjustment; the other wheel (not Extralite) has only the insert line', async () => {
  const r = await run({ berd: true, frontId: FRONT_EX, variantAdjust: '-6.8' });
  const f = r.note.slice(r.note.indexOf('FRONT WHEEL'), r.note.indexOf('REAR WHEEL')), rr = r.note.slice(r.note.indexOf('REAR WHEEL'));
  assert.equal(f.includes(OLD_SENTENCE), false, 'no "round UP" on a Berd wheel'); assert.equal(f.includes('CHECK BEFORE BUILDING'), false);
  assert.ok(NEW_BERD_LINE.test(f)); assert.ok(f.includes(BERD_EXTRALITE_LINE));
  assert.ok(f.indexOf(BERD_INSERT_LINE) < f.indexOf("Berd spoke length follows") && f.indexOf("Berd spoke length follows") < f.indexOf('  Spokes:'));
  assert.equal(NEW_BERD_LINE.test(rr), false); assert.ok(rr.includes(BERD_INSERT_LINE));
  assert.equal(r.note.includes(OLD_SENTENCE), false);
  const t = text(r.emails[0].html);
  assert.equal(t.includes('round lengths UP'), false);
  assert.ok(/Hub note: Front hub: Berd spoke length follows Extralite's table/.test(t), 'the Hub note at the top uses the Berd wording');
  // both Extralite
  const both = await run({ berd: true, frontId: FRONT_EX, rearId: REAR_EX, variantAdjust: '-5.7' });
  assert.equal((both.note.match(new RegExp(NEW_BERD_LINE.source, 'g')) || []).length, 2); assert.equal(both.note.includes(OLD_SENTENCE), false);
});

test('unit: hubInputsExtras with and without the Berd context; estimatedHubLine keeps the steel sentence for the default call', () => {
  const hub = { variantId: gid(REAR_EX), title: 'Extralite HyperSmart 3+ Rear Hub', variantTitle: '28h / Black / 12x148mm (Boost)' };
  const other = { variantId: PRE.rearHub, title: 'Test Hub', variantTitle: '24h / Black' };
  assert.ok(/round lengths UP/.test(estimatedHubLine(REAR_EX)) && /round lengths UP/.test(hubInputsExtras(hub, undefined).hubEstimate), 'steel / no context: unchanged');
  assert.equal('berdInsertNote' in hubInputsExtras(hub, undefined), false); assert.equal('berdAdjust' in hubInputsExtras(hub, undefined), false);
  const x = hubInputsExtras(hub, undefined, { berd: true, hubType: 'Straight Pull', berdAdjust: -5.7 });
  assert.equal(x.hubEstimate, BERD_EXTRALITE_LINE); assert.equal(x.berdInsertNote, BERD_INSERT_LINE); assert.equal(x.berdAdjust, -5.7);
  const o = hubInputsExtras(other, undefined, { berd: true, hubType: 'Classic Flange', berdAdjust: 0 });
  assert.equal(o.berdInsertNote, BERD_INSERT_LINE); assert.equal('hubEstimate' in o, false); assert.equal('berdAdjust' in o, false);
  const h = hubInputsExtras(other, undefined, { berd: true, hubType: 'Hook Flange', berdAdjust: 0 });
  assert.equal('berdInsertNote' in h, false);
  assert.deepEqual(hubInputsExtras(other, undefined, { berd: true, hubType: 'Hook Flange', berdAdjust: NaN }), h);
});

test('the 22 values file: one value per Extralite hub variant, all negative, in the range found from the table', () => {
  const csv = fs.readFileSync(path.join(here, '..', 'data', 'extralite-source', 'EXTRALITE_BERD_ADJUST_VALUES.csv'), 'utf8').trim().split('\n');
  const rows = csv.slice(1).map((l) => l.split(','));
  assert.equal(rows.length, 22);
  assert.deepEqual(rows.map((r) => r[0]).sort(), IDS.slice().sort());
  for (const r of rows) { const v = Number(r[5]); assert.ok(v < -3 && v > -8, `${r[0]} ${v}`); }
});
