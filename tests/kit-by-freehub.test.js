// KIT-BY-FREEHUB (Dec 10, 2026): a rear hub variant may carry custom.required_addon_by_freehub, a JSON object { "<freehub type>": "<kit variant gid>" }: the kit that is needed only when that
// freehub is on the wheel (DT Swiss end cap kits: DT0830 for XDR, DT0832 for HG road, on the 180 / 240 EXP SP hubs converted to 5x135 QR). The webhook reads it for the REAR wheel with the wheel's
// freehub type and prints the kit through the existing HUB-KIT-NOTE path ("Kit needed ... (in this order)", warnings in the email only). Display only. Inert until a hub variant carries the field:
// an order without it prints byte for byte as before. Real api/index.js with Shopify and Resend mocked (no network).
import './helpers/rims-assessed.mjs'; // DOUBLE-SQUARE
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runWebhook, createMock } from './helpers/webhook-harness.mjs';
import { preconfiguredOrder, preconfiguredMock, preconfiguredMetafields, preconfiguredBuild, PRE } from './helpers/preconfigured-order.mjs';
import { kitIdsByFreehub, kitIdsOf, hubInputsExtras, FREEHUB_GROUPS } from '../_lib/hub-order-lines.js';

const INDEX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'api', 'index.js');
const gid = (n) => `gid://shopify/ProductVariant/${n}`;
const num = (g) => Number(String(g).split('/').pop());
// the real DT Swiss kit variants (DRAFT products, Agent C, Dec 10): DT0830 (XDR), DT0832 (HG 11sp road), DT0370 (XDR, 350 SP)
const K_XDR = gid(68251343618355), K_HGR = gid(68251343651123), K_350 = gid(68251343683891), K_FRONT = gid(68251343782195), GONE = gid(68251399999999);
const KITS = {
  [K_XDR]: { title: 'XDR / 180 and 240 SP', sku: 'HWGXXX00S2760S', product: 'DT Swiss Rear End Cap Kit - 135mm Quick Release' },
  [K_HGR]: { title: 'Shimano HG 11sp Road / 180 and 240 SP', sku: 'HWGXXX00S7446S', product: 'DT Swiss Rear End Cap Kit - 135mm Quick Release' },
  [K_350]: { title: 'XDR / 350 SP', sku: 'HWGXXX00S5483S', product: 'DT Swiss Rear End Cap Kit - 135mm Quick Release' },
  [K_FRONT]: { title: '350', sku: 'HWGXXX00S3801S', product: 'DT Swiss Front End Cap Kit - 100mm Quick Release' }
};
const MAP = JSON.stringify({ 'XD-R': K_XDR, 'HG-R': K_HGR });

/* ------------------------------------------------------------------ the function */
test('kitIdsByFreehub: the entry of the wheel\'s freehub type; the same spellings the builder treats as one type; keys of another type never match', () => {
  assert.deepEqual(kitIdsByFreehub(MAP, 'XD-R'), { ids: [K_XDR], problem: null, mapped: true, matched: true });
  assert.deepEqual(kitIdsByFreehub(MAP, 'HG-R').ids, [K_HGR]);
  for (const t of ['XDR', 'SRAM XDR', ' xd-r ', 'xdr']) assert.deepEqual(kitIdsByFreehub(MAP, t).ids, [K_XDR], t);
  for (const t of ['HGR', 'Shimano HG Road', 'hg-r']) assert.deepEqual(kitIdsByFreehub(MAP, t).ids, [K_HGR], t);
  // a key spelled differently in the metafield finds the type spelled the builder's way, and the other way round
  assert.deepEqual(kitIdsByFreehub(JSON.stringify({ 'SRAM XDR': K_XDR, 'Shimano HG Road': K_HGR }), 'XD-R').ids, [K_XDR]);
  assert.deepEqual(kitIdsByFreehub(JSON.stringify({ XDR: K_XDR }), 'SRAM XDR').ids, [K_XDR]);
  // XD (not road) is a different type from XD-R: no cross matches; HG, HG-R, MS, MS-R, Campy and N3W are all separate groups
  const all = JSON.stringify({ XD: gid(1), 'XD-R': gid(2), HG: gid(3), 'HG-R': gid(4), MS: gid(5), 'MS-R': gid(6), Campy: gid(7), 'Campy N3W': gid(8) });
  assert.deepEqual(['XD', 'XD-R', 'HG', 'HG-R', 'MS', 'MS-R', 'Campy', 'N3W'].map((t) => kitIdsByFreehub(all, t).ids[0]), [gid(1), gid(2), gid(3), gid(4), gid(5), gid(6), gid(7), gid(8)]);
  assert.deepEqual(kitIdsByFreehub(all, 'Shimano MicroSpline').ids, [gid(5)]); assert.deepEqual(kitIdsByFreehub(all, 'Campagnolo N3W').ids, [gid(8)]); assert.deepEqual(kitIdsByFreehub(all, 'Campagnolo').ids, [gid(7)]);
  // a type nobody knows only matches an identical key
  assert.deepEqual(kitIdsByFreehub(JSON.stringify({ Weird: K_XDR }), 'weird').ids, [K_XDR]); assert.deepEqual(kitIdsByFreehub(JSON.stringify({ Weird: K_XDR }), 'Other').ids, []);
  // a list of kits per key, repeats dropped; an object value (already parsed) is accepted too
  assert.deepEqual(kitIdsByFreehub(JSON.stringify({ 'XD-R': [K_XDR, K_350, K_XDR] }), 'XD-R').ids, [K_XDR, K_350]);
  assert.deepEqual(kitIdsByFreehub({ 'XD-R': K_XDR }, 'XD-R').ids, [K_XDR]);
});

test('kitIdsByFreehub: missing key, empty, missing or bad JSON return nothing and never throw; a bad entry is a problem, not a crash', () => {
  const nothing = (r) => assert.deepEqual([r.ids, r.matched], [[], false]);
  nothing(kitIdsByFreehub(MAP, 'MS')); assert.equal(kitIdsByFreehub(MAP, 'MS').problem, null); assert.equal(kitIdsByFreehub(MAP, 'MS').mapped, true, 'the field holds entries, none for this freehub');
  nothing(kitIdsByFreehub(MAP, undefined)); nothing(kitIdsByFreehub(MAP, null)); nothing(kitIdsByFreehub(MAP, ''));
  for (const empty of [undefined, null, '', '   ', '{}', {}]) { const r = kitIdsByFreehub(empty, 'XD-R'); nothing(r); assert.equal(r.problem, null, String(empty)); assert.equal(r.mapped, false); }
  for (const bad of ['not json', '{"XD-R":', '[1,2]', '"text"', '42', 'null', '[]']) { const r = kitIdsByFreehub(bad, 'XD-R'); nothing(r); assert.match(String(r.problem), /required_addon_by_freehub/, bad); }
  for (const badEntry of [{ 'XD-R': 'oops' }, { 'XD-R': 5 }, { 'XD-R': 'gid://shopify/Product/5' }, { 'XD-R': [K_XDR, 'x'] }, { 'XD-R': null }]) { const r = kitIdsByFreehub(JSON.stringify(badEntry), 'XD-R'); nothing(r); assert.match(String(r.problem), /not a product variant id/, JSON.stringify(badEntry)); }
  // a bad entry for ANOTHER freehub type still makes the whole map unreadable (the same all-or-nothing rule as kitIdsOf)
  assert.ok(kitIdsByFreehub(JSON.stringify({ 'XD-R': K_XDR, 'HG-R': 'oops' }), 'XD-R').problem);
});

test('the freehub spellings are the builder\'s (assets/variant-builder.js FREEHUB_EQUIVALENCE); pinned against the theme file when it is on this machine', () => {
  const dir = process.env.LOAM_THEME_DIR; const file = dir && path.join(dir, 'assets', 'variant-builder.js');
  assert.deepEqual(FREEHUB_GROUPS.map((g) => g.length), [2, 3, 2, 3, 4, 3, 3, 3]);
  if (!file || !fs.existsSync(file)) return;
  const m = /const FREEHUB_EQUIVALENCE = (\{[\s\S]*?\n\});/.exec(fs.readFileSync(file, 'utf8'));
  if (!m) return;
  const theme = new Function(`return ${m[1]}`)();
  const norm = (a) => [...new Set(a.map((x) => String(x).trim().toLowerCase()))].sort().join('|');
  const ours = new Set(FREEHUB_GROUPS.map(norm));
  // every group of the theme table is a group here (an older theme checkout may lack the MicroSpline Road group, which is why the check is one way)
  for (const [k, v] of Object.entries(theme)) assert.ok(ours.has(norm([k, ...v])), `the theme group ${k} / ${v.join(' / ')} is not a group of FREEHUB_GROUPS`);
});

test('hubInputsExtras: the by-freehub ids join the flat list (no repeats); without the 4th argument, or with an empty field, the result is exactly the old one', () => {
  const hub = { title: 'H', variantTitle: '24h / Black / 10x135mm QR' };
  const flat = JSON.stringify([K_FRONT]);
  assert.deepEqual(hubInputsExtras(hub, flat), { hubVariant: '24h / Black / 10x135mm QR', kitVariantIds: [K_FRONT] });
  assert.deepEqual(hubInputsExtras(hub, flat, undefined, undefined), hubInputsExtras(hub, flat));
  assert.deepEqual(hubInputsExtras(hub, flat, undefined, { raw: null, freehubType: 'XD-R' }), hubInputsExtras(hub, flat));
  assert.deepEqual(hubInputsExtras(hub, flat, undefined, { raw: '', freehubType: 'XD-R' }), hubInputsExtras(hub, flat));
  assert.deepEqual(hubInputsExtras(hub, flat, undefined, { raw: '{}', freehubType: 'XD-R' }), hubInputsExtras(hub, flat));
  assert.deepEqual(hubInputsExtras(hub, null, undefined, { raw: MAP, freehubType: 'XD-R' }), { hubVariant: '24h / Black / 10x135mm QR', kitVariantIds: [K_XDR] });
  assert.deepEqual(hubInputsExtras(hub, flat, undefined, { raw: MAP, freehubType: 'HG-R' }).kitVariantIds, [K_FRONT, K_HGR]);
  assert.deepEqual(hubInputsExtras(hub, JSON.stringify([K_XDR]), undefined, { raw: MAP, freehubType: 'XD-R' }).kitVariantIds, [K_XDR], 'the same kit named twice is listed once');
  // berd context keeps working beside it
  assert.equal(hubInputsExtras(hub, null, { berd: true, hubType: 'Classic Flange' }, { raw: MAP, freehubType: 'XD-R' }).berdInsertNote.length > 0, true);
  // no kit for this freehub: a problem line (email only), no kit ids
  const none = hubInputsExtras(hub, null, undefined, { raw: MAP, freehubType: 'MS' });
  assert.equal(none.kitVariantIds, undefined); assert.match(none.kitProblem, /none for this freehub type \(MS\)/);
  assert.match(hubInputsExtras(hub, null, undefined, { raw: MAP, freehubType: null }).kitProblem, /no freehub type/);
  assert.match(hubInputsExtras(hub, null, undefined, { raw: 'nope', freehubType: 'XD-R' }).kitProblem, /not valid json/);
  // the flat list's own problem is kept first
  assert.match(hubInputsExtras(hub, 'oops', undefined, { raw: MAP, freehubType: 'MS' }).kitProblem, /required_addon_variants/);
});

/* ------------------------------------------------------------------ through the webhook */
const build = (freehub, extra = {}) => { const b = preconfiguredBuild(); b.specs.freehubType = freehub; Object.assign(b.components.rearHub, extra); return b; };
const addLines = (o, ids) => { ids.forEach((g, i) => o.line_items.push({ id: 15300 + i, title: 'addon', name: 'addon', variant_title: null, quantity: 1, price: '9.00', product_id: 8, variant_id: num(g), properties: [] })); return o; };
// the order a builder cart gives: one line per rim, hub, spokes (plus the named kit lines)
const cartLike = (freehub, kits = [], extra) => { const o = preconfiguredOrder({ build: build(freehub, extra) }); const ids = ['frontRim', 'rearRim', 'frontHub', 'rearHub'].map((k) => PRE[k]).concat(PRE.spokes); return addLines(o, [...ids, ...kits]); };
const run = (order, meta = {}, kits = KITS) => { const m = preconfiguredMetafields(); for (const [k, v] of Object.entries(meta)) m[k] = { ...m[k], ...v }; const data = preconfiguredMock(m); data.kitVariants = kits; const mock = createMock(data); return runWebhook(INDEX, 'orders/create', order, { mock }).then((r) => ({ ...r, mock })); };
const html = (r) => r.emails.map((e) => e.html).join('\n');
const side = (note, pos) => note.split(`${pos.toUpperCase()} WHEEL\n`)[1].split('\nREAR WHEEL')[0];
const kitLines = (s) => s.split('\n').filter((l) => /^ {2}Kit needed:/.test(l));

test('rear hub with the kit map, freehub XDR and the DT0830 kit in the order: "Kit needed ... (in this order)" in the note and the email, no warning; everything else as without the map', async () => {
  const plain = await run(cartLike('XD-R'));
  const r = await run(cartLike('XD-R', [K_XDR]), { [PRE.rearHub]: { required_addon_by_freehub: MAP } });
  assert.equal(r.status, 200); assert.equal(r.mock.calls.kitQueries.length, 1); assert.deepEqual(r.mock.calls.kitQueries[0], [K_XDR]);
  assert.deepEqual(kitLines(side(r.note, 'rear')), ['  Kit needed: DT Swiss Rear End Cap Kit - 135mm Quick Release (XDR / 180 and 240 SP) HWGXXX00S2760S (in this order)']);
  assert.ok(side(r.note, 'rear').includes('  Hub: Test Hub 240 EXP SP Rear Hub - Centerlock - 12x142mm (24h / Black)\n  Kit needed:'), 'directly under the hub');
  assert.deepEqual(kitLines(side(r.note, 'front')), []);
  const h = html(r);
  assert.ok(h.includes('<tr><td>Kit needed</td><td>DT Swiss Rear End Cap Kit - 135mm Quick Release (XDR / 180 and 240 SP) HWGXXX00S2760S (in this order)</td></tr>'));
  assert.equal(h.includes('Hub note'), false); assert.equal(/\$|9\.00/.test(kitLines(side(r.note, 'rear'))[0]), false, 'no price');
  assert.equal(r.note.replace(/^ {2}Kit needed: .*\n/gm, ''), plain.note);
  assert.equal(h.replace(/\n *<tr><td>Kit needed<\/td><td>[^<]*<\/td><\/tr>/g, ''), html(plain));
  assert.deepEqual(r.inventoryAdjustments, plain.inventoryAdjustments); assert.equal(r.emails[0].subject, plain.emails[0].subject); assert.deepEqual(r.emails[0].to, plain.emails[0].to);
  assert.equal(r.logs.some(([k]) => k === 'error'), false);
});

test('the same hub with freehub HG road: the DT0832 kit; the kit of the other freehub is not looked up; the recipe component\'s own spec_freehub wins over the build\'s freehubType', async () => {
  const r = await run(cartLike('HG-R', [K_HGR]), { [PRE.rearHub]: { required_addon_by_freehub: MAP } });
  assert.deepEqual(r.mock.calls.kitQueries, [[K_HGR]]);
  assert.deepEqual(kitLines(side(r.note, 'rear')), ['  Kit needed: DT Swiss Rear End Cap Kit - 135mm Quick Release (Shimano HG 11sp Road / 180 and 240 SP) HWGXXX00S7446S (in this order)']);
  assert.equal(html(r).includes('Hub note'), false);
  // the build says HG road, the hub component says XDR: the hub component (what was picked) decides
  const o = cartLike('HG-R', [K_XDR], { spec_freehub: 'XD-R' });
  const r2 = await run(o, { [PRE.rearHub]: { required_addon_by_freehub: MAP } });
  assert.deepEqual(r2.mock.calls.kitQueries, [[K_XDR]]); assert.ok(kitLines(side(r2.note, 'rear'))[0].includes('(XDR / 180 and 240 SP)'));
});

test('the kit is NOT a line of the order: the note still names it (without "(in this order)"), the email warns, no error, subject and lengths unchanged', async () => {
  const plain = await run(cartLike('XD-R'));
  const r = await run(cartLike('XD-R'), { [PRE.rearHub]: { required_addon_by_freehub: MAP } });
  assert.deepEqual(kitLines(side(r.note, 'rear')), ['  Kit needed: DT Swiss Rear End Cap Kit - 135mm Quick Release (XDR / 180 and 240 SP) HWGXXX00S2760S']);
  const h = html(r);
  assert.ok(h.includes('Rear hub: the kit "DT Swiss Rear End Cap Kit - 135mm Quick Release (XDR / 180 and 240 SP) HWGXXX00S2760S" is named by the hub variant but is not a line of this order'));
  assert.ok(h.includes('background-color:#FEEFB3') && !h.includes('Check this order by hand'), 'yellow, not the red box');
  assert.equal(r.note.includes('not a line of this order'), false, 'nothing about it in the note');
  assert.equal(r.emails[0].subject, plain.emails[0].subject); assert.deepEqual(r.inventoryAdjustments, plain.inventoryAdjustments);
  assert.equal(r.logs.some(([k]) => k === 'error'), false);
});

test('a hub with the map but no kit for the build\'s freehub (MS here), unreadable JSON, and a bad entry: email warning only, no Kit line, no kit request, no crash', async () => {
  const plain = await run(cartLike('MS'));
  for (const [map, text] of [[MAP, /none for this freehub type \(MS\)/], ['{"XD-R": ', /not valid json/], [JSON.stringify({ MS: 'oops' }), /not a product variant id/]]) {
    const r = await run(cartLike('MS'), { [PRE.rearHub]: { required_addon_by_freehub: map } });
    assert.equal(r.status, 200); assert.equal(r.mock.calls.kitQueries.length, 0, 'no kit to look up');
    assert.deepEqual(kitLines(r.note), []); assert.equal(r.note, plain.note, 'the note is exactly as without');
    assert.match(html(r), text); assert.ok(html(r).includes('Check by hand whether a kit has to be bought') || html(r).includes('Hub note'));
    assert.equal(r.emails[0].subject, plain.emails[0].subject); assert.equal(r.logs.some(([k]) => k === 'error'), false);
  }
});

test('a FRONT hub never reads the by-freehub field (fronts use required_addon_variants): the field on a front hub variant is ignored, the flat list prints as before; both fields on a rear hub merge', async () => {
  const plain = await run(cartLike('XD-R'));
  const ignored = await run(cartLike('XD-R', [K_XDR]), { [PRE.frontHub]: { required_addon_by_freehub: MAP } });
  assert.equal(ignored.note, plain.note); assert.equal(html(ignored), html(plain)); assert.equal(ignored.mock.calls.kitQueries.length, 0);
  const flat = await run(cartLike('XD-R', [K_FRONT]), { [PRE.frontHub]: { required_addon_variants: JSON.stringify([K_FRONT]), required_addon_by_freehub: MAP } });
  assert.deepEqual(flat.mock.calls.kitQueries, [[K_FRONT]]);
  assert.deepEqual(kitLines(side(flat.note, 'front')), ['  Kit needed: DT Swiss Front End Cap Kit - 100mm Quick Release (350) HWGXXX00S3801S (in this order)']); assert.deepEqual(kitLines(side(flat.note, 'rear')), []);
  // a rear hub with the flat list AND the map: one request, both kits, the flat one first
  const both = await run(cartLike('XD-R', [K_350, K_XDR]), { [PRE.rearHub]: { required_addon_variants: JSON.stringify([K_350]), required_addon_by_freehub: MAP } });
  assert.deepEqual(both.mock.calls.kitQueries.length, 1); assert.deepEqual(both.mock.calls.kitQueries[0].slice().sort(), [K_350, K_XDR].sort());
  assert.equal(kitLines(side(both.note, 'rear')).length, 2); assert.ok(kitLines(side(both.note, 'rear'))[0].includes('XDR / 350 SP'));
});

test('INERT: a hub variant without either field, or with the new field empty, prints byte for byte as before (note, email, subject, stock, no kit request)', async () => {
  const baseline = await run(cartLike('XD-R'));
  for (const empty of [{}, { required_addon_by_freehub: '' }, { required_addon_by_freehub: '{}' }]) {
    const r = await run(cartLike('XD-R'), { [PRE.rearHub]: empty, [PRE.frontHub]: empty });
    assert.equal(r.note, baseline.note); assert.equal(html(r), html(baseline)); assert.equal(r.emails[0].subject, baseline.emails[0].subject);
    assert.deepEqual(r.inventoryAdjustments, baseline.inventoryAdjustments); assert.equal(r.mock.calls.kitQueries.length, 0);
  }
  // and the original one-line preconfigured order of the HUB-KIT-NOTE tests is untouched by the new code path
  const pre = preconfiguredOrder(); const a = await run(pre), b = await run(preconfiguredOrder(), { [PRE.rearHub]: { required_addon_by_freehub: '{}' } });
  assert.equal(a.note, b.note); assert.equal(html(a), html(b));
});
