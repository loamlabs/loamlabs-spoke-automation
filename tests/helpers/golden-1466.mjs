// What the webhook does for order #1466 (no spares lines): note, internal email (subject + html), stock calls, tag, record, in log mode and in ON mode.
// Used by tests/system-spares.test.js to prove that adding the spares step changed nothing for an order without spares: the stored file tests/fixtures/order-1466-golden-nospares.json
// was captured from origin/main (5dc6e64, BEFORE the spares step existed) with this same function. Run `node tests/helpers/golden-1466.mjs <path to api/index.js> <out.json>` to capture again.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runWebhook, createMock, loadMockShopify } from './webhook-harness.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const LABELS = ['305mm', '307mm', '284mm', '282mm'];
const stock = () => ['Black', 'Bronze'].flatMap((color) => LABELS.map((length) => ({ color, length, quantity: 20 })));
const mockStore = () => createMock({ ...loadMockShopify(), systemStock: { variants: stock().map((v, i) => ({ id: `gid://shopify/ProductVariant/${7000 + i}`, itemId: `gid://shopify/InventoryItem/${7000 + i}`, ...v })) } });
const norm = (s) => String(s == null ? '' : s).replace(/\r\n/g, '\n');

export async function capture1466(indexPath, order) {
  const base = order || JSON.parse(fs.readFileSync(path.join(here, '..', 'fixtures', 'order-1466.json'), 'utf8'));
  const out = {};
  for (const [name, env] of [['log', {}], ['on', { SYSTEM_SPOKE_STOCK: 'on' }]]) {
    const mock = mockStore();
    const r = await runWebhook(indexPath, 'orders/create', JSON.parse(JSON.stringify(base)), { mock, env });
    out[name] = {
      status: r.status, note: norm(r.note), notes: r.notes.map(norm),
      emails: r.restEmails.map((e) => ({ subject: e.subject, html: norm(e.html) })),
      adjustments: r.inventoryAdjustments.map((a) => JSON.stringify(a.changes)),
      tags: r.tagAdds.map((t) => JSON.stringify(t.tags)), records: r.records.map((m) => m.value), stockReads: r.stockReads
    };
  }
  return out;
}

if (process.argv[2] && process.argv[3]) {
  const data = await capture1466(path.resolve(process.argv[2]));
  fs.writeFileSync(process.argv[3], JSON.stringify(data, null, 1));
  console.log('captured', process.argv[2], '->', process.argv[3]);
}
