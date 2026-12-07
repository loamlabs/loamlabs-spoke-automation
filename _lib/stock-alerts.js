// _lib/stock-alerts.js
// SPOKE-STOCK-ALERTS (Jerry, Dec 6): after the engine deducts spokes for an order, every variant it took from is checked against its alert trigger.
//   trigger = the variant's custom.inventory_alert_threshold when it holds a whole number, otherwise DEFAULT_ALERT_TRIGGER (5 spokes, not wheels)
//   custom.inventory_monitoring_enabled = false on the variant: no alert for it (any other value, or none, means on)
//   alert when the quantity after the order is UNDER the trigger. A variant that was already under before the order alerts again: every order that draws
//   from a short variant is new demand.
// The alert goes into that order's existing spoke report email as its own section ("Order these spokes"), never a separate email and never the order note.
// Nipples are not spokes and have their own count rule: nothing here touches them.
// Pure parts (makeAlert, alertLines, addStockAlertSection) have no network; computeStockAlerts reads variants through an injected gql and NEVER throws.

export const DEFAULT_ALERT_TRIGGER = 5;
export const ALERT_HEADING = 'Order these spokes';

const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The trigger for a variant: { trigger, monitoringOff, usedDefault }. thresholdValue / monitoringValue are the metafield values (strings) or null. */
export function triggerFor(thresholdValue, monitoringValue) {
  const monitoringOff = String(monitoringValue == null ? '' : monitoringValue).trim().toLowerCase() === 'false';
  const t = String(thresholdValue == null ? '' : thresholdValue).trim();
  const n = /^\d+$/.test(t) ? Number(t) : null;
  return n == null ? { trigger: DEFAULT_ALERT_TRIGGER, monitoringOff, usedDefault: true } : { trigger: n, monitoringOff, usedDefault: false };
}

/**
 * One alert entry, or null when no alert is needed.
 * @param {{ product: string, color: string, label: string, before: number, after: number, thresholdValue?: string|null, monitoringValue?: string|null, notDeducted?: boolean }} v
 */
export function makeAlert(v) {
  const { trigger, monitoringOff, usedDefault } = triggerFor(v.thresholdValue, v.monitoringValue);
  if (monitoringOff) return null;
  if (!Number.isFinite(v.before) || !Number.isFinite(v.after)) return null;
  if (!(v.after < trigger)) return null;
  return { product: v.product || '', color: v.color || '', label: v.label || '', before: v.before, after: v.after, trigger, usedDefault, short: v.after < 0 ? -v.after : 0, notDeducted: !!v.notDeducted };
}

/** The text of one alert: "Industry Nine SYSTEM Spokes, Black, 282mm: 3 before, 1 after, trigger 5". "short by N" when the stock goes negative. */
export function alertLine(a) {
  return `${a.product}, ${a.color}, ${a.label}: ${a.before} before, ${a.after} after${a.short ? `, short by ${a.short}` : ''}, trigger ${a.trigger}${a.notDeducted ? ' (not deducted yet)' : ''}`;
}
export const alertLines = (alerts) => (Array.isArray(alerts) ? alerts : []).map(alertLine);

/** The section near the top of the builder email (after the red check notices, before the report). No alerts: the html comes back untouched. */
export function addStockAlertSection(html, alerts) {
  const list = Array.isArray(alerts) ? alerts.filter(Boolean) : [];
  if (!list.length) return html;
  const section = `<div style="background-color:#FFF4CE;padding:10px;border-radius:3px;margin:10px 0"><strong>${esc(ALERT_HEADING)}</strong><ul style="margin:6px 0 0 18px">${list.map((a) => `<li>${esc(alertLine(a))}</li>`).join('')}</ul></div>`;
  return String(html).replace('<div class="container">', () => '<div class="container">' + section);
}

const NODES_QUERY = `query stockAlertNodes($ids: [ID!]!) { nodes(ids: $ids) { ... on ProductVariant { id title inventoryQuantity product { title } selectedOptions { name value } threshold: metafield(namespace: "custom", key: "inventory_alert_threshold") { value } monitoring: metafield(namespace: "custom", key: "inventory_monitoring_enabled") { value } } } }`;

/**
 * For spokes the steel path just deducted. deductions: [{ variantId, count, color, label }] (the same variant added up). The quantity is read AFTER the
 * deduction, so before = after + count. Returns { alerts, problem } and never throws; a read that fails gives problem text and no alerts (the order goes on).
 */
export async function computeStockAlerts(gql, deductions) {
  try {
    const merged = new Map();
    for (const d of Array.isArray(deductions) ? deductions : []) {
      if (!d || !d.variantId || !(d.count > 0)) continue;
      const e = merged.get(d.variantId) || { ...d, count: 0 }; e.count += d.count; merged.set(d.variantId, e);
    }
    if (!merged.size) return { alerts: [], problem: null };
    const data = await gql(NODES_QUERY, { ids: [...merged.keys()] });
    const nodes = (data && Array.isArray(data.nodes) ? data.nodes : []).filter((n) => n && n.id);
    const alerts = [];
    for (const n of nodes) {
      const d = merged.get(n.id); if (!d) continue;
      const after = Number(n.inventoryQuantity);
      const a = makeAlert({ product: n.product && n.product.title, color: d.color, label: d.label, before: after + d.count, after, thresholdValue: n.threshold && n.threshold.value, monitoringValue: n.monitoring && n.monitoring.value });
      if (a) alerts.push(a);
    }
    return { alerts, problem: merged.size && !nodes.length ? 'stock levels could not be read, so no order-these-spokes check was made' : null };
  } catch (error) {
    return { alerts: [], problem: `stock levels could not be read (${(error && error.message) || error}), so no order-these-spokes check was made` };
  }
}
