// NIPPLE-PICTURE: every Standard wheel picture (builder email, customer email) draws the nipples, in the color the customer chose at Step 3 (the cart nipple line), also for a one-color
// wheel (#1481: red nipples, Studio opened but no per-spoke edits, studio null). Mixed wheels keep their per-spoke colors (nipple-report.test.js). Picture only: wheel.nipples, the notes,
// the emails' text, the stock and the order sheet do not change (nipple-report.test.js hashes, and the real-order before/after in agent-prompts/data/nipple_picture).
import test from 'node:test';
import assert from 'node:assert/strict';
import { runWebhook, loadSample, createMock, loadMockShopify } from './helpers/webhook-harness.mjs';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildOrderSheet } from '../_lib/order-sheet.js';
import { renderSheetImage } from '../_lib/order-sheet-image.js';
import { runCalculationEngine } from '../api/index.js';
import { findStandardStudioRecipe, standardWheels } from '../_lib/standard-build.js';
import { buildStandardAdditions } from '../_lib/standard-report.js';
import { buildCustomerEmail, renderWheelImages, buildSystemReport } from '../_lib/system-report.js';
import { hexFor } from '../_lib/system-build.js';
import { systemWheels, findSystemBuildRecipe } from '../_lib/system-build.js';
import { nippleInfoFor } from '../_lib/nipple-build.js';
import { NIPPLE_COLORS } from '../_lib/studio-nipples.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const INDEX = path.resolve(here, '..', 'api', 'index.js');
const png = async (svg) => Buffer.from(svg);
const clone = (o) => JSON.parse(JSON.stringify(o));
const order = (name, kind = 'standard') => clone(loadSample(kind, name));
const recipeOf = (o) => findStandardStudioRecipe(o).recipe;
const metafieldsOf = (o) => new Map(Object.entries(o._sample.metafields));
const additions = (o, extra = {}) => buildStandardAdditions({ recipe: recipeOf(o), orderData: o, componentData: metafieldsOf(o), renderPng: png, ...extra });
const hex = (name) => NIPPLE_COLORS.find((c) => c.name === name).hex;
const layer = (svg) => { const m = /<g data-nipples="(\d+)">([\s\S]*?)<\/g>/.exec(svg); return m ? { n: +m[1], body: m[2] } : null; };
const fills = (body) => [...body.matchAll(/fill="(#[0-9a-f]{6})"/gi)].map((m) => m[1].toLowerCase());

// the #1481 shape: one nipple color per wheel (the cart line), studio null
const ONE_COLOR = 'std-steel-wheelset-solid'; // 32h front and rear, one black nipple line each
// findStandardStudioRecipe parses the build property each call: write the changed recipe back into the line item
function withRecipe(o, mutate) {
  const { recipe, lineItem } = findStandardStudioRecipe(o);
  mutate(recipe);
  const prop = lineItem.properties.find((p) => p.name === '_build');
  prop.value = JSON.stringify(recipe);
  return o;
}
const setNipples = (o, front, rear) => withRecipe(o, (r) => {
  for (const [pos, color] of [['front', front], ['rear', rear]]) {
    const c = r.components[pos + 'Nipples'];
    if (c && color) { c.variantTitle = color; c.selectedOptions = [{ name: 'Color', value: color }]; }
  }
});

test('#1481 shape: one red nipple color on both wheels, studio null: every picture draws all its nipples in red, in the builder email pictures and in the customer email pictures', async () => {
  const o = setNipples(order(ONE_COLOR), 'Red', 'Red');
  assert.equal(recipeOf(o).standardStudio.studio == null || recipeOf(o).standardStudio.studio.nipples == null, true, 'no per-spoke nipple data');
  const x = await additions(o);
  assert.equal(x.wheels.every((w) => w.nipples === null), true, 'wheel.nipples stays null for a one-color wheel (the pull text and fee checks read it)');
  assert.equal(x.wheels.every((w) => !!w.nipplePicture), true);
  assert.equal(x.images.length, 2);
  for (const img of x.images) {
    const l = layer(img.svg);
    assert.ok(l, `${img.cid}: nipples drawn`);
    assert.equal(l.n, 32, `${img.cid}: one nipple per spoke`);
    assert.deepEqual([...new Set(fills(l.body))], [hex('Red')], `${img.cid}: all red`);
  }
  // the customer email carries the very same pictures
  const c = buildCustomerEmail({ wheels: x.wheels, images: x.images, orderData: o });
  for (const img of x.images) assert.ok(c.html.includes(`cid:${img.cid}`), img.cid);
  assert.equal(c.images.every((i) => i.svg.includes('data-nipples="32"')), true);
  // no nipple wording appears for it (text unchanged)
  assert.equal(/nipple|pull/i.test(x.noteText), false);
});

test('black, silver and every other color: the chosen color is on every spoke, front and rear can differ, and Black and Silver get the Studio\'s outlines so they stay visible', async () => {
  for (const [front, rear] of [['Black', 'Silver'], ['Silver', 'Black'], ['Gold', 'Turquoise'], ['Black', 'Black']]) {
    const x = await additions(setNipples(order(ONE_COLOR), front, rear));
    const by = (cid) => layer(x.images.find((i) => i.cid === cid).svg);
    assert.deepEqual([...new Set(fills(by('front-all-spokes').body))], [hex(front)], `front ${front}`);
    assert.deepEqual([...new Set(fills(by('rear-all-spokes').body))], [hex(rear)], `rear ${rear}`);
  }
  const black = layer((await additions(setNipples(order(ONE_COLOR), 'Black', 'Black'))).images[0].svg).body;
  assert.equal((black.match(/stroke="#ffffff" stroke-opacity="0.4"/g) || []).length, 32, 'very dark nipples: the pale outline');
  const silver = layer((await additions(setNipples(order(ONE_COLOR), 'Silver', 'Silver'))).images[0].svg).body;
  assert.equal((silver.match(/stroke="#6b6e72"/g) || []).length, 32, 'light nipples: the darker outline');
});

test('24h, 28h, 32h and 36h Standard wheels, Berd and Sapim spokes: all-spokes pictures carry one nipple per spoke, in the cart color, behind the rim', async () => {
  const names = ['std-berd-rear-24h-2cross-custom', 'std-berd-front-24h-radial-solid-purple', 'std-steel-front-28h-3cross-custom', 'std-steel-wheelset-solid', 'std-steel-rear-36h-3cross-custom', 'std-nip-berd5-aluminum-matched'];
  let seen = 0;
  for (const n of names) {
    const o = order(n), x = await additions(o);
    for (const w of x.wheels) {
      const cid = `${w.position}-all-spokes`, img = x.images.find((i) => i.cid === cid);
      assert.ok(img, `${n} ${cid}`);
      const l = layer(img.svg);
      assert.ok(l, `${n} ${cid}: nipples`);
      assert.equal(l.n, w.total, `${n} ${cid}: ${w.total} nipples`);
      const svg = img.svg;
      assert.ok(svg.indexOf('<g data-nipples') > svg.lastIndexOf('<g data-side'), 'after the spokes');
      if (w.nipples) assert.equal(fills(l.body).length, w.total); // mixed: its own per-spoke colors (nipple-report.test.js)
      else assert.deepEqual([...new Set(fills(l.body))], [w.nipplePicture.drive[0].toLowerCase()], `${n} ${cid}: the cart color`);
      seen++;
    }
  }
  assert.ok(seen >= 8);
});

test('mixed wheels (#1479 shape) are drawn exactly as before: per-spoke colors from the saved map, never the cart color', async () => {
  const x = await additions(order('std-nip-master2-front4-silver'));
  const front = layer(x.images.find((i) => i.cid === 'front-all-spokes').svg).body;
  assert.equal(fills(front).filter((f) => f === hex('Silver')).length, 4);
  assert.equal(fills(front).filter((f) => f === hex('Black')).length, 28);
  assert.equal(x.wheels[0].nipplePicture, null, 'a mixed wheel has no one-color picture field');
  assert.ok(x.wheels[0].nipples, 'wheel.nipples is as before');
});

test('a saved nipple map with one color all round is drawn in that color (not the cart color)', async () => {
  const o = withRecipe(order('std-nip-master2-front4-silver'), (r) => {
    const s = r.standardStudio.studio; // make the front map uniform Blue, with the cart line Black
    for (const side of ['drive', 'rotor']) s.nipples.front[side] = s.nipples.front[side].map(() => 'Blue');
  });
  const x = await additions(o);
  assert.equal(x.wheels[0].nipples, null, 'one color on the whole wheel: not "mixed"');
  const l = layer(x.images.find((i) => i.cid === 'front-all-spokes').svg);
  assert.deepEqual([...new Set(fills(l.body))], [hex('Blue')]);
});

test('no nipple component (older order) or no known color: no nipples drawn, as before; pictures under 140 px draw none', async () => {
  const none = withRecipe(order(ONE_COLOR), (r) => { delete r.components.frontNipples; delete r.components.rearNipples; });
  const a = await additions(none);
  assert.equal(a.wheels.every((w) => w.nipplePicture === null), true);
  assert.equal(a.images.some((i) => i.svg.includes('data-nipples')), false);
  const legacy = withRecipe(order(ONE_COLOR), (r) => { r.components.frontNipples.variantTitle = 'Custom Configuration'; r.components.frontNipples.selectedOptions = [{ name: 'Color', value: 'Custom Configuration' }]; });
  const b = await additions(legacy);
  assert.equal(b.wheels[0].nipplePicture, null, 'the legacy placeholder is not a color');
  assert.equal(nippleInfoFor({}, 'front', { drive: { n: 4 }, rotor: { n: 4 } }, null).picture, null);
  const small = await additions(order(ONE_COLOR), { imageWidth: 139 });
  assert.equal(small.images.some((i) => i.svg.includes('data-nipples')), false, 'under 140 px');
});

// SYSTEM FAUX NIPPLES (Jerry, Nov 30): Industry Nine System spokes are one piece (no nipple installed), but the PICTURES draw a nipple at each spoke's rim end in that spoke's own color,
// like the System Studio. Pictures only: no System text, note, sheet field or email line ever says anything about a nipple.
const sysReport = async (name) => { const o = order(name, 'system'); return { o, report: await buildSystemReport({ recipe: findSystemBuildRecipe(o).recipe, orderData: o, renderPng: png }) }; };
const SYSTEM_SAMPLES_FOR_NIPPLES = ['hydra2-wheelset-32f-32r', 'solix-24h-wheelset-front-custom-rear-solid', 'hydra2-front-28h-only'];

test('System (Industry Nine) wheels: every picture draws one nipple per drawn spoke, in that spoke\'s own color, behind the rim (one-color, multi-color, side-only views)', async () => {
  let multi = 0, seen = 0;
  for (const name of SYSTEM_SAMPLES_FOR_NIPPLES) {
    const { report } = await sysReport(name);
    for (const img of report.images) {
      const w = report.wheels.find((x) => x.position === img.position), l = layer(img.svg);
      assert.ok(l, `${name} ${img.cid}: nipples drawn`);
      const want = img.sides.flatMap((s) => w.colors[s].map((c) => (w.hexOf || hexFor)(c).toLowerCase())).sort();
      assert.equal(l.n, want.length, `${name} ${img.cid}: one nipple per drawn spoke`);
      assert.deepEqual(fills(l.body).sort(), want, `${name} ${img.cid}: each nipple in its spoke's color`);
      assert.ok(img.svg.indexOf('<g data-nipples') > img.svg.lastIndexOf('<g data-side'), 'after the spokes, before the rim');
      if (new Set(want).size > 1) multi++;
      seen++;
    }
  }
  assert.ok(seen >= 8 && multi >= 2, `${seen} pictures, ${multi} multi-color`);
});

test('System wheels: no text anywhere says anything about a nipple (internal report, customer email, I9 list, notes) and the wheel objects carry no nipple field', async () => {
  for (const name of SYSTEM_SAMPLES_FOR_NIPPLES) {
    const { o, report } = await sysReport(name);
    const customer = buildCustomerEmail({ wheels: report.wheels, images: report.images, orderData: o });
    for (const [label, s] of [['report html', report.html], ['customer html', customer.html], ['report text', JSON.stringify(report.text || '')], ['customer text', JSON.stringify(customer.text || '')]]) {
      assert.equal(/nipple/i.test(s), false, `${name} ${label}`);
    }
    for (const w of report.wheels) assert.equal(w.nipples === undefined && w.nipplePicture === undefined, true, 'no nipple data on a System wheel');
  }
});

test('System wheels with the faux-nipple switch off (fauxNipples: false, tests only) are drawn exactly as before', async () => {
  const o = order('hydra2-wheelset-32f-32r', 'system'), recipe = findSystemBuildRecipe(o).recipe;
  for (const w of systemWheels(recipe, null, o)) {
    for (const img of (await renderWheelImages({ ...w, rimRing: null, fauxNipples: false }, png, 600)).images) assert.equal(img.svg.includes('data-nipples'), false);
  }
});

// ORDER SHEET: the sheet's own picture (redraw data -> renderSheetImage) draws the same one-color nipples; nothing else on the sheet moves
const sheetOf = (o) => {
  const componentData = metafieldsOf(o), recipe = recipeOf(o);
  return buildOrderSheet({ env: { SPOKE_NUMBERING_TRUDI: 'off' }, orderData: o, componentData, buildReport: runCalculationEngine(recipe, componentData), calculatedAt: '2026-11-30T00:00:00.000Z' });
};
const sheetSvg = async (w, view = 'all') => { let svg = ''; await renderSheetImage({ wheel: w, view, width: 600, renderPng: async (s) => { svg = s; return Buffer.from('PNG'); } }); return svg; };

test('order sheet picture: a one-color wheel draws its nipples in the cart color; only redraw.nipplesHex differs from the old sheet, mixed and no-component wheels are as before', async () => {
  const o = setNipples(order(ONE_COLOR), 'Red', 'Red');
  const s = sheetOf(o);
  for (const w of s.wheels) {
    assert.deepEqual([...new Set([...w.redraw.nipplesHex.drive, ...w.redraw.nipplesHex.rotor])], [hex('Red')], `${w.position} redraw data`);
    const l = layer(await sheetSvg(w));
    assert.ok(l, `${w.position}: nipples drawn on the sheet picture`);
    assert.deepEqual([...new Set(fills(l.body))], [hex('Red')]);
  }
  // the same sheet with the new field removed equals the sheet of the old behaviour (nipplesHex null): nothing else moved
  const old = clone(s); for (const w of old.wheels) w.redraw.nipplesHex = null;
  const keys = (x) => JSON.stringify(x, (k, v) => (k === 'nipplesHex' ? undefined : v));
  assert.equal(keys(old), keys(s));
  // mixed (#1479 shape): the per-spoke map, as before
  const m = sheetOf(order('std-nip-master2-front4-silver')).wheels[0];
  assert.equal(layer(await sheetSvg(m)).n, m.redraw.nipplesHex.drive.length + m.redraw.nipplesHex.rotor.length);
  assert.equal(m.redraw.nipplesHex.drive.concat(m.redraw.nipplesHex.rotor).filter((c) => c.toLowerCase() === hex('Silver')).length, 4);
  // no nipple component: no nipples on the sheet picture, as before
  const none = sheetOf(withRecipe(order(ONE_COLOR), (r) => { delete r.components.frontNipples; delete r.components.rearNipples; }));
  for (const w of none.wheels) { assert.equal(w.redraw.nipplesHex, null); assert.equal(layer(await sheetSvg(w)), null); }
});

test('order sheet picture, System: draws a nipple per spoke in its spoke color; the sheet data and text say nothing about nipples (redraw.nipplesHex stays null)', async () => {
  const s = buildOrderSheet({ orderData: JSON.parse(fs.readFileSync(path.join(here, 'fixtures', 'order-1466.json'), 'utf8')), calculatedAt: '2026-11-30T00:00:00.000Z' });
  for (const w of s.wheels) {
    assert.equal(w.redraw.nipplesHex, null);
    assert.equal(w.redraw.autoValvePhase, false);
    const l = layer(await sheetSvg(w));
    assert.ok(l, `${w.position}: nipples drawn on the sheet picture`);
    assert.equal(l.n, w.total);
    assert.deepEqual(fills(l.body).sort(), [...w.redraw.colorsHex.drive, ...w.redraw.colorsHex.rotor].map((c) => c.toLowerCase()).sort());
  }
  assert.equal(/nipple/i.test(JSON.stringify(s).replace(/"nipplesHex":null/g, '')), false, 'no nipple wording in the sheet (only the old empty data key)');
  // a Standard sheet wheel without nipple data (older order) still draws none
  const none = sheetOf(withRecipe(order(ONE_COLOR), (r) => { delete r.components.frontNipples; delete r.components.rearNipples; }));
  for (const w of none.wheels) { assert.equal(w.redraw.autoValvePhase, true); assert.equal(layer(await sheetSvg(w)), null); }
});


test('whole webhook, both emails: a one-color red Standard build gets red nipples in the builder email AND the customer email pictures, and nothing else changes', async () => {
  const o = setNipples(order(ONE_COLOR), 'Red', 'Red'), base = order(ONE_COLOR);
  const mock = (d) => createMock({ ...loadMockShopify(), metafields: d._sample.metafields, variantColors: ['Black', 'Black Berd', 'White Berd'], variantLengths: [250, 320] });
  const a = await runWebhook(INDEX, 'orders/create', base, { mock: mock(base), env: { SYSTEM_CUSTOMER_EMAIL: 'on' } });
  const b = await runWebhook(INDEX, 'orders/create', o, { mock: mock(o), env: { SYSTEM_CUSTOMER_EMAIL: 'on' } });
  assert.equal(a.status, 200); assert.equal(b.status, 200);
  assert.equal(b.emails.length, 2, 'builder email + customer email');
  for (const e of b.emails) {
    const pics = (e.attachments || []).filter((p) => /all-spokes/.test(p.filename || p.contentId || ''));
    assert.equal(pics.length, 2, 'front and rear pictures attached');
    for (const p of pics) assert.ok(p.content && p.content.length > 1000);
  }
  assert.deepEqual(a.inventoryAdjustments, b.inventoryAdjustments, 'stock unchanged');
  assert.equal(a.emails.map((e) => e.subject).join('|'), b.emails.map((e) => e.subject).join('|'), 'subjects unchanged');
});
