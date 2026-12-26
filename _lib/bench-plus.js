// BENCH-PLUS: grant Bench Plus from a PAID order by calling the grant endpoint (BENCH_PLAN_URL). Off unless env BENCH_PLUS_GRANTS is exactly "on".
//  - a line with SKU BENCH-PLUS-1Y -> source "purchase"; a builder wheel build with a part the CUSTOMER supplies (Your Own hub / rim / spokes) -> source "build_order" (a free year; those lengths are worked out by hand). 12 months each.
// Regular builder orders, ready-made wheelsets and System builds get no free year (Jerry, Dec 26).
// Nothing here can break the order work: it never throws, each call has a short time limit, and a failure only becomes one visible line. Refunds and cancellations: nothing.
// The email address and the secret are never logged.
import { propValue, findSystemBuildRecipe } from './system-build.js';
import { timeoutSignal } from './http-timeout.js';
import { escapeText } from './order-lines.js';

export const BENCH_PLUS_SKU = 'BENCH-PLUS-1Y';
const TIMEOUT_MS = 4000;
const done = new WeakMap(); // one delivery = one orderData object = at most one call per source

const POS = ['front', 'rear'];
const isOwn = (c) => !!c && typeof c === 'object' && (c.supplied === true || /your own/i.test(`${c.title || ''} ${c.vendor || ''}`));
// One builder wheel line: does its recipe hold a customer-supplied part? Markers: component.supplied, a "Your Own ..." component (title or vendor), recipe.customerSupplied.<wheel> flags.
function buildHasOwnPart(li) {
  if (propValue(li, '_is_custom_wheel_build') !== 'true' || findSystemBuildRecipe({ line_items: [li] })) return false;
  let recipe = null;
  try { recipe = JSON.parse(propValue(li, '_build')); } catch { return false; }
  if (!recipe || typeof recipe !== 'object') return false;
  const flagged = POS.some((p) => Object.values((recipe.customerSupplied && recipe.customerSupplied[p]) || {}).includes(true));
  return flagged || Object.values(recipe.components || {}).some(isOwn);
}

/** The grants an order asks for; [] when the switch is off or the order is not a paid, real order. The build year goes first, so a purchase in the same order stacks on it. */
export function benchGrantsWanted(orderData) {
  try {
    const o = orderData || {};
    if (process.env.BENCH_PLUS_GRANTS !== 'on' || o.financial_status !== 'paid' || o.test === true || o.cancelled_at) return [];
    const items = (Array.isArray(o.line_items) ? o.line_items : []).filter((li) => li && typeof li === 'object');
    const out = [];
    if (items.some(buildHasOwnPart)) out.push('build_order');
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

// The short email for a failed grant on an order with no other email (a Plus bought alone, or a report that never went out).
export function buildBenchFailureEmail(orderData, failures) {
  const n = orderData.order_number != null ? orderData.order_number : (orderData.name || 'n/a');
  const adminUrl = orderData.id && process.env.SHOPIFY_STORE_DOMAIN ? `https://${process.env.SHOPIFY_STORE_DOMAIN}/admin/orders/${orderData.id}` : null;
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><div class="container" style="font-family:Arial,sans-serif;max-width:640px"><h2>Bench Plus not granted, order #${escapeText(n)}</h2><p><strong>${failures.map(escapeText).join('<br>')}</strong></p>${adminUrl ? `<p><a href="${escapeText(adminUrl)}">Open the order</a></p>` : ''}</div></body></html>`;
  return { subject: `ACTION REQUIRED: order #${n}: Bench Plus not granted`.replace(/[\r\n]+/g, ' '), html, images: [] };
}
