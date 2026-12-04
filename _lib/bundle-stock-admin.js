// _lib/bundle-stock-admin.js
// BUNDLE-STOCK-LINK: a small Shopify Admin GraphQL client for the nightly reconcile endpoint and the undo script (api/index.js uses its own helper).
// Retries a throttled call or a 429/5xx answer; throws on any other GraphQL error. The token is never logged.
import { shopifyTimeoutMs, timeoutSignal } from './http-timeout.js';

export function makeAdminGql(env = process.env, fetchImpl = (...a) => globalThis.fetch(...a)) {
  const domain = env.SHOPIFY_STORE_DOMAIN, token = env.SHOPIFY_ADMIN_API_TOKEN;
  if (!domain || !token) throw new Error('SHOPIFY_STORE_DOMAIN / SHOPIFY_ADMIN_API_TOKEN missing');
  const url = `https://${domain}/admin/api/2024-07/graphql.json`;
  return async function gql(query, variables = {}) {
    let last;
    for (let i = 0; i < 5; i++) {
      try {
        const r = await fetchImpl(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token }, body: JSON.stringify({ query, variables }), signal: timeoutSignal(shopifyTimeoutMs()) });
        if (r.status === 429 || r.status >= 500) throw Object.assign(new Error(`HTTP ${r.status}`), { retry: true });
        const j = await r.json();
        if (j.errors) {
          if (JSON.stringify(j.errors).includes('THROTTLED') || JSON.stringify(j.errors).includes('Throttled')) throw Object.assign(new Error('Throttled'), { retry: true });
          throw new Error('Shopify GraphQL error: ' + JSON.stringify(j.errors).slice(0, 300));
        }
        return j.data;
      } catch (e) {
        last = e;
        if (!e.retry || i === 4) throw e;
        await new Promise((res) => setTimeout(res, 1000 * (i + 1)));
      }
    }
    throw last;
  };
}
