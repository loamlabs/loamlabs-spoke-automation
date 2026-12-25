// ADDON-LINES: the optional add-ons of a build (ceramic bearings, RingDrive and the like) are only ordinary order lines, so the builder email and the order sheet did not say them.
// The theme marks each one "_AttachedTo: <part> Add-on" with its wheel. Read from the order lines (all builds of the order). INTERNAL ONLY, never the order note. Never throws.
import { escapeText, isSteelBodyLine } from './order-lines.js';

const prop = (li, name) => {
  const p = Array.isArray(li.properties) ? li.properties.find((x) => x && x.name === name) : null;
  return p ? String(p.value == null ? '' : p.value).trim() : '';
};

/** ["Rear hub: Chris King Ceramic Bearings x1", ...]; [] for an order without add-ons. */
export function addonLines(orderData) {
  try {
    const counts = new Map();
    for (const li of Array.isArray(orderData && orderData.line_items) ? orderData.line_items : []) {
      if (!li || isSteelBodyLine(li)) continue; // HOPE-STEEL-ADDON: said by the Hope lines, never twice
      const part = /^(.*?)\s*Add-on$/i.exec(prop(li, '_AttachedTo'));
      if (!part) continue;
      const where = [prop(li, 'Wheel'), part[1].toLowerCase()].filter(Boolean).join(' ');
      const variant = String(li.variant_title || '').trim();
      const what = `${String(li.title || li.name || 'unnamed item').trim()}${variant && variant !== 'Default Title' ? ` (${variant})` : ''}`;
      const key = `${where ? `${where}: ` : ''}${what}`, q = Math.floor(Number(li.quantity));
      counts.set(key, (counts.get(key) || 0) + (q > 0 ? q : 1));
    }
    return [...counts].map(([text, n]) => `${text} x${n}`);
  } catch (error) {
    console.error('ADDON-LINES: could not read the order lines:', error);
    return [];
  }
}

/** A blue box at the top of the builder email. Not a warning: no subject change. */
export function addAddonSection(html, lines) {
  if (!lines.length) return html;
  const box = `<div style="background-color:#E7F1FF;padding:10px;border-radius:3px;margin-bottom:10px"><strong>Add-ons to order and fit:</strong><ul style="margin:6px 0 0">${lines.map((t) => `<li>${escapeText(t)}</li>`).join('')}</ul></div>`;
  return String(html).replace('<div class="container">', () => '<div class="container">' + box);
}
