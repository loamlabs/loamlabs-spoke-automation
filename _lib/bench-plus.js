// BENCH-PLUS: grant Bench Plus from a PAID order by calling the grant endpoint (BENCH_PLAN_URL). Off unless env BENCH_PLUS_GRANTS is exactly "on".
//  - a line with SKU BENCH-PLUS-1Y -> source "purchase"; a custom wheel build -> source "build_order" (a free year). 12 months each.
// Nothing here can break the order work: it never throws, each call has a short time limit, and a failure only becomes one visible line. Refunds and cancellations: nothing.
// The email address and the secret are never logged.
import { propValue } from './system-build.js';
import { timeoutSignal } from './http-timeout.js';
import { escapeText } from './order-lines.js';

export const BENCH_PLUS_SKU = 'BENCH-PLUS-1Y';
const TIMEOUT_MS = 4000;
const done = new WeakMap(); // one delivery = one orderData object = at most one call per source

/** The grants an order asks for; [] when the switch is off or the order is not a paid, real order. The build year goes first, so a purchase in the same order stacks on it. */
export function benchGrantsWanted(orderData) {
  try {
    const o = orderData || {};
    if (process.env.BENCH_PLUS_GRANTS !== 'on' || o.financial_status !== 'paid' || o.test === true || o.cancelled_at) return [];
    const items = (Array.isArray(o.line_items) ? o.line_items : []).filter((li) => li && typeof li === 'object');
    const out = [];
    if (items.some((li) => propValue(li, '_is_custom_wheel_build') === 'true')) out.push('build_order');
    if (items.some((li) => String(li.sku || '').trim().toUpperCase() === BENCH_PLUS_SKU)) out.push('purchase');
    return out;
  } catch (error) {
    console.error('BENCH-PLUS: could not read the order:', error && error.message);
    return [];
  }
}

async function grant(source, email, orderData) {
  const orderRef = `${orderData.id}:${source === 'purchase' ? 'purchase' : 'build'}`;
  try {
    const res = await fetch(process.env.BENCH_PLAN_URL, {
      method: 'POST', signal: timeoutSignal(TIMEOUT_MS),
      headers: { 'Content-Type': 'application/json', 'x-bench-plan-secret': process.env.BENCH_PLAN_SECRET },
      body: JSON.stringify({ email, source, months: 12, orderRef })
    });
    const body = await res.json();
    if (!res.ok || !body || body.ok !== true) throw new Error(`the endpoint answered ${res.status}`);
    console.log(`BENCH-PLUS: order #${orderData.order_number}: ${source} granted${body.existing ? ' (already applied)' : ''}`);
    return { ok: true, source, until: Date.parse(body.until) || null };
  } catch (error) {
    console.error(`BENCH-PLUS: order #${orderData.order_number}: ${source} grant failed: ${error && error.message}`);
    return { ok: false, source };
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
  const results = [];
  for (const source of wanted) results.push(await grant(source, email, orderData)); // one after the other: the order matters
  const lines = [], ok = results.filter((r) => r.ok), bad = results.filter((r) => !r.ok);
  if (ok.length) {
    const until = Math.max(0, ...ok.map((r) => r.until || 0));
    lines.push(until ? `Bench Plus: granted until ${new Date(until).toLocaleDateString('en-US', { timeZone: 'America/New_York', year: 'numeric', month: 'short', day: 'numeric' })}` : 'Bench Plus: granted (already applied)');
  }
  if (bad.length) lines.push(`Bench Plus: FAILED to grant for ${email} (add by hand)`);
  return lines;
}

/** The visible lines for this delivery ([] when nothing is to be granted). Calls the endpoint once per delivery; never rejects. */
export function benchPlusLines(orderData) {
  if (!orderData || typeof orderData !== 'object') return Promise.resolve([]);
  if (!done.has(orderData)) done.set(orderData, run(orderData).catch((error) => { console.error('BENCH-PLUS: step failed:', error && error.message); return []; }));
  return done.get(orderData);
}

/** True once a note or email path has asked for this delivery's lines (the handler's last step then has nothing to do). */
export const benchPlusTaken = (orderData) => done.has(orderData);

export function addBenchSection(html, lines) {
  if (!lines || !lines.length) return html;
  const box = `<p style="margin:0 0 10px"><strong>${lines.map(escapeText).join('<br>')}</strong></p>`;
  return String(html).replace('<div class="container">', () => '<div class="container">' + box);
}

export const benchNoteText = (lines) => (lines && lines.length ? `\n\n${lines.join('\n')}` : '');
