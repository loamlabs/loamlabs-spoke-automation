// Draws the packing slip wheel pictures of ONE order, and (only with --go) uploads them to Shopify Files and adds the tags. Same code as the webhook (_lib/slip-pictures.js).
//
//   node scripts/slip-pictures.mjs --order 1479                      DRY RUN (default): reads the order and the live tags (reads only), draws the pages, saves them in --out, says what it would do
//   node scripts/slip-pictures.mjs --order 1479 --env <file> --go    uploads slip-1479-front.png / -rear.png to Shopify Files, waits until each is ready, adds the tag of each wheel that worked
//
// <file> holds SHOPIFY_STORE_DOMAIN and SHOPIFY_ADMIN_API_TOKEN (the token needs the Files permission, write_files, for --go; for example from "vercel env pull"). Nothing prints a token.
// --go REDOES the order: a file that already exists is REPLACED (Shopify mode REPLACE), and a wheel that already has its tag is checked and tagged again only if the new file is ready and
// is exactly the file just drawn. That is how an order is redrawn after an edit. Without --go nothing is uploaded, tagged or changed.
// --out <folder>  where the page images are saved (default out/slip-pictures)
// The webhook flag SLIP_PICTURES does not matter here: this script runs when you run it.
import fs from 'node:fs';
import path from 'node:path';
import { fetchOrderByNumber, fetchComponentMetafields, parseOrderNumber } from '../_lib/order-sheet-api.js';
import { findSystemBuildRecipe, findWheelBuildLineItem, parseBuildRecipe, systemWheels } from '../_lib/system-build.js';
import { findStandardStudioRecipe, standardWheels } from '../_lib/standard-build.js';
import { makeAdminGql } from '../_lib/bundle-stock-admin.js';
import { qualifiesForSlipPictures, drawSlipPage, runSlipPictures, fileNameFor, TAGS, POSITIONS } from '../_lib/slip-pictures.js';

const argv = process.argv.slice(2);
const arg = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
const GO = argv.includes('--go'), envFile = arg('--env'), outDir = path.resolve(arg('--out') || path.join('out', 'slip-pictures'));
const number = parseOrderNumber(arg('--order'));
if (!number) { console.log('Usage: node scripts/slip-pictures.mjs --order <number> [--env <file>] [--out <folder>] [--go]'); process.exit(1); }
const env = { ...process.env };
if (envFile) for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) { const m = line.match(/^([A-Z0-9_]+)="?(.*?)"?$/); if (m) env[m[1]] = m[2]; }
if (GO && !envFile) { console.log('--go needs --env <file> (the file with the store address and a token that has the Files permission).'); process.exit(1); }
const deps = { domain: env.SHOPIFY_STORE_DOMAIN, token: env.SHOPIFY_ADMIN_API_TOKEN };
if (!deps.domain || !deps.token) { console.log('SHOPIFY_STORE_DOMAIN / SHOPIFY_ADMIN_API_TOKEN are not set (use --env <file>).'); process.exit(1); }

const orderData = await fetchOrderByNumber(number, deps);
if (!orderData) { console.log(`No order #${number}.`); process.exit(1); }
const line = findWheelBuildLineItem(orderData), recipe = line ? parseBuildRecipe(line) : null;
const sys = findSystemBuildRecipe(orderData), std = sys ? null : findStandardStudioRecipe(orderData);
console.log(`Order #${number}: ${orderData.cancelled_at ? 'CANCELLED' : 'open'}, ${sys ? 'System build' : (std ? 'Standard build with the Studio key' : (recipe ? 'a build WITHOUT the Studio key (no pictures exist)' : 'no wheel build'))}.`);
console.log(`Colour fee line (Custom Nipple / Custom Spoke Color Configuration): ${qualifiesForSlipPictures(orderData) ? 'yes' : 'NO, so the webhook would make nothing for this order (this script still draws the pages when you ask).'}`);
if (!sys && !std) process.exit(0);
const componentData = await fetchComponentMetafields(recipe, deps);
const wheels = sys ? systemWheels(recipe, componentData, orderData) : standardWheels(recipe, componentData, orderData);

fs.mkdirSync(outDir, { recursive: true });
const gql = makeAdminGql(env);
let liveTags = [];
try { const d = await gql(`query slipOrderState($id: ID!) { order(id: $id) { tags } }`, { id: orderData.admin_graphql_api_id }); liveTags = (d && d.order && d.order.tags) || []; } catch (e) { console.log(`(could not read the live tags: ${e.message})`); }
for (const position of POSITIONS) {
  const wheel = wheels.find((w) => w.position === position);
  if (!wheel) { console.log(`${position}: no such wheel on this order.`); continue; }
  const page = await drawSlipPage(wheel);
  const file = path.join(outDir, fileNameFor(number, position));
  fs.writeFileSync(file, page.png);
  console.log(`${position}: drew ${page.width} x ${page.height} px, ${(page.png.length / 1024).toFixed(0)} KB -> ${file}`);
  console.log(`   would upload ${fileNameFor(number, position)} (replacing a file of that name if there is one) and add the tag ${TAGS[position]}${liveTags.includes(TAGS[position]) ? ' (the order already has it)' : ''}`);
}
if (!GO) { console.log('\nDRY RUN: nothing was uploaded or tagged. Add --env <file> --go to do it.'); process.exit(0); }
console.log('\n--go: uploading, waiting until each file is ready, then tagging...');
const r = await runSlipPictures({ orderData, wheels }, { env, gql, force: true, redo: true });
console.log(JSON.stringify({ ok: r.ok, tagged: r.tagged, failed: r.failed, skipped: r.skipped || null }));
process.exit(r.ok ? 0 : 2);
