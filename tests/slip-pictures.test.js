// SLIP-PICTURES: the wheel page images for the customer's packing slip. Run with: npm test   (no network: a fake Shopify and made-up samples; no customer data)
//  - when: only an order with a Custom Nipple / Custom Spoke Color Configuration line ("Long Spoke Cutting" does not count); the flag SLIP_PICTURES is OFF unless exactly "on"
//  - what: one page image per wheel (both wheels), the words taken from the report code, the all-spokes picture seen from the high-tension side, text drawn with the bundled font (system fonts OFF), size and fit
//  - the Shopify side: exact file names, REPLACE, tag only after the file is READY and is exactly the file just drawn, failures leave no tag, re-delivery does nothing
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runWebhook, loadSample, createMock, loadMockShopify } from './helpers/webhook-harness.mjs';
import { makeFakeShopify, makeClock, fakePng } from './helpers/fake-files-shopify.mjs';
import { findStandardStudioRecipe, standardWheels } from '../_lib/standard-build.js';
import { findSystemBuildRecipe, systemWheels } from '../_lib/system-build.js';
import { buildStandardAdditions } from '../_lib/standard-report.js';
import { buildCustomerEmail, renderWheelImages } from '../_lib/system-report.js';
import { svgToPng } from '../_lib/wheel-png.js';
import {
  slipEnabled, qualifiesForSlipPictures, fileNameFor, TAGS, PAGE_WIDTH, MAX_HEIGHT_RATIO, pageModel, pageTexts, drawSlipPage, allSpokesCaption, runSlipPictures, slipFontFiles, fileMismatch, FEE_LINE_RE
} from '../_lib/slip-pictures.js';

const INDEX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'api', 'index.js');
const clone = (o) => JSON.parse(JSON.stringify(o));
const withIds = (o, n) => { o.order_number = n; o.name = `#${n}`; o.id = n; o.admin_graphql_api_id = `gid://shopify/Order/${n}`; return o; };
const std = (name, n = 1479) => withIds(clone(loadSample('standard', name)), n);
const sys = (name, n = 1466) => withIds(clone(loadSample('system', name)), n);
const stdWheels = (o) => standardWheels(findStandardStudioRecipe(o).recipe, new Map(Object.entries(o._sample.metafields)), o);
const sysWheels = (o) => systemWheels(findSystemBuildRecipe(o).recipe, null, o);
const BOTH = 'std-nip-both-wheels-painted-both-fees', NIP_ONLY = 'std-nip-master2-front4-silver', SOLID = 'std-steel-wheelset-solid', NOFEE = 'std-nip-one-color-no-fee';
const text = (html) => String(html).replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ').replace(/&times;/g, '×').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/\s+/g, ' ');
const stub = async (w) => ({ position: w.position, png: fakePng(PAGE_WIDTH, 1800, `page-${w.position}`), width: PAGE_WIDTH, height: 1800 });
const NO_PRICE = /\$|\bprice|discount|% off|\bsave\b|\bfree\b|\bbest\b|cheapest|\bSystem\b|Industry Nine|Studio/i;

async function run(order, wheels, shopOpts = {}, deps = {}) {
  const shop = makeFakeShopify(shopOpts), clock = makeClock(), logs = [];
  const r = await runSlipPictures({ orderData: order, wheels }, { gql: shop.gql, fetchImpl: shop.fetchImpl, draw: stub, force: true, sleep: clock.sleep, now: clock.now, log: (l) => logs.push(l), ...deps });
  return { r, shop, logs, clock };
}

/* ------------------------------------------------------------------ the switch and the rule */

test('the flag is OFF unless it is exactly "on"; off means nothing is drawn, uploaded or tagged', async () => {
  for (const v of [undefined, '', 'off', 'ON', 'true', '1', ' on', 'on ', 'dry-run']) assert.equal(slipEnabled({ SLIP_PICTURES: v }), false, String(v));
  assert.equal(slipEnabled({ SLIP_PICTURES: 'on' }), true);
  assert.equal(slipEnabled({}), false);
  const shop = makeFakeShopify(); let drew = 0;
  const r = await runSlipPictures({ orderData: std(BOTH), wheels: stdWheels(std(BOTH)) }, { env: {}, gql: shop.gql, fetchImpl: shop.fetchImpl, draw: async () => { drew++; throw new Error('must not draw'); } });
  assert.equal(r.skipped, 'off'); assert.equal(drew, 0); assert.deepEqual(shop.state.events, []);
});

test('only an order with a nipple or spoke colour fee line qualifies; Long Spoke Cutting alone does not', () => {
  assert.equal(qualifiesForSlipPictures(std(BOTH)), true, 'both fees');
  assert.equal(qualifiesForSlipPictures(std(NIP_ONLY)), true, 'nipple fee only');
  assert.equal(qualifiesForSlipPictures(sys('hydra2-front-28h-only')), true, 'System, spoke fee');
  for (const n of [NOFEE, SOLID]) assert.equal(qualifiesForSlipPictures(std(n)), false, n);
  assert.equal(qualifiesForSlipPictures(sys('solix-24h-wheelset-both-solid-black')), false, 'System, no fee line');
  const longOnly = std(NOFEE); longOnly.line_items.push({ title: 'Long Spoke Cutting', name: 'Long Spoke Cutting - 312 mm', variant_title: '312mm', quantity: 1, properties: [] });
  assert.equal(qualifiesForSlipPictures(longOnly), false, 'Long Spoke Cutting only');
  const both = clone(longOnly); both.line_items.push({ title: 'Custom Nipple Color Configuration', name: 'Custom Nipple Color Configuration - Mixed nipple colors', quantity: 2, properties: [] });
  assert.equal(qualifiesForSlipPictures(both), true, 'Long Spoke Cutting plus a colour fee');
  assert.equal(qualifiesForSlipPictures({}), false); assert.equal(qualifiesForSlipPictures(null), false);
  assert.ok(!FEE_LINE_RE.test('Long Spoke Cutting'));
});

test('file names and tags are exactly what the template reads', () => {
  assert.equal(fileNameFor(1479, 'front'), 'slip-1479-front.png'); assert.equal(fileNameFor('1479', 'rear'), 'slip-1479-rear.png');
  assert.deepEqual(TAGS, { front: 'slip-picture-front', rear: 'slip-picture-rear' });
});

/* ------------------------------------------------------------------ the page */

test('a mixed spokes + mixed nipples order: a page per wheel, 1400 px wide, fits one letter page, same words as the Standard email', async () => {
  const o = std(BOTH), wheels = stdWheels(o);
  const extra = await buildStandardAdditions({ recipe: findStandardStudioRecipe(o).recipe, orderData: o, componentData: new Map(Object.entries(o._sample.metafields)), renderPng: async () => Buffer.from('x') });
  const email = text(extra.html);
  for (const w of wheels) {
    const page = await drawSlipPage(w);
    assert.equal(page.png.readUInt32BE(16), PAGE_WIDTH); assert.equal(page.png.readUInt32BE(20), page.height);
    assert.ok(page.height <= PAGE_WIDTH * MAX_HEIGHT_RATIO + 1, `${w.position}: ${page.height} px high`);
    const model = pageModel(w); assert.equal(model.style, 'standard');
    assert.ok(model.nipples, 'mixed nipples: the nipple block is on the page');
    for (const t of pageTexts(model)) assert.ok(email.includes(t), `${w.position}: the email has "${t}"`);
    assert.ok(/WHEEL NIPPLES \(/.test(model.nipples.heading));
    assert.ok(!pageTexts(model).some((t) => /fee/i.test(t)), 'no nipple colour fee row on the page');
    assert.ok(!NO_PRICE.test(pageTexts(model).join(' ') + ' ' + page.picture.caption), 'no price or brand words');
    assert.match(page.picture.caption, /all spokes, .* facing you$/, 'a mixed wheel shows ALL its spokes, with the side facing you named');
    assert.ok(!/spokes only/.test(page.picture.caption));
  }
});

test('the picture faces the HIGH-tension side (front = rotor / left side, rear = drive side) and shows ALL spokes; one-colour wheels the same', async () => {
  const [front, rear] = stdWheels(std(BOTH));
  assert.equal((await drawSlipPage(front)).picture.caption, 'Front wheel, all spokes, left side facing you');
  assert.equal((await drawSlipPage(rear)).picture.caption, 'Rear wheel, all spokes, drive side facing you');
  assert.equal(allSpokesCaption({ position: 'front' }), 'Front wheel, all spokes, rotor side facing you', 'System wheels (no side words): the side names the email already uses');
  assert.equal(allSpokesCaption({ position: 'rear', sideLabels: { drive: 'Right side', rotor: 'Left side' } }), 'Rear wheel, all spokes, right side facing you');
  const solid = stdWheels(std(SOLID));
  for (const w of solid) { const p = await drawSlipPage(w); assert.equal(p.picture.caption, `${w.position === 'front' ? 'Front' : 'Rear'} wheel, all spokes, ${w.position === 'front' ? 'left' : 'drive'} side facing you`); assert.ok(p.model.solidLine.startsWith(`${w.label} wheel: all `)); assert.ok(!p.model.nipples); }
});

// the wheel drawing handed to the renderer (the page's picture), looked at as SVG: spokes per side group, in paint order
async function wheelDrawing(w) {
  const seen = []; // the renderer is handed the email's three drawings in turn; the page uses the first (all spokes)
  const page = await drawSlipPage(w, { renderWheelPng: async (s, o) => { seen.push(s); return svgToPng(s, o); } });
  const svg = seen[0];
  return { page, svg, groups: [...svg.matchAll(/<g data-side="(drive|rotor)">([\s\S]*?)<\/g>/g)].map((m) => ({ side: m[1], lines: [...m[2].matchAll(/<line [^>]*stroke="([^"]+)" stroke-width="([\d.]+)"/g)].map((l) => ({ stroke: l[1], width: Number(l[2]) })) })) };
}
const spokesOf = (g) => g.lines.filter((l, i) => i % 2 === 1); // each spoke = an edge line then its colour line

test('ALL SPOKES: both sides are drawn (not just the facing side), the far side first and the facing side on top, every spoke in its own colour, none thinner or faded', async () => {
  const o = std(BOTH);
  for (const w of stdWheels(o)) {
    const { svg, groups, page } = await wheelDrawing(w);
    const high = w.position === 'front' ? 'rotor' : 'drive', low = high === 'rotor' ? 'drive' : 'rotor';
    assert.deepEqual(groups.map((g) => g.side), [low, high], `${w.position}: far side under, facing (high-tension) side on top`);
    for (const g of groups) {
      const sp = spokesOf(g);
      assert.equal(sp.length, w.config[g.side].n, `${w.position} ${g.side}: ${sp.length} spokes drawn`);
      assert.equal(g.lines.length, sp.length * 2);
      // colours: the set of spoke colours drawn equals the colours of the order for that side
      const want = w.colors[g.side].map((c) => (w.hexOf || ((x) => x))(c).toLowerCase()).sort();
      assert.deepEqual(sp.map((l) => l.stroke.toLowerCase()).sort(), want, `${w.position} ${g.side}: each spoke keeps its colour`);
      assert.equal(new Set(sp.map((l) => l.width)).size, 1, 'every spoke has the same width');
    }
    assert.equal(groups[0].lines[1].width, groups[1].lines[1].width, 'far side as thick as the near side');
    assert.ok(!/opacity/.test(svg.replace(/<g data-nipples[\s\S]*?<\/g>/, '')), 'no spoke is faded (only the nipples carry their own pale outline)');
    assert.ok(groups[0].lines.length + groups[1].lines.length === (w.config.drive.n + w.config.rotor.n) * 2);
    assert.ok(page.height <= PAGE_WIDTH * MAX_HEIGHT_RATIO + 1);
    assert.ok(new RegExp(`data-roll="${w.position === 'front' ? 'ccw' : 'cw'}"`).test(svg), 'the rolling arrow is there, same direction as before');
  }
});

test('ALL SPOKES: #1479-like orders show every spoke (front 12 + 12 = 24), System pages and one-colour wheels too', async () => {
  const [front] = stdWheels(std(BOTH));
  const f = await wheelDrawing(front);
  assert.equal(f.groups.reduce((n, g) => n + spokesOf(g).length, 0), front.config.drive.n + front.config.rotor.n);
  assert.ok(f.groups.every((g) => spokesOf(g).length > 0), 'no side is missing');
  for (const w of stdWheels(std(SOLID))) { const d = await wheelDrawing(w); assert.equal(d.groups.length, 2, 'a one-colour wheel now shows both sides too'); assert.equal(d.groups.reduce((n, g) => n + spokesOf(g).length, 0), w.config.drive.n + w.config.rotor.n); }
  for (const w of sysWheels(sys('hydra2-bundle-front-custom-rear-solid'))) { const d = await wheelDrawing(w); assert.equal(d.groups.length, 2); assert.ok(d.page.picture.caption.endsWith('facing you')); assert.match(d.page.picture.caption, /all spokes/); }
});

test('the emails are untouched by the all-spokes page: the email still draws its side-only pictures with its own captions', async () => {
  const [front] = stdWheels(std(BOTH));
  const r = await renderWheelImages(front, async (s, o) => svgToPng(s, o), 400);
  assert.deepEqual(r.images.map((i) => i.cid), ['front-all-spokes', 'front-rotor-only', 'front-drive-only']);
  assert.deepEqual(r.images.map((i) => i.caption), ['Front wheel, all spokes (left side view)', 'Front wheel, left side spokes only', 'Front wheel, right side spokes only']);
});

test('one-colour wheels with a fee line on nipples only: both wheels get a page, a nipple table only where the nipple colours are mixed', async () => {
  const o = std(NIP_ONLY), wheels = stdWheels(o);
  assert.equal(wheels.length, 2);
  const models = wheels.map(pageModel);
  assert.ok(models.some((m) => m.nipples), 'the mixed-nipple wheel has its nipple block');
  assert.ok(models.some((m) => !m.nipples), 'the other wheel has none');
  for (const w of wheels) { const p = await drawSlipPage(w); assert.ok(p.png.length > 1000); }
});

test('System: same headings and table as the customer System email, both wheels (one may be one colour), never the words System / Industry Nine', async () => {
  const o = sys('hydra2-bundle-front-custom-rear-solid'), wheels = sysWheels(o);
  assert.equal(wheels.length, 2);
  const customer = buildCustomerEmail({ wheels, images: [], orderData: o });
  const email = text(customer.html);
  const pages = [];
  for (const w of wheels) {
    const p = await drawSlipPage(w); pages.push(p);
    assert.equal(p.model.style, 'system'); assert.equal(p.model.subheading, 'Spoke Colors'); assert.equal(p.model.nipples, null);
    for (const t of pageTexts(p.model)) assert.ok(email.includes(t), `the customer email has "${t}"`);
    assert.ok(!NO_PRICE.test(pageTexts(p.model).join(' ') + ' ' + p.picture.caption));
    assert.ok(p.height <= PAGE_WIDTH * MAX_HEIGHT_RATIO + 1);
  }
  assert.ok(pages.some((p) => p.model.solidLine), 'the one-colour wheel has its "all <colour>" line');
  assert.ok(pages.some((p) => !p.model.solidLine), 'the mixed wheel has none');
});

test('TEXT IS DRAWN with the bundled font and system fonts OFF: the same page without the font has no text at all', async () => {
  const { Resvg } = await import('@resvg/resvg-js');
  const [front] = stdWheels(std(BOTH));
  const page = await drawSlipPage(front);
  const files = await slipFontFiles();
  assert.equal(files.length, 2);
  const ink = (font) => { const r = new Resvg(page.svg, { fitTo: { mode: 'width', value: PAGE_WIDTH }, background: '#ffffff', font }); const px = r.render().pixels; let n = 0; const W = r.width; for (let y = 70; y < 150; y++) for (let x = 80; x < 1320; x++) { const i = (y * W + x) * 4; if (px[i] < 110 && px[i + 3] > 0) n++; } return n; };
  const withFont = ink({ fontFiles: files, loadSystemFonts: false, defaultFontFamily: 'Noto Sans' });
  const noFont = ink({ loadSystemFonts: false });
  assert.ok(withFont > 3000, `heading ink with the font: ${withFont}`);
  assert.equal(noFont, 0, 'without the bundled font the heading would be empty (the failure this test guards against on a server without fonts)');
  const again = new Resvg(page.svg, { fitTo: { mode: 'width', value: PAGE_WIDTH }, background: '#ffffff', font: { fontFiles: files, loadSystemFonts: false, defaultFontFamily: 'Noto Sans' } }).render().asPng();
  assert.equal(Buffer.compare(Buffer.from(again), page.png), 0, 'the saved image is exactly that rendering');
});

test('long colour lists and a long product name wrap or shrink: nothing runs past the right margin', async () => {
  const { Resvg } = await import('@resvg/resvg-js');
  const [front] = stdWheels(std(BOTH)); const w = clone(front);
  w.hexOf = front.hexOf; w.nipples = front.nipples;
  const names = ['Oriole Orange', 'Martin Purple', 'Rich Black Berd', 'Mint Green', 'Sunset Pink', 'Electric Teal', 'Polished Silver', 'Midnight Blue', 'Brushed Gold', 'Arctic White'];
  const list = names.map((c, i) => ({ color: c, n: i + 1 }));
  w.counts = { drive: list, rotor: list, all: list }; w.spokeProduct = 'Sapim Super Extra Long Product Name Aero Bladed Spokes Special Edition J-Bend Version Two';
  const page = await drawSlipPage(w);
  const font = { fontFiles: await slipFontFiles(), loadSystemFonts: false, defaultFontFamily: 'Noto Sans' };
  const r = new Resvg(page.svg, { fitTo: { mode: 'width', value: PAGE_WIDTH }, background: '#ffffff', font }); const px = r.render().pixels;
  let overflow = 0; for (let y = 0; y < r.height; y++) for (let x = 1330; x < PAGE_WIDTH; x++) { const i = (y * r.width + x) * 4; if (px[i] < 200) overflow++; }
  assert.equal(overflow, 0, 'right margin is clean');
  assert.ok(page.model.rows[0].list.length === 10);
});

/* ------------------------------------------------------------------ Shopify: upload, wait, tag */

test('a qualifying order: both files uploaded under the exact names with REPLACE, each tag added only AFTER its file is READY', async () => {
  const o = std(BOTH), { r, shop } = await run(o, stdWheels(o));
  assert.equal(r.ok, true); assert.deepEqual(r.tagged.sort(), ['front', 'rear']); assert.deepEqual(r.failed, []);
  assert.deepEqual([...shop.state.files.keys()].sort(), ['slip-1479-front.png', 'slip-1479-rear.png']);
  assert.deepEqual(shop.state.modes, ['REPLACE', 'REPLACE']);
  assert.deepEqual(shop.tagsOf(o.admin_graphql_api_id).sort(), ['slip-picture-front', 'slip-picture-rear']);
  for (const pos of ['front', 'rear']) {
    const ev = shop.state.events, tag = ev.indexOf(`tag slip-picture-${pos}`), ready = ev.map((e, i) => (e.startsWith(`file-state slip-1479-${pos}.png`) ? i : -1)).filter((i) => i >= 0);
    assert.ok(tag > ev.indexOf(`file-create slip-1479-${pos}.png`), 'tag after the file was created');
    assert.ok(ready.length >= 2 && tag > ready[ready.length - 1], 'tag after the last status check (the file was PROCESSING first, then READY)');
  }
});

test('System order: same job, files named after the order number', async () => {
  const o = sys('hydra2-wheelset-32f-32r', 1466), { r, shop } = await run(o, sysWheels(o));
  assert.equal(r.ok, true); assert.deepEqual([...shop.state.files.keys()].sort(), ['slip-1466-front.png', 'slip-1466-rear.png']);
});

test('a one-wheel order makes only that wheel\'s file and tag', async () => {
  const o = sys('hydra2-front-28h-only', 1470), { r, shop } = await run(o, sysWheels(o));
  assert.deepEqual(r.tagged, ['front']); assert.deepEqual([...shop.state.files.keys()], ['slip-1470-front.png']); assert.deepEqual(shop.tagsOf(o.admin_graphql_api_id), ['slip-picture-front']);
  const o2 = std('std-berd-rear-custom-two-painted', 1471), b = await run(o2, stdWheels(o2));
  assert.deepEqual(b.r.tagged, ['rear']); assert.deepEqual(b.shop.tagsOf(o2.admin_graphql_api_id), ['slip-picture-rear']);
});

test('no fee line, Long Spoke Cutting only, a cancelled order: nothing is called at all', async () => {
  for (const [label, o] of [['no fee', std(NOFEE)], ['no fee, solid', std(SOLID)]]) { const { r, shop } = await run(o, stdWheels(o)); assert.equal(r.skipped, 'no color fee line', label); assert.deepEqual(shop.state.events, [], label); }
  const lsc = std(NOFEE); lsc.line_items.push({ title: 'Long Spoke Cutting', quantity: 1, properties: [] });
  const a = await run(lsc, stdWheels(lsc)); assert.equal(a.r.skipped, 'no color fee line'); assert.deepEqual(a.shop.state.events, []);
  const c1 = std(BOTH); c1.cancelled_at = '2026-12-09T10:00:00Z';
  const b = await run(c1, stdWheels(c1)); assert.equal(b.r.skipped, 'cancelled'); assert.deepEqual(b.shop.state.events, []);
  const c2 = std(BOTH), d = await run(c2, stdWheels(c2), { cancelledAt: '2026-12-09T10:00:00Z' }); assert.equal(d.r.skipped, 'cancelled'); assert.ok(!d.shop.state.events.some((e) => e.startsWith('staged')));
});

test('a re-delivered orders/create does nothing: a wheel that already has its tag is left alone', async () => {
  const o = std(BOTH), gid = o.admin_graphql_api_id;
  const both = await run(o, stdWheels(o), { orderTags: { [gid]: ['slip-picture-front', 'slip-picture-rear', 'other'] } });
  assert.equal(both.r.skipped, 'already tagged'); assert.deepEqual(both.r.already.sort(), ['front', 'rear']); assert.deepEqual(both.shop.state.events, ['order-state']);
  const one = await run(o, stdWheels(o), { orderTags: { [gid]: ['slip-picture-front'] } });
  assert.deepEqual(one.r.tagged, ['rear']); assert.deepEqual(one.r.already, ['front']); assert.deepEqual([...one.shop.state.files.keys()], ['slip-1479-rear.png']);
});

test('an upload that fails leaves NO tag for that wheel (one log line); the other wheel is not affected', async () => {
  const o = std(BOTH), { r, shop, logs } = await run(o, stdWheels(o), { failUpload: 'slip-1479-rear.png' });
  assert.deepEqual(r.tagged, ['front']); assert.equal(r.failed.length, 1); assert.equal(r.failed[0].position, 'rear'); assert.equal(r.ok, false);
  assert.deepEqual(shop.tagsOf(o.admin_graphql_api_id), ['slip-picture-front']);
  assert.equal(logs.filter((l) => /rear NOT tagged/.test(l)).length, 1);
  assert.ok(!shop.state.events.some((e) => e.startsWith('file-create slip-1479-rear')), 'the file was never created');
});

test('every other failure leaves no tag: staged upload refused, no permission (access denied), file processing failed, tag refused, order unreadable', async () => {
  const cases = [['staged refused', { failStaged: true }, /staged upload refused/], ['no write_files permission', { failFileCreate: true }, /Access denied/], ['processing failed', { failProcessing: true }, /could not process/], ['tag refused', { tagError: true }, /tag was refused/]];
  for (const [label, opts, why] of cases) {
    const o = std(BOTH), { r, shop } = await run(o, stdWheels(o), opts);
    assert.deepEqual(r.tagged, [], label); assert.equal(r.failed.length, 2, label); assert.ok(why.test(r.failed[0].error), `${label}: ${r.failed[0].error}`);
    if (label !== 'tag refused') assert.deepEqual(shop.tagsOf(o.admin_graphql_api_id), [], label);
  }
  const o = std(BOTH), { r, shop } = await run(o, stdWheels(o), { orderReadFails: true });
  assert.ok(r.error); assert.deepEqual(shop.state.events, ['order-state'], 'nothing uploaded when the live tags cannot be read');
});

test('a file that never becomes ready gets no tag and one log line each (waits up to the limit, no longer)', async () => {
  const o = std(BOTH), { r, shop, logs, clock } = await run(o, stdWheels(o), { neverReady: true }, { readyTimeoutMs: 35000, pollMs: 2000 });
  assert.deepEqual(r.tagged, []); assert.equal(r.failed.length, 2); assert.match(r.failed[0].error, /not ready/);
  assert.deepEqual(shop.tagsOf(o.admin_graphql_api_id), []);
  assert.equal(logs.filter((l) => /NOT tagged/.test(l)).length, 2);
  assert.ok(clock.at() >= 35000 && clock.at() <= 40000, `waited ${clock.at()} ms in the fake clock`);
});

test('REPEAT UPLOAD of the same name: REPLACE keeps the name and the wheel is tagged only for the new picture', async () => {
  const o = std(BOTH), shop = makeFakeShopify({ readyAfter: 0 }), clock = makeClock();
  const draw1 = async (w) => ({ position: w.position, png: fakePng(PAGE_WIDTH, 1800, 'first'), width: PAGE_WIDTH, height: 1800 });
  const draw2 = async (w) => ({ position: w.position, png: fakePng(PAGE_WIDTH, 1800, 'second, a bit longer'), width: PAGE_WIDTH, height: 1800 });
  const base = { gql: shop.gql, fetchImpl: shop.fetchImpl, force: true, sleep: clock.sleep, now: clock.now, log: () => {} };
  const a = await runSlipPictures({ orderData: o, wheels: stdWheels(o) }, { ...base, draw: draw1 }); assert.equal(a.ok, true);
  const b = await runSlipPictures({ orderData: o, wheels: stdWheels(o) }, { ...base, draw: draw2, redo: true });
  assert.equal(b.ok, true); assert.equal(shop.state.files.size, 2, 'still two files, none renamed');
  assert.deepEqual(shop.state.modes, ['REPLACE', 'REPLACE', 'REPLACE', 'REPLACE']);
  assert.equal(shop.state.files.get('slip-1479-front.png').bytes.length, fakePng(PAGE_WIDTH, 1800, 'second, a bit longer').length, 'the file holds the new picture');
});

test('if Shopify renames the file instead of replacing it, NO tag: the template would still point at the old picture', async () => {
  const o = std(BOTH), shop = makeFakeShopify({ readyAfter: 0, appendOnDuplicate: true }), clock = makeClock(), logs = [];
  const base = { gql: shop.gql, fetchImpl: shop.fetchImpl, force: true, sleep: clock.sleep, now: clock.now, log: (l) => logs.push(l), draw: stub };
  const a = await runSlipPictures({ orderData: o, wheels: stdWheels(o) }, base); assert.equal(a.ok, true, 'a first upload has no duplicate');
  shop.state.tags[o.admin_graphql_api_id] = [];
  const b = await runSlipPictures({ orderData: o, wheels: stdWheels(o) }, { ...base, redo: true });
  assert.deepEqual(b.tagged, []); assert.equal(b.failed.length, 2); assert.match(b.failed[0].error, /its name is "slip-1479-(front|rear)_[0-9a-f]+\.png", not "slip-1479-(front|rear)\.png"/);
  assert.deepEqual(shop.tagsOf(o.admin_graphql_api_id), []);
});

test('if the replaced file still shows the OLD picture (older size), the tag waits until the new one shows; past the limit, no tag', async () => {
  const mk = async (readyTimeoutMs) => {
    const o = std(BOTH), shop = makeFakeShopify({ readyAfter: 0, staleFor: 4 }), clock = makeClock();
    const base = { gql: shop.gql, fetchImpl: shop.fetchImpl, force: true, sleep: clock.sleep, now: clock.now, log: () => {}, readyTimeoutMs, pollMs: 2000 };
    const d = (tag) => async (w) => ({ position: w.position, png: fakePng(PAGE_WIDTH, 1800, tag), width: PAGE_WIDTH, height: 1800 });
    await runSlipPictures({ orderData: o, wheels: stdWheels(o) }, { ...base, draw: d('old') });
    shop.state.tags[o.admin_graphql_api_id] = [];
    return runSlipPictures({ orderData: o, wheels: stdWheels(o) }, { ...base, draw: d('a new and longer picture'), redo: true });
  };
  const patient = await mk(35000); assert.equal(patient.ok, true, 'tagged once the new picture showed');
  const impatient = await mk(5000); assert.deepEqual(impatient.tagged, []); assert.match(impatient.failed[0].error, /older picture/);
});

test('fileMismatch: name, size and dimensions must all be exactly the file just drawn', () => {
  const png = fakePng(1400, 1800, 'x'), good = { image: { url: 'https://cdn.shopify.com/s/files/1/0001/files/slip-1479-front.png?v=123', width: 1400, height: 1800 }, originalSource: { fileSize: png.length } };
  assert.equal(fileMismatch(good, 'slip-1479-front.png', png, { width: 1400, height: 1800 }), null);
  assert.match(fileMismatch({ ...good, image: { ...good.image, url: 'https://cdn.shopify.com/x/slip-1479-front_9f2.png?v=1' } }, 'slip-1479-front.png', png, { width: 1400, height: 1800 }), /name/);
  assert.match(fileMismatch({ ...good, originalSource: { fileSize: png.length + 1 } }, 'slip-1479-front.png', png, { width: 1400, height: 1800 }), /size/);
  assert.match(fileMismatch({ ...good, image: { ...good.image, height: 1700 } }, 'slip-1479-front.png', png, { width: 1400, height: 1800 }), /1400x1700/);
  assert.match(fileMismatch({ image: null }, 'slip-1479-front.png', png, null), /no picture address/);
  assert.equal(fileMismatch({ image: good.image, originalSource: null }, 'slip-1479-front.png', png, null), null, 'no size in the answer: name and dimensions decide');
});

test('runSlipPictures never throws, whatever breaks', async () => {
  const o = std(BOTH), wheels = stdWheels(o);
  const boom = async () => { throw new Error('everything is down'); };
  const a = await runSlipPictures({ orderData: o, wheels }, { gql: boom, fetchImpl: boom, force: true, log: () => {} }); assert.ok(a.error);
  const b = await runSlipPictures({ orderData: o, wheels }, { force: true, log: () => {} }); assert.ok(b.error, 'no Admin API helper');
  const c = await runSlipPictures(null, { force: true, log: () => {} }); assert.ok(c.skipped || c.error);
  const noId = clone(o); delete noId.admin_graphql_api_id; delete noId.id; const d = await runSlipPictures({ orderData: noId, wheels }, { gql: boom, force: true, log: () => {} }); assert.equal(d.skipped, 'no order id');
  const slow = makeFakeShopify({ neverReady: true });
  const e = await runSlipPictures({ orderData: o, wheels }, { gql: slow.gql, fetchImpl: slow.fetchImpl, draw: stub, force: true, log: () => {}, budgetMs: 50, readyTimeoutMs: 1e9, pollMs: 20 });
  assert.ok(e.error && /did not finish|timed out|took longer/i.test(e.error), `the time limit stops it: ${e.error}`);
  assert.deepEqual(slow.tagsOf(o.admin_graphql_api_id), []);
});

test('the manual clean-up only ever picks our own file names, older than 24 months, and refuses a shorter time', async () => {
  const { selectOldSlipFiles, SLIP_FILE_RE, fileNameOfUrl } = await import('../_lib/slip-cleanup.js');
  const node = (name, createdAt, id = name) => ({ id, createdAt, image: { url: `https://cdn.shopify.com/s/files/1/0001/files/${name}?v=1` } });
  const now = Date.parse('2026-12-09T12:00:00Z');
  const files = [node('slip-1001-front.png', '2024-10-01T00:00:00Z'), node('slip-1001-rear.png', '2024-10-01T00:00:00Z'), node('slip-1479-front.png', '2026-11-27T00:00:00Z'), node('slip-1002-front.png', '2024-12-10T00:00:00Z'), node('slip-test-front.png', '2020-01-01T00:00:00Z'), node('long-spoke-cutting-8133044.jpg', '2020-01-01T00:00:00Z'), node('slip-12-front.png.bak', '2020-01-01T00:00:00Z'), { id: 'x', createdAt: '2020-01-01T00:00:00Z', image: null }];
  assert.deepEqual(selectOldSlipFiles(files, { months: 24, now }).map((f) => f.name), ['slip-1001-front.png', 'slip-1001-rear.png']);
  assert.deepEqual(selectOldSlipFiles(files, { months: 36, now }).map((f) => f.name), []);
  for (const bad of [0, 12, 23, '6', undefined === 1]) assert.throws(() => selectOldSlipFiles(files, { months: bad, now }), /at least 24 months/);
  for (const ok of ['slip-1-front.png', 'slip-123456789-rear.png']) assert.ok(SLIP_FILE_RE.test(ok));
  for (const no of ['slip-test-front.png', 'slip-1-side.png', 'slip-1-front.PNG', 'xslip-1-front.png', 'slip-1-front.png.bak', 'slip--front.png']) assert.ok(!SLIP_FILE_RE.test(no), no);
  assert.equal(fileNameOfUrl('https://cdn.shopify.com/s/files/1/0001/files/slip-1479-front.png?v=123'), 'slip-1479-front.png');
});

/* ------------------------------------------------------------------ through the real webhook */

function withFiles(base, shop) {
  const json = (data) => ({ ok: true, status: 200, json: async () => ({ data }), text: async () => JSON.stringify({ data }) });
  return { ...base, fetch: async (url, init) => {
    const u = String(url);
    if (u.includes('staged.fake')) return shop.fetchImpl(url, init);
    if (u.includes('/admin/api/') && /slip(OrderState|Staged|FileCreate|FileState|Tag)/.test(String(JSON.parse(init.body).query))) { const b = JSON.parse(init.body); return json(await shop.gql(b.query, b.variables)); }
    return base.fetch(url, init);
  } };
}
const norm = (r) => JSON.stringify({ note: r.notes, emails: r.emails.map((e) => [e.subject, e.html, (e.attachments || []).length]), stock: r.inventoryAdjustments, tags: r.tagAdds });

test('through the real webhook: with the flag OFF nothing changes; with it ON the files and tags appear and the note, emails and stock are byte for byte the same', async () => {
  for (const [label, make] of [['Standard', () => std(BOTH, 1479)], ['System', () => sys('hydra2-wheelset-32f-32r', 1466)]]) {
    const mockFor = (o) => createMock({ ...loadMockShopify(), ...(o._sample && o._sample.metafields ? { metafields: o._sample.metafields } : {}), variantColors: ['Black', 'Black Berd', 'White Berd'], variantLengths: [250, 320] });
    const o1 = make(), off = await runWebhook(INDEX, 'orders/create', o1, { mock: mockFor(o1), env: { SYSTEM_CUSTOMER_EMAIL: 'on', SLIP_PICTURES: 'off' } });
    const o2 = make(), shop = makeFakeShopify({ readyAfter: 0 });
    const on = await runWebhook(INDEX, 'orders/create', o2, { mock: withFiles(mockFor(o2), shop), env: { SYSTEM_CUSTOMER_EMAIL: 'on', SLIP_PICTURES: 'on' } });
    assert.equal(off.status, 200, label); assert.equal(on.status, 200, label);
    assert.equal(norm(on), norm(off), `${label}: note, emails, stock and tags are identical with the step on`);
    assert.deepEqual([...shop.state.files.keys()].sort(), [`slip-${o2.order_number}-front.png`, `slip-${o2.order_number}-rear.png`].sort(), label);
    assert.deepEqual(shop.tagsOf(o2.admin_graphql_api_id).sort(), ['slip-picture-front', 'slip-picture-rear'], label);
    const shop0 = makeFakeShopify(); const o3 = make();
    await runWebhook(INDEX, 'orders/create', o3, { mock: withFiles(mockFor(o3), shop0), env: { SYSTEM_CUSTOMER_EMAIL: 'on', SLIP_PICTURES: 'off' } });
    assert.deepEqual(shop0.state.events, [], `${label}: flag off, Shopify Files and tags never touched`);
  }
});
