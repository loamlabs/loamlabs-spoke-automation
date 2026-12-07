// I9-BUILD-GUIDE in the order sheet (Dec 7): System wheels carry `guide` { title, lines, side } and the sheet `guideHeading`; the lines are the email block's lines. Nothing else about any sheet changes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildOrderSheet, ORDER_SHEET_VERSION } from '../_lib/order-sheet.js';
import { buildSystemReport } from '../_lib/system-report.js';
import { findSystemBuildRecipe } from '../_lib/system-build.js';
import { GUIDE_HEADING, GUIDE_START, GUIDE_END } from '../_lib/system-build-guide.js';
import { SYSTEM_SAMPLES } from '../samples/index.js';
import { loadMockShopify } from './helpers/webhook-harness.mjs';
import { sheetsNow, fingerprint, AT } from './helpers/golden-sheets.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const golden = JSON.parse(fs.readFileSync(path.join(here, 'fixtures', 'order-sheet-golden-main.json'), 'utf8'));
const order1466 = () => JSON.parse(fs.readFileSync(path.join(here, 'fixtures', 'order-1466.json'), 'utf8'));
const copy = (o) => JSON.parse(JSON.stringify(o));
const quietly = (fn) => { const l = console.log, w = console.warn; console.log = () => {}; console.warn = () => {}; const done = () => { console.log = l; console.warn = w; }; try { const r = fn(); if (r && typeof r.then === 'function') return r.finally(done); done(); return r; } catch (e) { done(); throw e; } };
const metaOf = (o) => new Map(Object.entries(o._sample && o._sample.metafields ? o._sample.metafields : loadMockShopify().metafields));
const withoutGuide = (sheet) => { const s = copy(sheet); delete s.guideHeading; for (const w of s.wheels) delete w.guide; return s; };

// the email block as [{ title, lines }]
const unesc = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
function emailGuide(html) {
  const block = html.slice(html.indexOf(GUIDE_START), html.indexOf(GUIDE_END));
  return [...block.matchAll(/<p><strong>(.*?)<\/strong><br>(.*?)<\/p>/g)].map((m) => ({ title: unesc(m[1]), lines: m[2].split('<br>').map(unesc) }));
}
async function both(order) {
  const componentData = metaOf(order);
  const report = await quietly(() => buildSystemReport({ recipe: findSystemBuildRecipe(order).recipe, orderData: copy(order), componentData, renderPng: async () => Buffer.from('P') }));
  const sheet = quietly(() => buildOrderSheet({ orderData: copy(order), componentData, calculatedAt: AT }));
  return { report, sheet };
}

for (const [what, order, titles] of [
  ['Hydra2 28h front + 32h rear (#1466)', order1466(), ['FRONT  Hydra2 28h', 'REAR  Hydra2 32h']],
  ['Hydra2 32h + 32h', copy(SYSTEM_SAMPLES['hydra2-wheelset-32f-32r']), ['FRONT  Hydra2 32h', 'REAR  Hydra2 32h']],
  ['Hydra2 28h + 32h (sample)', copy(SYSTEM_SAMPLES['hydra2-wheelset-28f-32r']), ['FRONT  Hydra2 28h', 'REAR  Hydra2 32h']],
  ['Solix 24h', copy(SYSTEM_SAMPLES['solix-24h-wheelset-multicolor']), ['FRONT  Solix 24h', 'REAR  Solix 24h']]
]) {
  test(`${what}: the sheet's guide lines equal the email block's lines, wheel for wheel; side is rotor (front) / drive (rear)`, async () => {
    const { report, sheet } = await both(order);
    const email = emailGuide(report.html);
    assert.deepEqual(sheet.wheels.map((w) => w.guide.title), titles);
    assert.deepEqual(sheet.wheels.map((w) => ({ title: w.guide.title, lines: w.guide.lines })), email);
    assert.deepEqual(sheet.wheels.map((w) => w.guide.side), sheet.wheels.map((w) => (w.position === 'front' ? 'rotor' : 'drive')));
    assert.equal(sheet.guideHeading, GUIDE_HEADING); assert.equal(sheet.sheetVersion, ORDER_SHEET_VERSION); assert.equal(sheet.sheetVersion, 3);
    for (const w of sheet.wheels) assert.deepEqual(Object.keys(w.guide), ['title', 'lines', 'side']);
  });
}

test('every System sample gets a guide on every wheel; no new key is called note or customer', () => {
  for (const [name, sample] of Object.entries(SYSTEM_SAMPLES)) {
    const o = copy(sample);
    const sheet = quietly(() => buildOrderSheet({ orderData: o, componentData: metaOf(o), calculatedAt: AT }));
    assert.ok(sheet.wheels.length && sheet.wheels.every((w) => w.guide && w.guide.lines.length), name);
    assert.equal(sheet.guideHeading, GUIDE_HEADING, name);
    assert.equal(/"(note|customer)[A-Za-z]*":/.test(JSON.stringify(sheet.wheels.map((w) => w.guide))), false, name);
  }
});

test('the saved ("as sent") path: the guide is built from the wheels and lengths of the email, and equals the email block', async () => {
  const o = order1466();
  const report = await quietly(() => buildSystemReport({ recipe: findSystemBuildRecipe(o).recipe, orderData: o, renderPng: async () => Buffer.from('P') }));
  const sheet = quietly(() => buildOrderSheet({ orderData: o, calculatedAt: AT, mode: 'as-sent', systemReport: report }));
  assert.deepEqual(sheet.wheels.map((w) => ({ title: w.guide.title, lines: w.guide.lines })), emailGuide(report.html));
});

test('an error inside the guide leaves both keys out; the sheet is otherwise the same', () => {
  const o = order1466();
  const good = quietly(() => buildOrderSheet({ orderData: copy(o), calculatedAt: AT }));
  const broken = quietly(() => buildOrderSheet({ orderData: copy(o), calculatedAt: AT, guideBuilder: () => { throw new Error('boom'); } }));
  assert.equal('guideHeading' in broken, false); assert.ok(broken.wheels.every((w) => !('guide' in w)));
  assert.deepEqual(broken, withoutGuide(good));
  const empty = quietly(() => buildOrderSheet({ orderData: copy(o), calculatedAt: AT, guideBuilder: () => [] }));
  assert.equal('guideHeading' in empty, false);
});

test('NOTHING ELSE CHANGES: #1466 and every System sample, with the two new keys removed, and every Standard sheet as it is, are byte for byte what origin/main bcb6e91 built', () => {
  const sheets = quietly(() => sheetsNow());
  assert.deepEqual(Object.keys(sheets).sort(), Object.keys(golden).sort());
  for (const [name, sheet] of Object.entries(sheets)) {
    if (name.startsWith('standard/')) {
      assert.equal('guideHeading' in sheet, false, name); assert.ok(sheet.wheels.every((w) => !('guide' in w)), name);
      assert.equal(fingerprint(sheet), golden[name], name);
    } else {
      assert.ok(sheet.guideHeading, name);
      assert.equal(fingerprint(withoutGuide(sheet)), golden[name], name);
    }
  }
});
