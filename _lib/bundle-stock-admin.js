// _lib/bundle-stock-admin.js
// BUNDLE-STOCK-LINK: the Shopify Admin GraphQL client for every bundle-stock call (the webhook steps in api/index.js, the nightly reconcile endpoint
// and the undo script). The token is never logged.
//
// Throttling (Dec 4, first live dry run): 142 stock changes in a few seconds sent 142 webhooks at once and about 20 failed with "Throttled" because
// the old 3 quick retries (1.5 s in all) gave up before Shopify's rate limit refilled. Now a throttled call (GraphQL THROTTLED, HTTP 429) or a 5xx is
// retried up to `tries` times, waiting baseMs x attempt plus a random 0..jitterMs, so parallel webhooks do not all retry in the same instant.
// Defaults: 6 tries, waits of about 1.5 / 3 / 4.5 / 6 / 7.5 s (+ up to 1 s each): about 25 s at most, inside the function's 30 s.
// env BUNDLE_STOCK_RETRY_MS overrides baseMs (tests use a few ms).
import { shopifyTimeoutMs, timeoutSignal } from './http-timeout.js';

export function makeAdminGql(env = process.env, fetchImpl = (...a) => globalThis.fetch(...a), opts = {}) {
  const domain = env.SHOPIFY_STORE_DOMAIN, token = env.SHOPIFY_ADMIN_API_TOKEN;
  if (!domain || !token) throw new Error('SHOPIFY_STORE_DOMAIN / SHOPIFY_ADMIN_API_TOKEN missing');
  const url = `https://${domain}/admin/api/2024-07/graphql.json`;
  const tries = opts.tries || 6;
  const baseMs = opts.baseMs != null ? opts.baseMs : (Number(env.BUNDLE_STOCK_RETRY_MS) >= 0 && env.BUNDLE_STOCK_RETRY_MS !== undefined && env.BUNDLE_STOCK_RETRY_MS !== '' ? Number(env.BUNDLE_STOCK_RETRY_MS) : 1500);
  const jitterMs = opts.jitterMs != null ? opts.jitterMs : Math.min(1000, baseMs);
  const sleep = opts.sleep || ((ms) => new Promise((res) => setTimeout(res, ms)));
  const random = opts.random || Math.random;
  const onRetry = opts.onRetry || null;
  return async function gql(query, variables = {}) {
    let last;
    for (let i = 0; i < tries; i++) {
      try {
        const r = await fetchImpl(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token }, body: JSON.stringify({ query, variables }), signal: timeoutSignal(shopifyTimeoutMs()) });
        if (r.status === 429 || r.status >= 500) throw Object.assign(new Error(`HTTP ${r.status}`), { retry: true });
        const j = await r.json();
        if (j.errors) {
          const s = JSON.stringify(j.errors);
          if (s.includes('THROTTLED') || s.includes('Throttled')) throw Object.assign(new Error('GraphQL Throttled'), { retry: true });
          throw new Error('Shopify GraphQL error: ' + s.slice(0, 300));
        }
        return j.data;
      } catch (e) {
        last = e;
        const retry = e.retry || e.name === 'TimeoutError' || e.name === 'AbortError';
        if (!retry || i === tries - 1) throw e;
        const wait = Math.round(baseMs * (i + 1) + random() * jitterMs);
        if (onRetry) onRetry(i + 1, wait, e);
        await sleep(wait);
      }
    }
    throw last;
  };
}
