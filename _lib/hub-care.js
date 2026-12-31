// HUB-CARE: one reminder email, some weeks after an order with a listed hub has shipped. api/hub-care-reminder.js runs it once a day.
// Modes (env HUB_CARE_EMAIL): unset / "off" = does nothing. "test" = one sample to Jerry (BUILDER_EMAIL_ADDRESS). "on" = sends, only when HUB_CARE_GO_LIVE is a
// real date; only orders shipped on or after it. Anything else (and "on" without that date) = dry run: nothing to customers, one short list to Jerry.
// Once only: in "on" mode a row per order is written to Supabase (sql/hub_care_log.sql) BEFORE the send, and an order with a row is never sent again,
// also not after a failed send. Without the table nothing is sent.
import { HUB_CARE_RULES, HUB_CARE_TEXTS, LATE_DAYS, ruleMatchesTitle } from './hub-care-config.js';
import { sendSystemEmail, CUSTOMER_FROM, CUSTOMER_REPLY_TO } from './system-report.js';
import { suppliedPartsOf } from './own-parts.js';

export const TABLE = 'hub_care_log';
const DAY = 24 * 3600 * 1000;
const PAGE = 8;
export const ORDERS_QUERY = `query hubCare($after: String, $q: String!) { orders(first: ${PAGE}, after: $after, query: $q) { pageInfo { hasNextPage endCursor } nodes { legacyResourceId name test email cancelledAt displayFinancialStatus displayFulfillmentStatus shippingAddress { firstName } billingAddress { firstName } fulfillments(first: 20) { createdAt status } lineItems(first: 80) { nodes { title currentQuantity customAttributes { key value } } } } } }`;

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function goLiveOf(env) {
  const s = String(env.HUB_CARE_GO_LIVE || '').trim();
  const t = /^\d{4}-\d{2}-\d{2}$/.test(s) ? Date.parse(`${s}T00:00:00-05:00`) : NaN; // midnight, store time
  return Number.isFinite(t) ? t : null;
}

export function modeOf(env) {
  const v = String(env.HUB_CARE_EMAIL || '').trim().toLowerCase();
  if (!v || v === 'off') return 'off';
  if (v === 'test') return 'test';
  return v === 'on' && goLiveOf(env) != null ? 'on' : 'dry-run';
}

/** The first rule that one of the order's hubs falls under, or null. Hubs bought alone are order lines; hubs in a wheel are in the build line's _build. */
export function ruleForOrder(order, rules = HUB_CARE_RULES) {
  const lines = ((order.lineItems && order.lineItems.nodes) || []).filter((l) => l && l.currentQuantity > 0);
  const asWebhook = { line_items: lines.map((l) => ({ title: l.title, properties: (l.customAttributes || []).map((a) => ({ name: a.key, value: a.value })) })) };
  const titles = lines.map((l) => ({ position: null, title: l.title }));
  for (const l of lines) {
    let recipe = null;
    try { recipe = JSON.parse(((l.customAttributes || []).find((a) => a.key === '_build') || {}).value); } catch { continue; }
    if (!recipe || !recipe.components) continue;
    for (const position of ['front', 'rear']) {
      if (recipe.buildType === (position === 'rear' ? 'Front' : 'Rear')) continue;
      const hub = recipe.components[position + 'Hub'];
      const supplied = suppliedPartsOf(recipe, asWebhook, position);
      if (hub && !(supplied && supplied.hub)) titles.push({ position, title: hub.title });
    }
  }
  return rules.find((r) => titles.some((t) => (!t.position || t.position === r.position) && ruleMatchesTitle(r, t.title))) || null;
}

/** The day the last shipment left, or null when the order is not fully shipped. */
export function shippedAt(order) {
  if (order.displayFulfillmentStatus !== 'FULFILLED') return null;
  const times = (order.fulfillments || []).filter((f) => !f.status || f.status === 'SUCCESS').map((f) => Date.parse(f.createdAt)).filter(Number.isFinite);
  return times.length ? Math.max(...times) : null;
}

/** null = nothing to do (not a candidate today); else { action: 'send' | 'skip', reason, rule, days } */
export function decide(order, { now, goLive, rules = HUB_CARE_RULES }) {
  const rule = ruleForOrder(order, rules);
  const shipped = rule ? shippedAt(order) : null;
  if (!rule || shipped == null || order.test) return null;
  const days = Math.floor((now - shipped) / DAY);
  if (days < rule.delayDays) return null;
  if (goLive != null && shipped < goLive) return null; // never a backfill
  const skip = (reason) => ({ action: 'skip', reason, rule, days });
  if (order.cancelledAt) return skip('cancelled');
  if (['REFUNDED', 'VOIDED'].includes(order.displayFinancialStatus)) return skip('refunded');
  if (days > rule.delayDays + LATE_DAYS) return skip('too late');
  if (!String(order.email || '').includes('@')) return skip('no email');
  return { action: 'send', reason: null, rule, days };
}

export function buildEmail(rule, firstName, env = process.env) {
  const t = HUB_CARE_TEXTS[rule.textId];
  if (!t) throw new Error(`no text for ${rule.textId}`);
  const first = String(firstName || '').trim().slice(0, 40);
  const link = String(env[t.linkEnv] || '').trim();
  const p = (x) => `<p>${esc(x)}</p>`;
  const html = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #333; line-height: 1.6; }
  .container { max-width: 600px; margin: 20px auto; padding: 20px; border: 1px solid #ddd; border-radius: 5px; }
  .caption { font-size: 0.95em; color: #555; margin: 4px 0 16px; border-top: 1px solid #eee; padding-top: 12px; }
</style>
</head>
<body>
<div class="container">
${p(first ? `Hi ${first},` : 'Hi there,')}
${t.intro.map(p).join('\n')}
<ol>${t.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>
${/^https:\/\//.test(link) ? `<p><a href="${esc(link)}">${esc(rule.maker)}'s instructions</a></p>\n` : ''}${t.outro.map(p).join('\n')}
<p>${t.signature.map(esc).join('<br>')}</p>
<p class="caption">${esc(t.footer)}</p>
</div>
</body>
</html>`;
  return { subject: t.subject, html, images: [] };
}

/* ---------------------------------------------------------------- Shopify and Supabase */

async function shopifyPage(variables, env, fetchImpl) {
  const res = await fetchImpl(`https://${env.SHOPIFY_STORE_DOMAIN}/admin/api/2024-07/graphql.json`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': env.SHOPIFY_ADMIN_API_TOKEN },
    body: JSON.stringify({ query: ORDERS_QUERY, variables }), signal: AbortSignal.timeout(10000)
  });
  if (!res.ok) throw new Error(`Shopify answered ${res.status}`);
  const json = await res.json();
  if (json.errors && json.errors.length) throw new Error(`Shopify error: ${String((json.errors[0].extensions && json.errors[0].extensions.code) || json.errors[0].message).slice(0, 200)}`);
  return json.data.orders;
}

export async function readOrders({ env, fetchImpl, now }) {
  if (!env.SHOPIFY_STORE_DOMAIN || !env.SHOPIFY_ADMIN_API_TOKEN) throw new Error('Shopify is not configured');
  // an order that shipped in the last 45 days was changed in the last 60
  const q = `fulfillment_status:shipped updated_at:>=${new Date(now - 60 * DAY).toISOString().slice(0, 10)}`;
  const out = [];
  let after = null;
  for (let page = 0; page < 60; page++) {
    const data = await shopifyPage({ after, q }, env, fetchImpl);
    out.push(...data.nodes);
    if (!data.pageInfo.hasNextPage) return out;
    after = data.pageInfo.endCursor;
  }
  throw new Error('more orders than one run reads');
}

function database(env, fetchImpl) {
  const url = String(env.SUPABASE_URL || '').trim().replace(/\/+$/, ''), key = String(env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!url || !key) throw new Error('SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY is not set');
  const call = async (path, init = {}) => {
    const res = await fetchImpl(`${url}/rest/v1/${path}`, { ...init, headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', ...(init.headers || {}) }, signal: AbortSignal.timeout(6000) });
    if (!res.ok) throw new Error(`Supabase answered ${res.status} (is the table ${TABLE} there?)`);
    return res;
  };
  return {
    async known(ids) { return new Set((await (await call(`${TABLE}?select=order_id&order_id=in.(${ids.join(',')})`)).json()).map((r) => String(r.order_id))); },
    /** true = this run owns the order; false = a row is already there */
    async claim(row) { return (await (await call(`${TABLE}?on_conflict=order_id`, { method: 'POST', headers: { Prefer: 'resolution=ignore-duplicates,return=representation' }, body: JSON.stringify(row) })).json()).length > 0; },
    async finish(id, patch) { await call(`${TABLE}?order_id=eq.${id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify(patch) }); }
  };
}

/* ---------------------------------------------------------------- the daily run */

/**
 * @returns summary with order numbers only, never a name or an address
 */
export async function runHubCare({ env = process.env, now = Date.now(), fetchImpl = globalThis.fetch, send = sendSystemEmail, rules = HUB_CARE_RULES, log = console.log, askedDryRun = false, deadlineMs = Date.now() + 50000 } = {}) {
  let mode = modeOf(env);
  if (askedDryRun && mode === 'on') mode = 'dry-run';
  const summary = { mode, sent: [], wouldSend: [], skipped: [], failed: [], notDone: 0 };
  if (mode === 'off') return summary;
  const toJerry = (subject, lines) => send({ report: { subject, html: `<div>${lines.map((l) => `<p>${esc(l)}</p>`).join('')}</div>`, images: [] }, to: env.BUILDER_EMAIL_ADDRESS, from: CUSTOMER_FROM, replyTo: CUSTOMER_REPLY_TO });
  if (mode === 'test') {
    if (!env.BUILDER_EMAIL_ADDRESS) throw new Error('BUILDER_EMAIL_ADDRESS is not set');
    for (const rule of rules) {
      const email = buildEmail(rule, 'Alex', env);
      await send({ report: { ...email, subject: `[SAMPLE] ${email.subject}` }, to: env.BUILDER_EMAIL_ADDRESS, from: CUSTOMER_FROM, replyTo: CUSTOMER_REPLY_TO });
      summary.sent.push(`sample ${rule.id}`);
    }
    return summary;
  }

  try {
    const goLive = goLiveOf(env);
    const due = (await readOrders({ env, fetchImpl, now }))
      .map((order) => ({ order, d: decide(order, { now, goLive, rules }) })).filter((x) => x.d);

    if (mode === 'dry-run') {
      // read only: what an earlier live run already handled is left out when the table is there
      let known = new Set();
      try { if (due.length) known = await database(env, fetchImpl).known(due.map((x) => x.order.legacyResourceId)); } catch (e) { log(`HUB-CARE dry run: log not read (${e.message})`); }
      for (const { order, d } of due.filter((x) => !known.has(String(x.order.legacyResourceId)))) {
        log(`HUB-CARE dry run: ${order.name} ${d.action === 'send' ? 'would send' : `would skip (${d.reason})`}, day ${d.days}`);
        if (d.action === 'send') summary.wouldSend.push(order.name); else summary.skipped.push(`${order.name} (${d.reason})`);
      }
      if (summary.wouldSend.length) await toJerry(`Hub care dry run: would send ${summary.wouldSend.length}`, [
        `Would send ${summary.wouldSend.length} reminder(s) today: ${summary.wouldSend.join(', ')}.`,
        goLive == null ? 'HUB_CARE_GO_LIVE is not set, so this list also shows orders that shipped before go-live.' : `Only orders shipped on or after ${env.HUB_CARE_GO_LIVE}.`,
        'Nothing was sent to any customer.'
      ]);
      return summary;
    }

    if (!due.length) return summary;
    const db = database(env, fetchImpl);
    const known = await db.known(due.map((x) => x.order.legacyResourceId));
    for (const { order, d } of due) {
      const id = String(order.legacyResourceId);
      if (known.has(id)) continue;
      if (Date.now() > deadlineMs) { summary.notDone++; continue; } // next day's run takes it
      const row = { order_id: id, order_number: order.name, rule_id: d.rule.id, status: d.action === 'send' ? 'sending' : 'skipped', reason: d.reason };
      if (!(await db.claim(row))) continue;
      if (d.action === 'skip') { summary.skipped.push(`${order.name} (${d.reason})`); log(`HUB-CARE: ${order.name} skipped (${d.reason})`); continue; }
      let patch;
      try {
        const email = buildEmail(d.rule, (order.shippingAddress && order.shippingAddress.firstName) || (order.billingAddress && order.billingAddress.firstName), env);
        await send({ report: email, to: order.email, from: CUSTOMER_FROM, replyTo: CUSTOMER_REPLY_TO });
        patch = { status: 'sent', reason: null };
        summary.sent.push(order.name);
        log(`HUB-CARE: ${order.name} sent`);
      } catch (e) {
        const reason = String(e.message || e).replace(/[^\s@<>]+@[^\s@<>]+/g, '[email]').slice(0, 200);
        patch = { status: 'failed', reason };
        summary.failed.push(order.name);
        log(`HUB-CARE: ${order.name} send FAILED: ${reason}`);
      }
      try { await db.finish(id, patch); } catch (e) { log(`HUB-CARE: ${order.name} log not updated (${e.message}); it will not be sent again`); }
    }
    if (summary.failed.length) await toJerry(`Hub care reminder FAILED for ${summary.failed.length} order(s)`, [`Not sent: ${summary.failed.join(', ')}.`, 'These are not tried again by themselves. Send them by hand if you want them to go.']);
    return summary;
  } catch (error) {
    try { await toJerry('Hub care reminder run FAILED', [String(error.message || error).slice(0, 300), 'Nothing more was sent in this run.']); } catch (e) { log(`HUB-CARE: the failure email also failed: ${e.message}`); }
    throw error;
  }
}
