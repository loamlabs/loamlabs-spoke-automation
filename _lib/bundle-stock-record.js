// _lib/bundle-stock-record.js
// BUNDLE-STOCK-LINK record (Dec 5): Vercel's free plan keeps logs about 30 minutes, so the dry-run decisions are also kept in a small capped list
// in Upstash Redis (the same free Redis database the data-audit project uses for share links; no package, the REST API through fetch).
//   key  bundle-stock:record   newest first (LPUSH), trimmed to the latest RECORD_MAX events (LTRIM) in the same request
//   env  UPSTASH_REDIS_REST_URL, UPSTASH_REDIS_REST_TOKEN (copy the two values from the data-audit project). Missing = nothing is kept (one log line).
// Events are short JSON objects: { t, kind, mode, ... }. kind: 'set' (would set / set / refused), 'order' (would take / took / failed / no twin),
// 'restock', 'failed' (a step that threw, after its retries), 'reconcile' (one per pair).
// RETRY TRIM (Dec 9): a 'retry' (a throttled call that is retried) is NOT stored in the list any more: one big write made 492 of them and pushed the real events out of the 500.
// It only bumps a per-day counter instead:  key  bundle-stock:retries:YYYY-MM-DD (UTC)  INCR, expires after 8 days. Old retry lines already in the list are still read as before.
// Recording NEVER throws and never changes a result: every error is swallowed and logged once per instance.
import { timeoutSignal } from './http-timeout.js';

export const RECORD_KEY = 'bundle-stock:record';
export const RECORD_MAX = 500;
export const RETRY_COUNT_PREFIX = 'bundle-stock:retries:';   // + the UTC date, e.g. bundle-stock:retries:2026-12-09
export const RETRY_COUNT_TTL_S = 8 * 24 * 3600;
export const RECORD_TIMEOUT_MS = 3000;
export const noRecord = async () => {};

function cfg(env) {
  const url = String(env.UPSTASH_REDIS_REST_URL || '').trim().replace(/\/+$/, ''), token = String(env.UPSTASH_REDIS_REST_TOKEN || '').trim();
  return url && token ? { url, token } : null;
}
async function pipeline(c, cmds, fetchImpl) {
  const r = await fetchImpl(`${c.url}/pipeline`, { method: 'POST', headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(cmds), signal: timeoutSignal(RECORD_TIMEOUT_MS) });
  if (!r.ok) throw new Error(`Upstash answered ${r.status}`);
  const j = await r.json();
  const bad = Array.isArray(j) ? j.find((x) => x && x.error) : null;
  if (bad) throw new Error(`Upstash: ${bad.error}`);
  return j;
}

/**
 * A record(event) function for one request. mode 'off' (or no Redis settings) gives a function that does nothing.
 * @param {{ env?: object, mode: string, fetchImpl?: Function, log?: Function, now?: () => Date }} o
 */
export function makeRecorder({ env = process.env, mode, fetchImpl = (...a) => globalThis.fetch(...a), log = console.warn, now = () => new Date() } = {}) {
  if (mode !== 'dry-run' && mode !== 'on') return noRecord;
  const c = cfg(env);
  let warned = false;
  const warnOnce = (msg) => { if (!warned) { warned = true; try { log(`BUNDLE-STOCK RECORD: ${msg}`); } catch (e) { /* ignore */ } } };
  if (!c) return async () => { warnOnce('not kept (UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN not set)'); };
  return async function record(event) {
    try {
      const e = { t: now().toISOString(), mode, ...event };
      if (e.kind === 'retry') {   // counted per day, never added to the list
        const key = RETRY_COUNT_PREFIX + e.t.slice(0, 10);
        await pipeline(c, [['INCR', key], ['EXPIRE', key, String(RETRY_COUNT_TTL_S)]], fetchImpl);
        return;
      }
      await pipeline(c, [['LPUSH', RECORD_KEY, JSON.stringify(e)], ['LTRIM', RECORD_KEY, '0', String(RECORD_MAX - 1)]], fetchImpl);
    } catch (err) {
      warnOnce(`could not be written (${err && err.message ? err.message : err}); the bundle step itself is not affected`);
    }
  };
}

/** Wraps any record function so it can never throw (bundle-stock.js calls it through this). */
export function safeRecord(record) {
  if (typeof record !== 'function') return noRecord;
  return async (event) => { try { await record(event); } catch (e) { /* never changes a result */ } };
}

/** The stored events, newest first. kind filters; limit 1..RECORD_MAX. Throws when Redis is not set up or does not answer (the endpoint says so). */
export async function readRecord({ env = process.env, fetchImpl = (...a) => globalThis.fetch(...a), kind = null, limit = RECORD_MAX } = {}) {
  const c = cfg(env);
  if (!c) { const e = new Error('RECORD_NOT_CONFIGURED'); e.code = 'RECORD_NOT_CONFIGURED'; throw e; }
  const [res] = await pipeline(c, [['LRANGE', RECORD_KEY, '0', String(RECORD_MAX - 1)]], fetchImpl);
  const events = (res && Array.isArray(res.result) ? res.result : []).map((s) => { try { return JSON.parse(s); } catch (e) { return null; } }).filter(Boolean);
  const kinds = kind ? String(kind).split(',').map((k) => k.trim()).filter(Boolean) : null;
  const n = Math.max(1, Math.min(RECORD_MAX, Number.isFinite(Number(limit)) ? Number(limit) : RECORD_MAX));
  return (kinds ? events.filter((e) => kinds.includes(e.kind)) : events).slice(0, n);
}
