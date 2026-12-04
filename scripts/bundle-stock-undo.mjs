// BUNDLE-STOCK-LINK undo. Run "save" BEFORE BUNDLE_STOCK_LINK is first set to "on"; "restore" puts every saved bundle quantity back.
//
//   node scripts/bundle-stock-undo.mjs save    --env <file>                     reads only; writes out/bundle-stock-before-<time>.json
//   node scripts/bundle-stock-undo.mjs restore <saved.json> --env <file>        DRY RUN: prints what it would set back
//   node scripts/bundle-stock-undo.mjs restore <saved.json> --env <file> --go   sets every changed bundle variant back (compare guard)
//
// <file> holds SHOPIFY_STORE_DOMAIN, SHOPIFY_ADMIN_API_TOKEN and SHOPIFY_PRIMARY_LOCATION_ID (for example from "vercel env pull"). The token is never printed.
// Touches only the 6 linked Sapim bundle products' QUANTITY (never policy, price, titles, or the builder products). Set BUNDLE_STOCK_LINK to "off" first,
// or the next builder change re-sets the bundles.
import fs from 'node:fs';
import path from 'node:path';
import { BUNDLE_PAIRS, allVariants } from '../_lib/bundle-stock.js';
import { makeAdminGql } from '../_lib/bundle-stock-admin.js';

const argv = process.argv.slice(2);
const arg = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
const cmd = argv[0], GO = argv.includes('--go'), envFile = arg('--env');
const env = { ...process.env };
if (envFile) for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) { const m = line.match(/^([A-Z0-9_]+)="?(.*?)"?$/); if (m) env[m[1]] = m[2]; }
if (cmd !== 'save' && cmd !== 'restore') { console.log('Usage: save --env <file> | restore <saved.json> --env <file> [--go]'); process.exit(1); }
const gql = makeAdminGql(env);

async function readAll() {
  const rows = [];
  for (const pair of BUNDLE_PAIRS) for (const v of await allVariants(gql, pair.bundle)) rows.push({ pair: pair.name, variantId: v.id, inventoryItemId: v.inventoryItem.id, title: v.title, quantity: v.inventoryQuantity });
  return rows;
}

if (cmd === 'save') {
  const rows = await readAll();
  fs.mkdirSync('out', { recursive: true });
  const file = path.join('out', `bundle-stock-before-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(file, JSON.stringify({ time: new Date().toISOString(), rows }, null, 1));
  console.log(`Saved ${rows.length} bundle variant quantities to ${file}. Keep this file.`);
} else {
  const saved = JSON.parse(fs.readFileSync(argv[1], 'utf8')).rows;
  const now = new Map((await readAll()).map((r) => [r.variantId, r]));
  const sets = [];
  for (const s of saved) { const c = now.get(s.variantId); if (c && c.quantity !== s.quantity) sets.push({ inventoryItemId: c.inventoryItemId, quantity: s.quantity, compareQuantity: c.quantity, title: `${s.pair} ${s.title}` }); }
  console.log(`${sets.length} bundle variants differ from the saved file.`);
  sets.slice(0, 50).forEach((s) => console.log(`  ${s.title}: ${s.compareQuantity} -> ${s.quantity}`));
  if (!GO) { console.log('DRY RUN: nothing written. Add --go to set them back.'); process.exit(0); }
  const loc = String(env.SHOPIFY_PRIMARY_LOCATION_ID || '');
  if (!loc) { console.log('SHOPIFY_PRIMARY_LOCATION_ID missing. Nothing written.'); process.exit(1); }
  const locationId = loc.startsWith('gid://') ? loc : `gid://shopify/Location/${loc}`;
  let ok = 0;
  for (let i = 0; i < sets.length; i += 100) {
    const chunk = sets.slice(i, i + 100);
    const d = await gql(`mutation bundleStockSet($input: InventorySetQuantitiesInput!) { inventorySetQuantities(input: $input) { inventoryAdjustmentGroup { id } userErrors { field message code } } }`,
      { input: { name: 'available', reason: 'correction', ignoreCompareQuantity: false, quantities: chunk.map((s) => ({ inventoryItemId: s.inventoryItemId, locationId, quantity: s.quantity, compareQuantity: s.compareQuantity })) } });
    const errs = d.inventorySetQuantities.userErrors;
    if (errs.length) console.log('  batch refused:', errs.map((e) => e.message).join('; ').slice(0, 300)); else ok += chunk.length;
  }
  console.log(`Set back: ${ok} of ${sets.length}. If a batch was refused (a quantity changed meanwhile), run restore again.`);
}
