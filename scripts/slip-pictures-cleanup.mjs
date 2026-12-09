// Manual clean-up of the packing slip picture files (slip-<order>-front.png / -rear.png) in Shopify Files. The engine never does this by itself.
//
//   node scripts/slip-pictures-cleanup.mjs --env <file>                                  LISTS the slip files and how old they are; removes nothing
//   node scripts/slip-pictures-cleanup.mjs --env <file> --older-than-months 24           lists the ones older than 24 months (24 is the shortest allowed: Jerry keeps them at least 24 months)
//   node scripts/slip-pictures-cleanup.mjs --env <file> --older-than-months 24 --delete  lists them, then ASKS: type DELETE to remove them for good (Shopify cannot undo it)
//
// <file> holds SHOPIFY_STORE_DOMAIN and SHOPIFY_ADMIN_API_TOKEN (the token needs the Files permission). Only names that look exactly like slip-<number>-front.png / -rear.png are listed or removed.
// The order tags (slip-picture-front / -rear) are NOT removed: a slip printed for an order whose file is gone prints no picture page.
import fs from 'node:fs';
import readline from 'node:readline/promises';
import { makeAdminGql } from '../_lib/bundle-stock-admin.js';
import { selectOldSlipFiles, fileNameOfUrl, SLIP_FILE_RE, MIN_MONTHS } from '../_lib/slip-cleanup.js';

const argv = process.argv.slice(2);
const arg = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
const envFile = arg('--env'), months = arg('--older-than-months'), DELETE = argv.includes('--delete');
if (!envFile) { console.log('Usage: node scripts/slip-pictures-cleanup.mjs --env <file> [--older-than-months 24] [--delete]'); process.exit(1); }
if (DELETE && months == null) { console.log(`--delete needs --older-than-months (at least ${MIN_MONTHS}).`); process.exit(1); }
const env = { ...process.env };
for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) { const m = line.match(/^([A-Z0-9_]+)="?(.*?)"?$/); if (m) env[m[1]] = m[2]; }
const gql = makeAdminGql(env);

const all = []; let after = null;
for (;;) {
  const d = await gql(`query slipFiles($after: String) { files(first: 250, after: $after, query: "filename:slip-*", sortKey: CREATED_AT) { pageInfo { hasNextPage endCursor } nodes { id createdAt ... on MediaImage { image { url } } } } }`, { after });
  all.push(...d.files.nodes); if (!d.files.pageInfo.hasNextPage) break; after = d.files.pageInfo.endCursor;
}
const slips = all.filter((n) => SLIP_FILE_RE.test(fileNameOfUrl(n.image && n.image.url)));
console.log(`${slips.length} slip picture files in Shopify Files (of ${all.length} matched by the search).`);
if (slips.length) console.log(`oldest ${slips[0].createdAt.slice(0, 10)}, newest ${slips[slips.length - 1].createdAt.slice(0, 10)}`);
if (months == null) { console.log('Nothing removed. Add --older-than-months 24 to see the old ones.'); process.exit(0); }
const old = selectOldSlipFiles(slips, { months: Number(months) });
console.log(`\n${old.length} older than ${months} months:`);
old.slice(0, 40).forEach((f) => console.log(`  ${f.name}  ${f.createdAt.slice(0, 10)}`));
if (old.length > 40) console.log(`  ... and ${old.length - 40} more`);
if (!DELETE) { console.log('\nNothing removed. Add --delete to be asked.'); process.exit(0); }
if (!old.length) process.exit(0);
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const answer = await rl.question(`\nType DELETE to remove these ${old.length} files for good (it cannot be undone): `); rl.close();
if (answer.trim() !== 'DELETE') { console.log('Nothing removed.'); process.exit(0); }
let done = 0;
for (let i = 0; i < old.length; i += 100) {
  const chunk = old.slice(i, i + 100);
  const d = await gql(`mutation slipFilesDelete($ids: [ID!]!) { fileDelete(fileIds: $ids) { deletedFileIds userErrors { field message } } }`, { ids: chunk.map((f) => f.id) });
  const errs = d.fileDelete.userErrors || []; if (errs.length) console.log('  refused:', errs.map((e) => e.message).join('; ')); else done += (d.fileDelete.deletedFileIds || []).length;
}
console.log(`Removed ${done} of ${old.length}.`);
