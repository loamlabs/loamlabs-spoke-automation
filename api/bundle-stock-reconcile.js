// File: /api/bundle-stock-reconcile.js
// BUNDLE-STOCK-LINK: the nightly safety net. Every linked Sapim bundle variant = floor(builder stock / pack size) (see _lib/bundle-stock.js).
//
//   GET /api/bundle-stock-reconcile                  header: Authorization: Bearer <CRON_SECRET>   (Vercel Cron sends this header itself when CRON_SECRET is set)
//   GET /api/bundle-stock-reconcile?mode=dry-run     the same, but never writes even when BUNDLE_STOCK_LINK is "on" (a look at what it would change)
//   200 { ok: true, summary }   401 without the secret   405 for any method but GET
//
// Mode = env BUNDLE_STOCK_LINK ("off" = does nothing, "dry-run" = logs only, "on" = writes bundle quantities). ?mode=dry-run can only lower it, never raise it.
// Writes bundle QUANTITY only (inventorySetQuantities with a compare guard), never policy, price or titles. Stops before the time limit; pairs not reached
// are listed in summary.notDone and are done the next night (or call again).
import { reconcileAll, linkMode } from '../_lib/bundle-stock.js';
import { makeAdminGql } from '../_lib/bundle-stock-admin.js';
import { makeRecorder } from '../_lib/bundle-stock-record.js'; // RECORD (Dec 5): one 'reconcile' event per pair, kept after the logs are gone

export const config = { maxDuration: 60 };

export default async function handler(req, res) {
  if (req.method !== 'GET') { res.setHeader('Allow', 'GET'); return res.status(405).end('Method Not Allowed'); }
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.authorization !== `Bearer ${secret}`) return res.status(401).json({ ok: false, error: 'UNAUTHORIZED' });
  let mode = linkMode();
  const asked = String((req.query && req.query.mode) || new URL(req.url || '/', 'http://x').searchParams.get('mode') || '').toLowerCase();
  if (asked === 'dry-run' && mode === 'on') mode = 'dry-run';
  if (mode === 'off') return res.status(200).json({ ok: true, summary: { mode: 'off', note: 'BUNDLE_STOCK_LINK is off: nothing read or written' } });
  const locationId = process.env.SHOPIFY_PRIMARY_LOCATION_ID;
  if (!locationId) return res.status(500).json({ ok: false, error: 'SHOPIFY_PRIMARY_LOCATION_ID missing' });
  const record = makeRecorder({ mode });
  const trigger = /vercel-cron/i.test(String((req.headers && req.headers['user-agent']) || '')) ? 'nightly' : 'manual';
  try {
    const summary = await reconcileAll(makeAdminGql(), { mode, locationId, deadlineMs: Date.now() + 50 * 1000, record, trigger });
    return res.status(200).json({ ok: true, summary });
  } catch (error) {
    console.error('BUNDLE-STOCK RECONCILE failed:', error);
    await record({ kind: 'failed', what: 'reconcile', trigger, error: String(error.message || error).slice(0, 300) });
    return res.status(502).json({ ok: false, error: 'SHOPIFY_ERROR', message: String(error.message || error).slice(0, 200) });
  }
}
