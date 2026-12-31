// File: /api/hub-care-reminder
// HUB-CARE: the daily run of the hub care reminder (_lib/hub-care.js holds the rules and the modes).
//   GET /api/hub-care-reminder                 header: Authorization: Bearer <CRON_SECRET>   (Vercel Cron sends this header itself when CRON_SECRET is set)
//   GET /api/hub-care-reminder?mode=dry-run    never sends to customers, even when HUB_CARE_EMAIL is "on"
//   200 { ok, summary } (order numbers only)   401 without the secret   405 for any method but GET
import { runHubCare } from '../_lib/hub-care.js';

export const config = { maxDuration: 60 };

export default async function handler(req, res) {
  if (req.method !== 'GET') { res.setHeader('Allow', 'GET'); return res.status(405).end('Method Not Allowed'); }
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.authorization !== `Bearer ${secret}`) return res.status(401).json({ ok: false, error: 'UNAUTHORIZED' });
  const asked = String((req.query && req.query.mode) || new URL(req.url || '/', 'http://x').searchParams.get('mode') || '').toLowerCase();
  try {
    const summary = await runHubCare({ askedDryRun: asked === 'dry-run' });
    console.log('HUB-CARE:', JSON.stringify(summary));
    return res.status(200).json({ ok: true, summary });
  } catch (error) {
    console.error('HUB-CARE failed:', error.message);
    return res.status(502).json({ ok: false, error: 'RUN_FAILED', message: String(error.message || error).slice(0, 200) });
  }
}
