// I9 PARTS TO ORDER (Dec 2026): a Standard order with an Industry Nine hub or an I9-family rim (Industry Nine aluminium, We Are One carbon) gets the order list in the ORDER SHEET only:
// blocks D (hubs) and E (rims), scope 'parts', header "I9 PARTS TO ORDER". No spokes, no cart link, no pre-built check. Standard emails and order notes do not change.
// Every order here is MADE UP (fake order numbers, the keyed sample's fake customer); real store variant ids are used only where I9's chart has to recognise a rim.
import './helpers/rims-assessed.mjs'; // DOUBLE-SQUARE
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildOrderSheet } from '../_lib/order-sheet.js';
import { buildI9OrderList, i9PartsWheels, i9FamilyPart, sheetWheelLooksI9, PARTS_LIST_TITLE } from '../_lib/i9-order-list.js';
import { makeHandler as makeSheetHandler, orderListStatusOf } from '../api/order-sheet.js';
import { runCalculationEngine } from '../api/index.js';
import { STANDARD_STUDIO_SAMPLES, SYSTEM_SAMPLES } from '../samples/index.js';
import { createFakeSupabase, SB_ENV } from './helpers/fake-supabase.mjs';
import { SAVE_FLAG } from '../_lib/order-sheet-store.js';
import { runWebhook, createMock, loadMockShopify } from './helpers/webhook-harness.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const clone = (o) => JSON.parse(JSON.stringify(o));
const AT = '2026-12-02T12:00:00.000Z';
const buildLineOf = (o) => o.line_items.find((l) => (l.properties || []).some((p) => p.name === '_build'));
const recipeOf = (o) => JSON.parse(buildLineOf(o).properties.find((p) => p.name === '_build').value);
const setRecipe = (o, r) => { buildLineOf(o).properties.find((p) => p.name === '_build').value = JSON.stringify(r); return o; };
const metaOf = (o) => (o._sample && o._sample.metafields ? new Map(Object.entries(o._sample.metafields)) : null);
const sheetOf = (o) => buildOrderSheet({ orderData: o, componentData: metaOf(o), calculatedAt: AT });

// made-up parts, shaped like the builder's components
const I9_FRONT = { variantId: 'gid://shopify/ProductVariant/990001', title: 'Industry Nine Hydra2 Front Hub - 6-Bolt', variantTitle: '32h / Silver / 15x110mm', vendor: 'Industry Nine', spec_freehub: null, selectedOptions: [{ name: 'Color', value: 'Silver' }] };
const I9_REAR = { variantId: 'gid://shopify/ProductVariant/990002', title: 'Industry Nine Hydra2 Rear Hub - 6-Bolt', variantTitle: '32h / Silver / 12x148mm (Boost)', vendor: 'Industry Nine', spec_freehub: 'XD', selectedOptions: [{ name: 'Color', value: 'Silver' }] };
const OWN_RIM = { variantId: 'gid://shopify/ProductVariant/990003', title: 'Your Own Rim', variantTitle: '26" / 32h', vendor: 'Your Own Component', spokeCount: '32h' };
// We Are One TRIAD 29" 32h: its own I9 chart row (TR304)
const WAO_TRIAD = { variantId: 'gid://shopify/ProductVariant/51797703131443', title: 'We Are One TRIAD Carbon Rim (Enduro)', variantTitle: '29" / 32h / Black', vendor: 'We Are One', selectedOptions: [{ name: 'Size', value: '29"' }, { name: 'Spoke Count', value: '32h' }] };
// Industry Nine Triad Alloy 29" 32h: its own I9 chart row (TR251)
const I9_ALU_TRIAD = { variantId: 'gid://shopify/ProductVariant/53530691010867', title: 'Industry Nine Triad Alloy Rim (Enduro)', variantTitle: '29" / 32h / Black', vendor: 'Industry Nine', selectedOptions: [{ name: 'Size', value: '29"' }, { name: 'Spoke Count', value: '32h' }] };

// A keyed Standard order (the Hope + We Are One Union sample) with its parts replaced
function standardOrder(number, edit) {
  const o = clone(STANDARD_STUDIO_SAMPLES['std-steel-wheelset-solid']);
  o.order_number = number; o.name = `#${number}`; o.id = 7000000000 + number; o.admin_graphql_api_id = `gid://shopify/Order/${o.id}`;
  const r = recipeOf(o); edit(r);
  return setRecipe(o, r);
}
const like1485 = (n = 99001) => standardOrder(n, (r) => {
  r.specs.frontWheelSize = r.specs.rearWheelSize = '26"'; r.specs.rearHubSpacing = '12x148mm (Boost)';
  Object.assign(r.components, { frontHub: clone(I9_FRONT), rearHub: clone(I9_REAR), frontRim: clone(OWN_RIM), rearRim: clone(OWN_RIM) });
  r.customerSupplied = { front: { rim: false, hub: false }, rear: { rim: false, hub: false } };
});

/* ------------------------------------------------------------------ the cases Jerry named */

test('#1485-like: Standard, two I9 Hydra2 hubs, both rims the customer\'s own: two hub lines, two "customer-supplied" rim lines, status present, scope parts', () => {
  const s = sheetOf(like1485());
  assert.equal(s.kind, 'standard'); assert.equal(s.orderListStatus, 'present'); assert.equal(s.orderListNote, null);
  const L = s.orderList;
  assert.deepEqual(Object.keys(L), ['version', 'orderNumber', 'snapshotDate', 'text', 'cartLink', 'cartLinkAdds', 'orderByEmailText', 'sections', 'scope']);
  assert.deepEqual([L.version, L.orderNumber, L.snapshotDate, L.scope, L.cartLink, L.cartLinkAdds, L.orderByEmailText], [1, '99001', null, 'parts', null, null, null]);
  assert.equal(L.text, [
    'I9 PARTS TO ORDER  -  order #99001',
    '',
    'D. HUBS (from I9)',
    '   Front: Industry Nine Hydra2 Front Hub - 6-Bolt (32h / Silver / 15x110mm)',
    '   Rear: Industry Nine Hydra2 Rear Hub - 6-Bolt (32h / Silver / 12x148mm (Boost)), driver XD',
    '',
    'E. RIMS (from I9)',
    '   Front: customer-supplied',
    '   Rear: customer-supplied',
    ''
  ].join('\n'), 'a generic "Your Own Rim" next to an I9 hub: customer-supplied (Jerry, Dec 2)');
  assert.deepEqual(Object.keys(L.sections), ['prebuilt', 'dealerSpokes', 'orderByEmail', 'hubs', 'rims'], 'the same section names as the System list');
  assert.deepEqual(L.sections.prebuilt, { lines: [], none: true, wheels: [] });
  assert.deepEqual(L.sections.dealerSpokes, { lines: [], sides: [], noLength: [], cartLink: null });
  assert.deepEqual(L.sections.orderByEmail, { lines: [], to: 'Thomas Ward', sides: [], message: null });
  assert.deepEqual(L.sections.hubs.wheels, [
    { position: 'front', text: 'Industry Nine Hydra2 Front Hub - 6-Bolt (32h / Silver / 15x110mm)', customerSupplied: false },
    { position: 'rear', text: 'Industry Nine Hydra2 Rear Hub - 6-Bolt (32h / Silver / 12x148mm (Boost)), driver XD', customerSupplied: false }
  ]);
  assert.deepEqual(L.sections.rims.wheels, [
    { position: 'front', text: 'customer-supplied', customerSupplied: true, i9Code: null },
    { position: 'rear', text: 'customer-supplied', customerSupplied: true, i9Code: null }
  ]);
  assert.equal('warnings' in L, false, 'no warnings key without I9 spokes');
  assert.deepEqual(s.orderChecks, ['Front', 'Rear'].map((w) => `${w} wheel: OWN RIM: inner depth unknown. Measure before using double square nipples.`), 'DOUBLE-SQUARE: an own rim has no inner depth on the order');
  assert.ok([...L.sections.hubs.lines, ...L.sections.rims.lines].every((x) => L.text.includes(x)), 'the section lines are lines of the text');
  assert.equal(/spoke|nipple/i.test(L.text), false, 'no spoke or nipple word in the parts list');
  assert.deepEqual(JSON.parse(JSON.stringify(s)), s, 'plain JSON');
});

test('Standard: I9 hub + We Are One rim (with its I9 code) on the front, a non-I9 hub and rim on the rear: only the front lines', () => {
  const o = standardOrder(99002, (r) => { r.components.frontHub = clone(I9_FRONT); r.components.frontRim = clone(WAO_TRIAD); /* rear stays Hope Pro 4 + ... */ r.components.rearRim = { ...r.components.rearRim, title: 'Reserve 30|HD AL', vendor: 'Reserve' }; });
  const L = sheetOf(o).orderList;
  assert.equal(L.scope, 'parts');
  assert.deepEqual(L.sections.hubs.lines, ['D. HUBS (from I9)', '   Front: Industry Nine Hydra2 Front Hub - 6-Bolt (32h / Silver / 15x110mm)']);
  assert.deepEqual(L.sections.rims.lines, ['E. RIMS (from I9)', '   Front: We Are One TRIAD Carbon Rim (Enduro) - 29", 32h  (I9 code TR304)']);
  assert.deepEqual(L.sections.rims.wheels, [{ position: 'front', text: 'We Are One TRIAD Carbon Rim (Enduro) - 29", 32h  (I9 code TR304)', customerSupplied: false, i9Code: 'TR304' }]);
  assert.equal(/Hope|Reserve|Rear:/.test(L.text), false, 'the non-I9 wheel prints nothing (not even "none")');
});

test('Standard with an I9 aluminium rim only (Hope hubs): one rim line per wheel with the I9 code, and no hub block', () => {
  const o = standardOrder(99003, (r) => { r.components.frontRim = clone(I9_ALU_TRIAD); r.components.rearRim = clone(I9_ALU_TRIAD); });
  const s = sheetOf(o), L = s.orderList;
  assert.equal(s.orderListStatus, 'present'); assert.equal(L.scope, 'parts');
  assert.deepEqual(L.sections.hubs, { lines: [], wheels: [] }); assert.equal(L.text.includes('D. HUBS'), false);
  assert.ok(L.text.startsWith('I9 PARTS TO ORDER  -  order #99003\n\nE. RIMS (from I9)\n'));
  assert.deepEqual(L.sections.rims.wheels.map((w) => [w.position, w.i9Code, w.text]), [
    ['front', 'TR251', 'Industry Nine Triad Alloy Rim (Enduro) - 29", 32h  (I9 code TR251)'],
    ['rear', 'TR251', 'Industry Nine Triad Alloy Rim (Enduro) - 29", 32h  (I9 code TR251)']
  ]);
});

test('Standard with no I9 part: orderList null, "not-applicable", the same note as before', () => {
  for (const name of ['std-nip-both-wheels-painted-both-fees', 'std-nip-berd5-aluminum-matched', 'std-berd-rear-custom-two-painted']) {
    const s = sheetOf(clone(STANDARD_STUDIO_SAMPLES[name]));
    assert.equal(s.orderList, null, name); assert.equal(s.orderListStatus, 'not-applicable', name); assert.equal(s.orderListNote, 'Standard builds have no I9 order list.', name);
  }
  // a generic "Your Own Hub" is not an I9 part either
  const own = standardOrder(99004, (r) => { r.components.frontHub = { title: 'Your Own Hub', vendor: 'Your Own Component', variantTitle: '32h' }; r.components.rearHub = { ...r.components.rearHub }; r.components.frontRim = { ...r.components.frontRim, title: 'Reserve 30|HD AL', vendor: 'Reserve' }; r.components.rearRim = { ...r.components.rearRim, title: 'Reserve 30|HD AL', vendor: 'Reserve' }; });
  assert.equal(sheetOf(own).orderList, null);
});

/* ------------------------------------------------------------------ details */

test('customer-supplied I9 parts on a Standard wheel get the System list\'s wording ("customer-supplied", customerSupplied true)', () => {
  const o = standardOrder(99005, (r) => { r.components.rearHub = { ...clone(I9_REAR), supplied: true }; r.components.frontRim = clone(WAO_TRIAD); r.components.rearRim = { ...r.components.rearRim, title: 'Reserve 30|HD AL', vendor: 'Reserve' }; r.customerSupplied = { front: { rim: true }, rear: {} }; });
  const L = sheetOf(o).orderList;
  assert.deepEqual(L.sections.hubs.wheels, [{ position: 'rear', text: 'customer-supplied', customerSupplied: true }]);
  assert.deepEqual(L.sections.rims.wheels, [{ position: 'front', text: 'customer-supplied', customerSupplied: true, i9Code: null }]);
});

test('a generic "Your Own Rim" gets a customer-supplied line ONLY on a wheel with an I9 hub; a "Your Own Rim" next to a non-I9 hub gets nothing', () => {
  const o = standardOrder(99010, (r) => { r.components.frontHub = clone(I9_FRONT); r.components.frontRim = clone(OWN_RIM); r.components.rearRim = clone(OWN_RIM); /* rear hub stays Hope */ });
  const L = sheetOf(o).orderList;
  assert.deepEqual(L.sections.rims.wheels, [{ position: 'front', text: 'customer-supplied', customerSupplied: true, i9Code: null }]);
  assert.deepEqual(L.sections.hubs.wheels.map((w) => w.position), ['front']);
  const none = standardOrder(99011, (r) => { r.components.frontRim = clone(OWN_RIM); r.components.rearRim = clone(OWN_RIM); }); // Hope hubs, own rims: no I9 part at all
  assert.equal(sheetOf(none).orderList, null);
});

const I9_SYSTEM_SPOKES = { variantId: 'gid://shopify/ProductVariant/990009', title: 'Industry Nine SYSTEM Spokes', variantTitle: 'Black', vendor: 'Industry Nine' };

test('a Standard order with Industry Nine SYSTEM Spokes: the warning line under the header, in orderList.warnings and in the sheet\'s orderChecks; never spoke lines', () => {
  const o = standardOrder(99012, (r) => { r.components.rearHub = clone(I9_REAR); r.components.rearSpokes = { ...r.components.rearSpokes, ...clone(I9_SYSTEM_SPOKES) }; });
  const s = sheetOf(o), L = s.orderList;
  assert.equal(s.orderListStatus, 'present');
  assert.ok(L.text.startsWith('I9 PARTS TO ORDER  -  order #99012\nOrder has I9 SYSTEM spokes - check by hand\n\nD. HUBS (from I9)\n'), L.text);
  assert.deepEqual(L.warnings, ['Order has I9 SYSTEM spokes - check by hand']);
  assert.ok(s.orderChecks.includes('Order has I9 SYSTEM spokes - check by hand'));
  assert.deepEqual(L.sections.dealerSpokes, { lines: [], sides: [], noLength: [], cartLink: null }, 'no spoke handling');
  assert.deepEqual(Object.keys(L), ['version', 'orderNumber', 'snapshotDate', 'text', 'cartLink', 'cartLinkAdds', 'orderByEmailText', 'sections', 'scope', 'warnings']);
  // I9 spokes alone (no I9 hub or rim): the list is still there, with the warning only
  const only = standardOrder(99013, (r) => { r.components.frontSpokes = { ...r.components.frontSpokes, ...clone(I9_SYSTEM_SPOKES) }; r.components.frontRim = { ...r.components.frontRim, title: 'Reserve 30|HD AL', vendor: 'Reserve' }; r.components.rearRim = { ...r.components.rearRim, title: 'Reserve 30|HD AL', vendor: 'Reserve' }; });
  const s2 = sheetOf(only);
  assert.equal(s2.orderListStatus, 'present'); assert.equal(s2.orderList.text, 'I9 PARTS TO ORDER  -  order #99013\nOrder has I9 SYSTEM spokes - check by hand\n');
  assert.deepEqual([s2.orderList.sections.hubs, s2.orderList.sections.rims], [{ lines: [], wheels: [] }, { lines: [], wheels: [] }]);
  // Sapim spokes: no warning
  assert.equal('warnings' in sheetOf(standardOrder(99014, (r) => { r.components.rearHub = clone(I9_REAR); })).orderList, false);
});

test('detection: vendor first (Industry Nine hubs; Industry Nine or We Are One rims), title only when the vendor is missing; generic own parts and virtual components never', () => {
  assert.deepEqual(i9FamilyPart({ vendor: 'Industry Nine', title: 'x' }, 'hub'), { i9: true, by: 'vendor' });
  assert.deepEqual(i9FamilyPart({ vendor: 'We Are One', title: 'We Are One Union' }, 'hub'), { i9: false, by: 'vendor' }, 'We Are One makes no hubs');
  assert.deepEqual(i9FamilyPart({ vendor: 'We Are One', title: 'We Are One Union' }, 'rim'), { i9: true, by: 'vendor' });
  assert.deepEqual(i9FamilyPart({ vendor: 'industry nine ', title: 'x' }, 'rim'), { i9: true, by: 'vendor' });
  assert.deepEqual(i9FamilyPart({ vendor: 'Hope', title: 'Industry Nine look-alike' }, 'hub'), { i9: false, by: 'vendor' }, 'the vendor wins over the title');
  assert.deepEqual(i9FamilyPart({ title: 'Industry Nine Hydra2 Front Hub' }, 'hub'), { i9: true, by: 'title' });
  assert.deepEqual(i9FamilyPart({ title: 'We Are One FUSE Carbon Rim' }, 'rim'), { i9: true, by: 'title' });
  assert.deepEqual(i9FamilyPart({ title: 'Your Own Rim', vendor: 'Your Own Component' }, 'rim'), { i9: false, by: 'generic own part' });
  assert.deepEqual(i9FamilyPart({ title: 'Industry Nine Hydra2 Front Hub', vendor: 'Industry Nine', isVirtual: true }, 'hub'), { i9: false, by: null });
  for (const bad of [null, undefined, 'Industry Nine', [], 42]) assert.deepEqual(i9FamilyPart(bad, 'hub'), { i9: false, by: null });
});

test('I9 code: only for a rim with its OWN chart row (a borrowed or estimated row names another rim), and only from the rim variant id', () => {
  const borrowed = { variantId: '51901428400435', title: 'We Are One WHISP Carbon Rim (XC)', vendor: 'We Are One', variantTitle: '29" / 28h / Black' }; // borrowed row in the chart map
  const unknown = { variantId: '123', title: 'We Are One Union', vendor: 'We Are One' };
  const w = i9PartsWheels({ buildType: 'Wheel Set', specs: { frontSpokeCount: '28h', rearSpokeCount: '32h' }, components: { frontRim: borrowed, rearRim: unknown } });
  assert.deepEqual(w.map((x) => [x.position, x.rim.i9Code, x.rim.total, x.hub]), [['front', null, 28, null], ['rear', null, 32, null]]);
  // build type limits the wheels; a non-I9 wheel is left out
  assert.deepEqual(i9PartsWheels({ buildType: 'Rear', components: { frontHub: I9_FRONT, rearHub: { title: 'Hope', vendor: 'Hope' } } }), []);
  assert.deepEqual(i9PartsWheels({ buildType: 'Front', components: { frontHub: I9_FRONT } }).map((x) => [x.position, x.hub.title, x.hub.freehub]), [['front', 'Industry Nine Hydra2 Front Hub - 6-Bolt', null]]);
  assert.deepEqual(i9PartsWheels(null), []); assert.deepEqual(i9PartsWheels({}), []);
});

test('buildI9OrderList scope "parts" returns the System list\'s shape (empty spoke parts) and HTML with every value escaped', () => {
  const r = buildI9OrderList({ scope: 'parts', orderNumber: 99006, wheels: [{ position: 'rear', hub: { title: 'Industry Nine <b>Hub</b>', variantTitle: null, freehub: 'XD & HG', supplied: false }, rim: null }] });
  assert.deepEqual([r.linkUrl, r.link, r.linkAdds, r.thomasText, r.snapshotDate, r.scope], [null, [], null, null, null, 'parts']);
  assert.deepEqual(r.totals, { spokes: 0, spares: 0 });
  assert.ok(r.text.startsWith(`${PARTS_LIST_TITLE}  -  order #99006\n`));
  assert.ok(r.html.includes('Industry Nine &lt;b&gt;Hub&lt;/b&gt;, driver XD &amp; HG')); assert.equal(r.html.includes('<b>'), false);
});

test('a Standard order with I9 hubs but without the Studio key (classic build data) gets the list too', async () => {
  const { loadSample } = await import('./helpers/webhook-harness.mjs');
  const o = loadSample('standard', 'steel-jbend-wheelset'); // I9 1/1 Classic hubs, We Are One Union rims
  const s = buildOrderSheet({ orderData: o, calculatedAt: AT });
  assert.equal(s.studio, false); assert.equal(s.orderListStatus, 'present'); assert.equal(s.orderList.scope, 'parts');
  assert.deepEqual(s.orderList.sections.hubs.wheels.map((w) => w.text), ['Industry Nine 1/1 Classic Front Hub (32h / Black / 15x110mm)', 'Industry Nine 1/1 Classic Rear Hub (32h / Black / 12x148mm), driver XD']);
  assert.deepEqual(s.orderList.sections.rims.wheels.map((w) => [w.position, w.i9Code]), [['front', null], ['rear', null]], 'the Union has no row in I9\'s chart');
});

test('System sheets: orderList gains only scope "system"; every System sample still has the list', () => {
  for (const [name, o] of Object.entries(SYSTEM_SAMPLES)) {
    const s = buildOrderSheet({ orderData: clone(o), calculatedAt: AT });
    assert.equal(s.orderListStatus, 'present', name); assert.equal(s.orderList.scope, 'system', name); assert.ok(s.orderList.text.startsWith('I9 ORDER LIST  -  order #'), name);
  }
});

/* ------------------------------------------------------------------ emails, notes, saved rows, endpoint */

test('the webhook\'s Standard email and order note do not carry the parts list (sheet only)', async () => {
  const mock = createMock(loadMockShopify());
  const r = await runWebhook(path.resolve(here, '..', 'api', 'index.js'), 'orders/create', like1485(99007), { mock });
  assert.equal(r.status, 200);
  for (const e of r.restEmails) assert.equal(/I9 PARTS TO ORDER|I9 ORDER LIST/.test(`${e.subject}\n${e.html}`), false);
  for (const n of r.notes) assert.equal(/I9 PARTS TO ORDER|I9 ORDER LIST/.test(String(n)), false);
});

test('saved-row status: an old saved Standard row with an I9 hub or rim says "not-saved" (ask with &fresh=1); other Standard rows keep their status', () => {
  const s = clone(sheetOf(like1485()));
  const before = clone(s); before.orderList = null; before.orderListStatus = 'not-applicable'; before.orderListNote = 'Standard builds have no I9 order list.';
  assert.equal(orderListStatusOf(before), 'not-saved');
  const noStatus = clone(before); delete noStatus.orderListStatus; delete noStatus.orderList; assert.equal(orderListStatusOf(noStatus), 'not-saved');
  assert.equal(orderListStatusOf(s), 'present', 'a row saved after this change');
  const other = clone(sheetOf(clone(STANDARD_STUDIO_SAMPLES['std-nip-both-wheels-painted-both-fees'])));
  assert.equal(orderListStatusOf(other), 'not-applicable');
  assert.equal(sheetWheelLooksI9({ hubTitle: 'Industry Nine Hydra2 Rear Hub', rimTitle: 'Your Own Rim' }), true);
  assert.equal(sheetWheelLooksI9({ hubTitle: 'Hope Pro 4', rimTitle: 'We Are One Union - 29"' }), true);
  assert.equal(sheetWheelLooksI9({ hubTitle: 'Hope Pro 4', rimTitle: 'Reserve 30|HD' }), false);
});

const SECRET = 'sheet-secret-for-tests';
const toNode = (o) => ({ id: `gid://shopify/Order/${o.id}`, name: `#${o.order_number}`, legacyResourceId: String(o.id), createdAt: '2026-12-01T10:00:00Z', cancelledAt: null, lineItems: { nodes: o.line_items.map((li) => ({ id: `gid://shopify/LineItem/${li.id}`, title: li.title, name: li.name || li.title, variantTitle: li.variant_title || '', quantity: li.quantity, sku: li.sku || '', variant: li.variant_id ? { legacyResourceId: String(li.variant_id) } : null, customAttributes: (li.properties || []).map((p) => ({ key: p.name, value: p.value })) })) } });
const fakeRes = () => ({ statusCode: 200, headers: {}, body: undefined, setHeader(k, v) { this.headers[k.toLowerCase()] = v; return this; }, status(c) { this.statusCode = c; return this; }, json(o) { this.body = o; return this; }, send(b) { this.body = b; return this; } });
const call = async (h, query) => { const res = fakeRes(); await h({ method: 'GET', query, headers: { 'x-order-sheet-secret': SECRET } }, res); return res; };

test('GET /api/order-sheet: a Standard order with I9 hubs gives the parts list live and with &fresh=1; a copy saved before this change answers "not-saved" until &fresh=1', async () => {
  Object.assign(process.env, SB_ENV, { ORDER_SHEET_SECRET: SECRET, SHOPIFY_ADMIN_API_TOKEN: 'shpat_test' }); delete process.env[SAVE_FLAG];
  const o = like1485(99008), meta = Object.fromEntries(Object.entries(o._sample.metafields));
  const sb = createFakeSupabase({ now: () => new Date(AT) });
  const fetchImpl = async (url, init) => {
    if (sb.isSupabase(url)) return sb.fetchImpl(url, init);
    const b = JSON.parse(init.body);
    if (/orders\(first/.test(b.query)) return { ok: true, status: 200, json: async () => ({ data: { orders: { nodes: String(b.variables.q) === 'name:#99008' ? [toNode(o)] : [] } } }) };
    if (/getComponentMetafields/.test(b.query)) return { ok: true, status: 200, json: async () => ({ data: { nodes: b.variables.ids.map((id) => (meta[id] ? { id, metafields: { nodes: Object.entries(meta[id]).filter(([k]) => !k.startsWith('_')).map(([key, value]) => ({ key, namespace: 'custom', value: String(value) })) }, product: { id: 'gid://shopify/Product/1', metafields: { nodes: [] } } } : null)) } }) };
    return { ok: true, status: 200, json: async () => ({ data: { nodes: [] } }) };
  };
  const h = makeSheetHandler({ fetchImpl, runEngine: runCalculationEngine, now: () => AT });
  const live = await call(h, { order: '99008' });
  assert.equal(live.statusCode, 200); assert.equal(live.body.source, 'recalculated'); assert.equal(live.body.orderListStatus, 'present');
  assert.equal(live.body.sheet.orderList.scope, 'parts'); assert.ok(live.body.sheet.orderList.text.startsWith('I9 PARTS TO ORDER  -  order #99008'));
  // the row the webhook saved BEFORE this change (no list, status not-applicable)
  const old = clone(live.body.sheet); old.orderList = null; old.orderListStatus = 'not-applicable'; old.orderListNote = 'Standard builds have no I9 order list.'; old.calculation = { mode: 'as-sent', at: AT, text: 'as sent on 2026-12-02' };
  sb.rows.set('test-store|99008', { shop: 'test-store', order_number: '99008', kind: 'standard', numbering_version: 1, sheet: old, images: [], created_at: AT, updated_at: AT, images_expire_at: '2027-12-02T12:00:00.000Z', expires_at: '2028-12-02T12:00:00.000Z' });
  const saved = await call(h, { order: '99008' });
  assert.equal(saved.body.source, 'saved'); assert.equal(saved.body.orderListStatus, 'not-saved'); assert.deepEqual(saved.body.sheet, old, 'the saved row comes back exactly as saved');
  const fresh = await call(h, { order: '99008', fresh: '1' });
  assert.equal(fresh.body.source, 'recalculated'); assert.equal(fresh.body.orderListStatus, 'present');
  assert.deepEqual(fresh.body.sheet.orderList, live.body.sheet.orderList, 'the same list as the live answer');
});
