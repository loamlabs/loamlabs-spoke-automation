// File: /api/bundle-stock-record.js
// BUNDLE-STOCK-LINK: the lasting record of the link's decisions (Vercel's free-plan logs vanish after about 30 minutes). Read only.
//
//   GET /api/bundle-stock-record                         header: Authorization: Bearer <CRON_SECRET>   (the same secret as the reconcile)
//   GET /api/bundle-stock-record?kind=order,failed&limit=100
//   200 { ok: true, count, events: [ { t, kind, mode, ... } ] }   newest first, at most 500 (the list keeps the latest 500)
//   401 without the secret   405 for any method but GET   503 { ok: false, error: 'RECORD_NOT_CONFIGURED' } without the Upstash settings
//   kinds: set (would set / set / refused), order (would take / took / no builder twin / unreadable line), restock, failed, reconcile
//   (retry lines are not stored since Dec 9, only a per-day counter; lines stored earlier still show with kind=retry)
import { readRecord } from '../_lib/bundle-stock-record.js';

export default async function handler(req, res) {
  if (req.method !== 'GET') { res.setHeader('Allow', 'GET'); return res.status(405).end('Method Not Allowed'); }
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.authorization !== `Bearer ${secret}`) return res.status(401).json({ ok: false, error: 'UNAUTHORIZED' });
  const q = req.query || Object.fromEntries(new URL(req.url || '/', 'http://x').searchParams);
  try {
    const events = await readRecord({ kind: q.kind || null, limit: q.limit || undefined });
    return res.status(200).json({ ok: true, count: events.length, events });
  } catch (error) {
    if (error && error.code === 'RECORD_NOT_CONFIGURED') return res.status(503).json({ ok: false, error: 'RECORD_NOT_CONFIGURED', message: 'Set UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN on this Vercel project.' });
    console.error('BUNDLE-STOCK RECORD read failed:', error);
    return res.status(502).json({ ok: false, error: 'RECORD_READ_FAILED', message: String((error && error.message) || error).slice(0, 200) });
  }
}
