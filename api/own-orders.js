// File: /api/own-orders.js
// OWN-ORDERS: private API for the ops dashboard (server to server, no CORS).  POST, header x-own-orders-secret: <OWN_ORDERS_SECRET>
//   { "action": "list" }                               -> { ok, orders: [...], summary }
//   { "action": "preview", "orderId", "build" }        -> { ok, text, original, proposed, added, removed, replacedBlock, version, length, tooLong, cancelled }  (writes nothing)
//   { "action": "note",    "orderId", "note", "version" } -> { ok, written, backedUp, slipChanged, warning?, version }   (writes the approved text)
//   { "action": "note",    "orderId", "build" }        -> { ok, replaced, text, backedUp }   (the old call: appends or replaces the block)
//   { "action": "restore", "orderId" }                 -> { ok, restored, note, version, savedAt }   (one step of undo)
// Errors { ok: false, error, message? }: 503 NOT_CONFIGURED, 401 UNAUTHORIZED, 405, 413 TOO_LARGE, 429 RATE_LIMITED, 400 BAD_REQUEST, 404, 409 (NOTE_CHANGED also carries current + version), 503 BACKUP_NOT_AVAILABLE, 502 SHOPIFY_ERROR.
import { secretMatches } from '../_lib/order-sheet-api.js';
import { OwnOrdersError, listOwnOrdersWithSummary, previewNote, restoreNote, writeApprovedNote, writeNote } from '../_lib/own-orders.js';

export const config = { maxDuration: 30 };
export const SECRET_HEADER = 'x-own-orders-secret';
const MAX_BODY = 20 * 1024, WINDOW_MS = 60000, PER_WINDOW = 60;

export function makeHandler(deps = {}) {
  const hits = new Map(); // per running instance
  return async function handler(req, res) {
    const send = (status, body) => { res.setHeader('Cache-Control', 'no-store'); return res.status(status).json(body); };
    if (!process.env.OWN_ORDERS_SECRET) return send(503, { ok: false, error: 'NOT_CONFIGURED' });
    if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return send(405, { ok: false, error: 'METHOD_NOT_ALLOWED' }); }
    const ip = String(req.headers['x-real-ip'] || String(req.headers['x-forwarded-for'] || '').split(',')[0] || 'unknown').trim();
    const now = (deps.now || Date.now)();
    if (hits.size > 1000) hits.clear();
    const seen = (hits.get(ip) || []).filter((t) => now - t < WINDOW_MS);
    if (seen.length >= PER_WINDOW) return send(429, { ok: false, error: 'RATE_LIMITED' });
    hits.set(ip, [...seen, now]);
    if (!secretMatches(req.headers[SECRET_HEADER], process.env.OWN_ORDERS_SECRET)) return send(401, { ok: false, error: 'UNAUTHORIZED' });
    let action = 'unknown';
    try {
      let body = req.body; // Vercel parses JSON; reading it throws on broken JSON
      const size = Math.max(Number(req.headers['content-length']) || 0, Buffer.byteLength(typeof body === 'string' ? body : JSON.stringify(body || {})));
      if (size >= MAX_BODY) return send(413, { ok: false, error: 'TOO_LARGE' });
      if (typeof body === 'string') body = JSON.parse(body);
      action = body && ['list', 'preview', 'note', 'restore'].includes(body.action) ? body.action : 'unknown';
      if (action === 'list') return send(200, { ok: true, ...(await listOwnOrdersWithSummary(deps)) });
      if (action === 'preview') return send(200, { ok: true, ...(await previewNote(body.orderId, body.build, deps)) });
      if (action === 'note') return send(200, { ok: true, ...(body.note !== undefined ? await writeApprovedNote(body.orderId, body, deps) : await writeNote(body.orderId, body.build, deps)) });
      if (action === 'restore') return send(200, { ok: true, ...(await restoreNote(body.orderId, deps)) });
      return send(400, { ok: false, error: 'BAD_REQUEST', message: 'action must be list, preview, note or restore.' });
    } catch (e) {
      if (e instanceof OwnOrdersError) return send(e.status, { ok: false, error: e.code, message: e.message, ...(e.extra || {}) });
      if (e instanceof SyntaxError || (e && e.statusCode === 400)) return send(400, { ok: false, error: 'BAD_REQUEST', message: 'The body is not valid JSON.' });
      console.error(`own-orders: ${action} failed: ${e && e.message}`);
      return send(502, { ok: false, error: 'SHOPIFY_ERROR' });
    }
  };
}

export default makeHandler();
