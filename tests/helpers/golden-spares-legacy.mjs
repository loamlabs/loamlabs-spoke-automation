// What the app makes for spares lines WITHOUT a side (`_spare_side` absent): every output, as a sha256 per scenario and field.
// tests/fixtures/spares-legacy-golden-main.json was captured with this file from c59b5f0 (BEFORE sides existed) with the I9 build guide taken out again: lines without a side must stay byte for byte the same.
// (Dec 8, guide removal: only the email and order-sheet entries changed in the file; notes, plans, I9 lists, stock and records are the same hashes as before.)
// Capture again: `node tests/helpers/golden-spares-legacy.mjs <out.json>` (run it inside the checkout whose behavior you want to record).
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runWebhook, createMock, loadMockShopify } from './webhook-harness.mjs';
import { makeStore } from './system-stock-store.mjs';
import { sparesLine, withSpares, sparesOnly, SPARES_PRODUCT_ID } from './spares-order.mjs';
import { planSpares, sparesNoteText, sparesHtml, readSpareLines, buildSparesOnlyEmail } from '../../_lib/system-spares.js';
import { runSystemStock, resetSystemStockClaims, systemStockHtml } from '../../_lib/system-stock.js';
import { buildSystemReport } from '../../_lib/system-report.js';
import { findSystemBuildRecipe } from '../../_lib/system-build.js';
import { buildOrderSheet } from '../../_lib/order-sheet.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const INDEX = path.resolve(here, '..', '..', 'api', 'index.js');
const ENV = { SYSTEM_SPARES_PRODUCT_ID: SPARES_PRODUCT_ID };
const AT = '2026-11-12T12:00:00.000Z';
const norm = (s) => String(s == null ? '' : s).replace(/\r\n/g, '\n');
const hash = (v) => createHash('sha256').update(typeof v === 'string' ? norm(v) : JSON.stringify(v === undefined ? null : v)).digest('hex');
// fixed line ids, so a capture does not depend on how many lines were made before it
const fixed = (lines) => lines.map((l, i) => ({ ...l, id: 30001 + i, variant_id: 61000030001 + i }));
const L = (...specs) => fixed(specs.map(([wheel, color, qty, extra]) => sparesLine({ wheel, color, qty, ...(extra || {}) })));

const wheelOf = (position, rotor, drive) => ({ position, label: position === 'front' ? 'Front' : 'Rear', counts: { rotor: rotor ? [{ color: 'Black', n: rotor }] : [], drive: drive ? [{ color: 'Black', n: drive }] : [] } });
const pk = (target, model = 'Standard') => ({ target, model, alsoQualifying: [], orderByEmail: target > 303, noStock: !model });

const SOLIX = [wheelOf('front', 16, 8), wheelOf('rear', 8, 16)];
const SOLIX_L = { front: { modelPick: { left: pk(300), right: pk(297) } }, rear: { modelPick: { left: pk(297), right: pk(300) } } };
const SOLIX_NOCALC = { front: { modelPick: { left: pk(300), right: null } }, rear: { modelPick: { left: null, right: pk(300) } } };
export const PLAN_CASES = {
  'solix 1+1': [SOLIX, SOLIX_L, () => L(['Front', 'Black', 1], ['Rear', 'Black', 1])],
  'solix 2+3': [SOLIX, SOLIX_L, () => L(['Front', 'Black', 2], ['Rear', 'Black', 3])],
  'solix not calculated, 1': [SOLIX, SOLIX_NOCALC, () => L(['Rear', 'Black', 1])],
  'solix not calculated, 2 two colors': [SOLIX, SOLIX_NOCALC, () => L(['Rear', 'Black', 2], ['Rear', 'Red', 1], ['Front', 'Black', 2])],
  'no stocked side': [SOLIX, { rear: { modelPick: { left: pk(293, null), right: pk(300) } }, front: { modelPick: { left: pk(290), right: pk(292) } } }, () => L(['Rear', 'Black', 2], ['Front', 'Black', 2])],
  'no lengths at all': [SOLIX, undefined, () => L(['Rear', 'Black', 2], ['Front', 'Red', 2])],
  'wheel not in build, above max': [[wheelOf('front', 14, 14)], { front: { modelPick: { left: pk(290), right: pk(292) } } }, () => L(['Rear', 'Black', 2], ['Front', 'Black', 30])],
  'broken lines and another build': [SOLIX, SOLIX_L, () => L(['Front', 'Black', 2, { marker: null }], ['Rear', 'Black', 2, { productId: '111' }], ['Both', 'Black', 1], ['Front', 'Black', 1, { variantTitle: 'Red' }], ['Rear', 'Red', 2, { forBuild: '999001' }])]
};
export const ORDER_CASES = {
  'front 1': () => L(['Front', 'Black', 1]),
  'front 2': () => L(['Front', 'Black', 2]),
  'front 3 black, rear 2 red': () => L(['Front', 'Black', 3], ['Rear', 'Red', 2]),
  'rear 1': () => L(['Rear', 'Black', 1]),
  'rear red before front black': () => L(['Rear', 'Red', 2], ['Front', 'Black', 1], ['Front', 'Bronze', 2], ['Front', 'Black', 1]),
  'rear 30': () => L(['Rear', 'Black', 30])
};

const stockFor = (quantity) => ['Black', 'Bronze', 'Red'].flatMap((color) => ['305mm', '307mm', '284mm', '282mm'].map((length) => ({ color, length, quantity })));
const mockStore = () => createMock({ ...loadMockShopify(), systemStock: { variants: stockFor(20).map((v, i) => ({ id: `gid://shopify/ProductVariant/${7000 + i}`, itemId: `gid://shopify/InventoryItem/${7000 + i}`, ...v })) } });
const report = async (order, env) => buildSystemReport({ recipe: findSystemBuildRecipe(order).recipe, orderData: order, renderPng: async () => Buffer.from('P'), env });

export async function captureSparesLegacy() {
  const keys = ['SYSTEM_SPOKE_STOCK', 'SYSTEM_SPARES', 'SYSTEM_SPARES_PRODUCT_ID'];
  const oldEnv = keys.map((k) => process.env[k]);
  const clear = () => keys.forEach((k) => delete process.env[k]);
  const quietLog = console.log, quietWarn = console.warn, quietErr = console.error;
  console.log = () => {}; console.warn = () => {}; console.error = () => {};
  const out = {};
  try {
    clear();
    for (const [name, [wheels, lengthsByPos, lines]] of Object.entries(PLAN_CASES)) {
      const plan = planSpares({ orderData: withSpares(lines()), wheels, lengthsByPos, env: ENV, mode: 'log' });
      out[`plan ${name} / plan`] = hash(plan);
      out[`plan ${name} / note`] = hash(sparesNoteText(plan));
      out[`plan ${name} / email`] = hash(sparesHtml(plan));
    }
    for (const [name, lines] of Object.entries(ORDER_CASES)) {
      const order = withSpares(lines());
      const r = await report(order, ENV);
      out[`order ${name} / note`] = hash(r.note);
      out[`order ${name} / email`] = hash(r.html);
      out[`order ${name} / plan`] = hash(r.spares);
      out[`order ${name} / i9`] = hash([r.i9OrderList.text, r.i9OrderList.linkUrl, r.i9OrderList.linkAdds, r.i9OrderList.sections]);
      process.env.SYSTEM_SPARES_PRODUCT_ID = SPARES_PRODUCT_ID;
      out[`order ${name} / sheet`] = hash(buildOrderSheet({ orderData: withSpares(lines()), calculatedAt: AT, env: ENV }));
      clear();
      for (const [mode, sparesMode] of [['on', 'on'], ['on', 'log'], ['log', 'log']]) {
        resetSystemStockClaims();
        const store = makeStore({ variants: stockFor(20) });
        const res = await runSystemStock({ order, wheels: r.wheels, lengthsByPos: r.lengths, gql: store.gql, mode, locationId: '77777', log: () => {}, spares: { mode: sparesMode, plan: r.spares } });
        out[`order ${name} / stock ${mode} spares ${sparesMode}`] = hash([res.table, res.lines, res.alerts, store.calls.adjust, store.calls.records.map((m) => m.value), systemStockHtml(res)]);
      }
    }
    const lines = () => L(['Front', 'Black', 3], ['Rear', 'Red', 2]);
    for (const [name, order, env] of [
      ['webhook default', () => withSpares(lines()), {}],
      ['webhook on on', () => withSpares(lines()), { SYSTEM_SPOKE_STOCK: 'on', SYSTEM_SPARES: 'on' }],
      ['webhook spares only', () => sparesOnly(lines()), { SYSTEM_SPOKE_STOCK: 'on', SYSTEM_SPARES: 'on' }]
    ]) {
      clear(); resetSystemStockClaims();
      const r = await runWebhook(INDEX, 'orders/create', order(), { mock: mockStore(), env: { ...env, SYSTEM_SPARES_PRODUCT_ID: SPARES_PRODUCT_ID } });
      out[`${name} / note`] = hash(r.note);
      out[`${name} / emails`] = hash(r.restEmails.map((e) => [e.subject, norm(e.html)]));
      out[`${name} / stock writes`] = hash([r.inventoryAdjustments.map((a) => a.changes), r.tagAdds.map((t) => t.tags), r.records.map((m) => m.value)]);
    }
    const only = readSpareLines(sparesOnly(lines()), ENV);
    out['spares only email'] = hash(buildSparesOnlyEmail({ orderData: sparesOnly(lines()), read: only }));
  } finally {
    console.log = quietLog; console.warn = quietWarn; console.error = quietErr;
    keys.forEach((k, i) => { if (oldEnv[i] === undefined) delete process.env[k]; else process.env[k] = oldEnv[i]; });
  }
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href && process.argv[2]) {
  const data = await captureSparesLegacy();
  fs.writeFileSync(process.argv[2], JSON.stringify(data, null, 1) + '\n');
  console.log('captured', Object.keys(data).length, 'outputs ->', process.argv[2]);
}
