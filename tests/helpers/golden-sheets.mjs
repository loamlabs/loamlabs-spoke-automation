// A fingerprint (sha256 of the JSON) of the order sheet of order #1466 and of every System and Standard sample, recalculated, with a fixed time.
// The stored file tests/fixtures/order-sheet-golden-main.json was captured with this function from origin/main bcb6e91 (BEFORE the sheet carried the I9 build guide or customer spares).
// Capture again: `node tests/helpers/golden-sheets.mjs <out.json>` (run it inside the checkout whose behavior you want to record).
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildOrderSheet } from '../../_lib/order-sheet.js';
import { findStandardStudioRecipe } from '../../_lib/standard-build.js';
import { SYSTEM_SAMPLES, STANDARD_STUDIO_SAMPLES } from '../../samples/index.js';
import { runCalculationEngine } from '../../api/index.js';
import { loadMockShopify } from './webhook-harness.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const AT = '2026-11-12T12:00:00.000Z';
const metaOf = (o) => new Map(Object.entries(o._sample && o._sample.metafields ? o._sample.metafields : loadMockShopify().metafields));
const copy = (o) => JSON.parse(JSON.stringify(o));

/** { name: the sheet object } for #1466 and every sample, built the way the endpoint recalculates it. */
export function sheetsNow(env = {}) {
  const out = {};
  const o1466 = JSON.parse(fs.readFileSync(path.join(here, '..', 'fixtures', 'order-1466.json'), 'utf8'));
  out['order-1466'] = buildOrderSheet({ orderData: o1466, calculatedAt: AT, env });
  for (const [name, sample] of Object.entries(SYSTEM_SAMPLES)) {
    const o = copy(sample);
    out[`system/${name}`] = buildOrderSheet({ orderData: o, componentData: metaOf(o), calculatedAt: AT, env });
  }
  for (const [name, sample] of Object.entries(STANDARD_STUDIO_SAMPLES)) {
    const o = copy(sample);
    const componentData = metaOf(o);
    const std = findStandardStudioRecipe(o);
    const buildReport = std ? runCalculationEngine(std.recipe, componentData) : null;
    out[`standard/${name}`] = buildOrderSheet({ orderData: o, componentData, buildReport, calculatedAt: AT, env });
  }
  return out;
}
export const fingerprint = (sheet) => createHash('sha256').update(JSON.stringify(sheet)).digest('hex');

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href && process.argv[2]) {
  const l = console.log; console.log = () => {}; console.warn = () => {};
  const sheets = sheetsNow();
  console.log = l;
  fs.writeFileSync(process.argv[2], JSON.stringify(Object.fromEntries(Object.entries(sheets).map(([k, v]) => [k, fingerprint(v)])), null, 1) + '\n');
  console.log('captured', Object.keys(sheets).length, 'sheets ->', process.argv[2]);
}
