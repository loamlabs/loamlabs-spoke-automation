// BENCH-PLUS: grant Bench Plus from a PAID order that BUYS it (a line with SKU BENCH-PLUS-1Y, 12 months) by calling the grant endpoint (BENCH_PLAN_URL). Off unless env BENCH_PLUS_GRANTS is exactly "on".
// Nothing here can break the order work: it never throws, each call has a short time limit, and a failure only becomes one visible line. Refunds and cancellations: nothing.
// The email address and the secret are never logged.
import { timeoutSignal } from './http-timeout.js';
import { escapeText } from './order-lines.js';

export const BENCH_PLUS_SKU = 'BENCH-PLUS-1Y';
const TIMEOUT_MS = 4000;
const done = new WeakMap(); // one delivery = one orderData object = at most one call

/** ['purchase'] for a paid, real order that buys Bench Plus while the switch is on; else []. */
export function benchGrantsWanted(orderData) {
  try {
    const o = orderData || {};
    if (process.env.BENCH_PLUS_GRANTS !== 'on' || o.financial_status !== 'paid' || o.test === true || o.cancelled_at) return [];
    const items = Array.isArray(o.line_items) ? o.line_items : [];
    return items.some((li) => li && String(li.sku || '').trim().toUpperCase() === BENCH_PLUS_SKU) ? ['purchase'] : [];
  } catch (error) {
    console.error('BENCH-PLUS: could not read the order:', error && error.message);
    return [];
  }
}

async function grant(email, orderData) {
  const orderRef = `${orderData.id}:purchase`;
  try {
    const res = await fetch(process.env.BENCH_PLAN_URL, {
      method: 'POST', signal: timeoutSignal(TIMEOUT_MS),
      headers: { 'Content-Type': 'application/json', 'x-bench-plan-secret': process.env.BENCH_PLAN_SECRET },
      body: JSON.stringify({ email, source: 'purchase', months: 12, orderRef })
    });
    const body = await res.json();
    if (!res.ok || !body || body.ok !== true) throw new Error(`the endpoint answered ${res.status}`);
    console.log(`BENCH-PLUS: order #${orderData.order_number}: purchase granted${body.existing ? ' (already applied)' : ''}`);
    return { ok: true, until: Date.parse(body.until) || null };
  } catch (error) {
    console.error(`BENCH-PLUS: order #${orderData.order_number}: purchase grant failed: ${error && error.message}`);
    return { ok: false };
  }
}

async function run(orderData) {
  const wanted = benchGrantsWanted(orderData);
  if (!wanted.length) return [];
  if (!process.env.BENCH_PLAN_URL || !process.env.BENCH_PLAN_SECRET) {
    console.log(`BENCH-PLUS: order #${orderData.order_number}: BENCH_PLAN_URL or BENCH_PLAN_SECRET is not set; nothing granted`);
    return [];
  }
  const email = String(orderData.email || (orderData.customer && orderData.customer.email) || '').trim().toLowerCase();
  if (!email) return ['Bench Plus: FAILED to grant, the order has no email (add by hand)'];
  const result = await grant(email, orderData);
  if (!result.ok) return [`Bench Plus: FAILED to grant for ${email} (add by hand)`];
  return [result.until ? `Bench Plus: granted until ${new Date(result.until).toLocaleDateString('en-US', { timeZone: 'America/New_York', year: 'numeric', month: 'short', day: 'numeric' })}` : 'Bench Plus: granted (already applied)'];
}

/** The visible lines for this delivery ([] when nothing is to be granted). Calls the endpoint once per delivery; never rejects. */
export function benchPlusLines(orderData) {
  if (!orderData || typeof orderData !== 'object') return Promise.resolve([]);
  if (!done.has(orderData)) done.set(orderData, run(orderData).catch((error) => { console.error('BENCH-PLUS: step failed:', error && error.message); return []; }));
  return done.get(orderData);
}

export function addBenchSection(html, lines) {
  if (!lines || !lines.length) return html;
  const box = `<p style="margin:0 0 10px"><strong>${lines.map(escapeText).join('<br>')}</strong></p>`;
  return String(html).replace('<div class="container">', () => '<div class="container">' + box);
}

// The customer reads the order note (it prints on the packing slip): only the success line goes there. A failure is for Jerry's email only.
export const benchNoteLines = (lines) => (lines || []).filter((l) => !/FAILED/.test(l));
export const benchFailures = (lines) => (lines || []).filter((l) => /FAILED/.test(l));
export const benchNoteText = (lines) => { const ok = benchNoteLines(lines); return ok.length ? `\n\n${ok.join('\n')}` : ''; };

const emailed = new WeakSet();
/** Call after an internal email carrying the lines has gone out: the handler's last step then sends no second one. */
export const benchPlusEmailed = (orderData) => { emailed.add(orderData); };
export const benchPlusWasEmailed = (orderData) => emailed.has(orderData);

// The short email for a failed grant on an order with no other email (Bench Plus bought alone, or a report that never went out).
export function buildBenchFailureEmail(orderData, failures) {
  const n = orderData.order_number != null ? orderData.order_number : (orderData.name || 'n/a');
  const adminUrl = orderData.id && process.env.SHOPIFY_STORE_DOMAIN ? `https://${process.env.SHOPIFY_STORE_DOMAIN}/admin/orders/${orderData.id}` : null;
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><div class="container" style="font-family:Arial,sans-serif;max-width:640px"><h2>Bench Plus not granted, order #${escapeText(n)}</h2><p><strong>${failures.map(escapeText).join('<br>')}</strong></p>${adminUrl ? `<p><a href="${escapeText(adminUrl)}">Open the order</a></p>` : ''}</div></body></html>`;
  return { subject: `ACTION REQUIRED: order #${n}: Bench Plus not granted`.replace(/[\r\n]+/g, ' '), html, images: [] };
}
