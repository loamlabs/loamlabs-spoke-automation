// _lib/note-backups.js
// NOTE-BACKUPS: the order note as it was before the ops dashboard changed it (Supabase table order_note_backups, sql/order_note_backups.sql),
// so the last change can be undone. Server key only; nothing here prints a note or a key.
import { timeoutSignal } from './http-timeout.js';

export const TABLE = 'order_note_backups';

/** null when Supabase is not set up */
export function noteBackups(deps = {}) {
  const env = deps.env || process.env;
  const url = String(env.SUPABASE_URL || '').trim().replace(/\/+$/, ''), key = String(env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!url || !key) return null;
  const call = async (path, init = {}) => {
    const res = await (deps.fetchImpl || fetch)(`${url}/rest/v1/${path}`, { ...init, headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', ...(init.headers || {}) }, signal: timeoutSignal(6000) });
    if (!res.ok) throw new Error(`Supabase answered ${res.status} (is the table ${TABLE} there?)`);
    return res;
  };
  return {
    /** saved BEFORE the note is written; applied stays false until Shopify accepted the write */
    async save(orderId, before, written) {
      const rows = await (await call(TABLE, { method: 'POST', headers: { Prefer: 'return=representation' }, body: JSON.stringify({ order_id: orderId, note_before: before, note_written: written }) })).json();
      return rows[0].id;
    },
    async applied(id) { await call(`${TABLE}?id=eq.${id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ applied: true }) }); },
    async restored(id) { await call(`${TABLE}?id=eq.${id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ restored_at: new Date().toISOString() }) }); },
    /** newest first */
    async latest(orderId) { return (await call(`${TABLE}?select=id,note_before,note_written,applied,restored_at,created_at&order_id=eq.${orderId}&order=id.desc&limit=5`)).json(); }
  };
}
