// SLIP-BLOCK: the short block for the customer's packing slip. It is appended to the END of the order note between two marker lines; the slip template prints only what is between them
// (and the whole note, as before, when there are no markers). The note above it is not changed: bench, cancel restock and the duplicate guard keep reading it.
// Whenever a clean block cannot be built the answer is '' and the slip prints the full note. Never throws.
import { freehubBodyName } from './order-lines.js';
import { HUB_CARE_RULES, HUB_CARE_TEXTS, ruleMatchesTitle } from './hub-care-config.js';

export const SLIP_START = 'CUSTOMER SLIP START';
export const SLIP_END = 'CUSTOMER SLIP END';
export const NOTE_LIMIT = 5000; // Shopify refuses a longer order note, and then nothing would be written at all

const clean = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
const colorOf = (c) => {
  const opt = c && Array.isArray(c.selectedOptions) ? c.selectedOptions.find((o) => o && o.name === 'Color') : null;
  const v = clean((opt && opt.value) || (c && c.selectedColor) || (c && c.variantTitle));
  return v === 'Default Title' || v === '-' ? '' : v;
};
// "Berd PolyLight Spokes" -> "Berd PolyLight"; "Sapim Aluminum Nipples" -> "Sapim Aluminum"
const model = (title) => clean(String(title ?? '').replace(/\s+Spokes?-\s*/i, ' ').replace(/\s+(Spokes?|Nipples?)$/i, '')); // "Sapim CX-Ray Spokes- J-Bend" -> "Sapim CX-Ray J-Bend"
// a Berd color is stored as "White Berd": the model already says Berd
const shade = (color, modelName) => (/^berd\b/i.test(modelName) ? clean(color).replace(/\s+Berd$/i, '') : clean(color));
const unusable = (color) => !color || /custom/i.test(color);

/** "Reserve 48 GR 700c Carbon Rim - 700c" -> "Reserve 48 GR 700c" */
export function rimText(label) {
  const [first, ...rest] = clean(label).split(' - ');
  const name = clean(first.replace(/\s+(Carbon |Alloy )?Rim(?!.*\bRim\b)/i, ''));
  return [name, ...rest.filter((p) => !name.toLowerCase().includes(p.toLowerCase()))].join(' - ');
}

/** "DT Swiss 180 SP Front Hub - Centerlock" + "24h / Black / 12x100mm" -> "DT Swiss 180 SP, Centerlock, 12x100mm, Black, 24h" */
export function hubText(title, variantText) {
  const [name, ...extra] = clean(title).split(' - ');
  const values = [...extra, ...String(variantText ?? '').split(' / ')].map(clean).filter((v) => v && v !== 'Default Title' && v !== '-');
  const holes = values.filter((v) => /^\d+h$/i.test(v));
  const spacing = values.filter((v) => /\d+\s*x\s*\d+|\d+\s*mm$/i.test(v));
  const type = extra.map(clean).filter((v) => !spacing.includes(v) && !holes.includes(v));
  const rest = values.filter((v) => !holes.includes(v) && !spacing.includes(v) && !type.includes(v));
  const seen = new Set();
  return [clean(name.replace(/\s+(Front|Rear) Hub\b/i, '')), ...type, ...spacing, ...rest, ...holes]
    .filter((v) => v && !seen.has(v.toLowerCase()) && seen.add(v.toLowerCase())).join(', ');
}

const crossText = (c) => {
  const l = c && typeof c === 'object' ? c.left : c, r = c && typeof c === 'object' ? c.right : c;
  if (l === undefined || l === null || r === undefined || r === null) return '';
  return l === r ? `${l}-Cross` : `Left ${l}-Cross, Right ${r}-Cross`;
};
const counts = (list, modelName) => list.map((c) => `${c.n} ${shade(c.color, modelName)}`).join(', ');

// Spoke or nipple lines of one wheel. studio = the wheel's color data of a Studio order (or its .nipples), else the part of the recipe. null = cannot say.
function partLines(word, part, studio) {
  const name = model((part && part.title) || (studio && (studio.spokeProduct || studio.product)));
  if (!name) return null;
  if (studio) {
    const all = (studio.counts && studio.counts.all) || [];
    if (!all.length || all.some((c) => unusable(c.color))) return null;
    if (all.length === 1) return [`${word}: ${name}, ${shade(all[0].color, name)}`];
    const labels = studio.sideLabels;
    return [`${word}: ${name}`, `${labels.drive} colors: ${counts(studio.counts.drive, name)}`, `${labels.rotor} colors: ${counts(studio.counts.rotor, name)}`];
  }
  const color = colorOf(part);
  if (/custom/i.test(color)) return null;
  return [color ? `${word}: ${name}, ${shade(color, name)}` : `${word}: ${name}`];
}

const isOwn = (part) => !!part && (part.supplied === true || part.vendor === 'Your Own Component' || /your own/i.test(part.title || ''));

/**
 * preconfigured = the product name as on the order (a preconfigured build): the name heads the block and a line that has no real data is left out instead of giving up the block.
 * @param {{ recipe: object, report: object, studio?: Array|null, studioKeyed?: boolean, preconfigured?: string|null }} o  report = the finished build report (lengths, inventory, crosses);
 *   studio = the color data per wheel of a Studio order (standardExtra.wheels), studioKeyed = the order carries Studio data.
 * @returns {string} the block between the two markers, without a leading line break, or ''
 */
export function slipBlock({ recipe, report, studio = null, studioKeyed = false, preconfigured = null }) {
  try {
    const positions = recipe.buildType === 'Front' ? ['front'] : recipe.buildType === 'Rear' ? ['rear'] : recipe.buildType === 'Wheel Set' ? ['front', 'rear'] : [];
    const parts = recipe.components || {};
    const sections = [], pre = clean(preconfigured);
    for (const pos of positions) {
      const wheel = report[pos], rim = parts[`${pos}Rim`], hub = parts[`${pos}Hub`], spokes = parts[`${pos}Spokes`], nipples = parts[`${pos}Nipples`];
      const own = isOwn(rim) || isOwn(hub);
      const ok = !!(wheel && wheel.calculationSuccessful);
      if (!ok && !own && !pre) return ''; // a wheel that could not be calculated for another reason: no half block
      const colors = studioKeyed ? (studio || []).find((w) => w.position === pos) : null;
      const unknownColors = studioKeyed && spokes && !colors; // never the recipe's color for a Studio wheel whose colors could not be read
      if (unknownColors && !pre) return '';

      const lines = [`${pos.toUpperCase()} WHEEL`];
      if (rim && !isOwn(rim)) lines.push(`Rim: ${rimText(ok ? wheel.inputs.rim : rim.title)}`);
      if (hub && !isOwn(hub)) lines.push(`Hub: ${hubText(hub.title, hub.variantTitle)}`);
      const freehub = ok ? wheel.inputs.freehubBody : (pre && pos === 'rear' ? freehubBodyName(recipe) : null);
      if (freehub) lines.push(`Freehub body: ${clean(freehub)}`);
      if (spokes && !unknownColors) { const l = partLines('Spokes', spokes, colors); if (l) lines.push(...l); else if (!pre) return ''; }
      if (nipples) { const l = partLines('Nipples', nipples, colors && colors.nipples ? colors.nipples : null); if (l) lines.push(...l); else if (!pre) return ''; }
      if (ok) {
        const lacing = crossText(wheel.crossPattern);
        const { left, right } = wheel.inventory || {};
        const lengths = !!(left && right && left.length > 0 && right.length > 0);
        if ((!lacing || !lengths) && !pre) return '';
        if (lacing) lines.push(`Lacing: ${lacing}`);
        if (lengths) lines.push(`Spoke lengths: Left ${left.length} mm, Right ${right.length} mm`);
      }
      if (lines.length > 1) sections.push(lines.join('\n'));
    }
    const care = careLines(parts, positions); // HUB-CARE: only under a block that has a wheel
    if (care.length && sections.length) sections.push(care.join('\n'));
    if (pre) sections.unshift(pre);
    return wrap(sections);
  } catch (e) {
    console.warn('SLIP-BLOCK: not written:', e && e.message);
    return '';
  }
}

// HUB-CARE: one line per listed hub in the build that the shop supplies
const careLines = (parts, positions) => [...new Set(HUB_CARE_RULES
  .filter((r) => positions.includes(r.position) && parts[`${r.position}Hub`] && !isOwn(parts[`${r.position}Hub`]) && ruleMatchesTitle(r, parts[`${r.position}Hub`].title))
  .map((r) => HUB_CARE_TEXTS[r.textId].slipLine))];

const wrap = (sections) => (sections.length ? `${SLIP_START}\nYOUR WHEEL BUILD\n\n${sections.join('\n\n')}\n${SLIP_END}` : '');

// spoke map of the wrong size, or a cart that says other colors than the Studio: the colors are not known well enough to print
const COLORS_UNSURE = /entries but the wheel has|do not match the Studio colors/;

/**
 * The block of an I9 System order, from the finished System report: its wheels and the lengths its note prints (left = rotor side, right = drive side).
 * No nipple line (a System spoke has no nipple) and no lacing line (the note states none and the crossing in the report is the picture's).
 */
export function systemSlipBlock({ report, recipe }) {
  try {
    const sections = [];
    for (const w of report.wheels) {
      const l = report.lengths[w.position];
      const has = !!(l && !l.pending && Number.isFinite(l.left) && Number.isFinite(l.right));
      if ((!has && !w.supplied) || (w.warnings || []).some((t) => COLORS_UNSURE.test(t))) return '';
      const lines = [`${w.position.toUpperCase()} WHEEL`];
      if (!(w.supplied && w.supplied.rim)) lines.push(`Rim: ${rimText(w.rimTitle)}`);
      if (!(w.supplied && w.supplied.hub)) {
        const hub = hubText(w.hubTitle, w.hubVariantTitle);
        lines.push(`Hub: ${hub.toLowerCase().includes(w.hubColor.toLowerCase()) ? hub : `${hub}, ${w.hubColor}`}`);
      }
      const freehub = w.position === 'rear' ? freehubBodyName(recipe) || freehubBodyName({ components: { rearComponentFreehub: { variantTitle: w.freehub } } }) : null;
      if (freehub) lines.push(`Freehub body: ${clean(freehub)}`);
      const name = 'Industry Nine SYSTEM';
      if (w.counts.all.some((c) => unusable(c.color))) return '';
      if (w.isMultiColor) lines.push(`Spokes: ${name}`, `${(w.sideLabels && w.sideLabels.drive) || 'Drive side'} colors: ${counts(w.counts.drive, name)}`, `${(w.sideLabels && w.sideLabels.rotor) || 'Rotor side'} colors: ${counts(w.counts.rotor, name)}`);
      else lines.push(`Spokes: ${name}, ${w.counts.all[0].color}`);
      if (has) lines.push(`Spoke lengths: Left ${l.left} mm, Right ${l.right} mm`);
      sections.push(lines.join('\n'));
    }
    return wrap(sections);
  } catch (e) {
    console.warn('SLIP-BLOCK: not written:', e && e.message);
    return '';
  }
}

/** The note with the block at its end; the note as it is when there is no block, when one is already there, or when it would not fit. */
export function withSlipBlock(note, block, deliveredNote) {
  if (!block) return note;
  const before = String(deliveredNote || '');
  // a note that was delivered with a report or a marker in it (a resend after processing, an old note, a copied order) is left alone
  if (before.includes(SLIP_START) || before.includes(SLIP_END) || before.includes('AUTOMATED SPOKE CALCULATION')) return note;
  const out = `${note}\n\n${block}`;
  return out.length > NOTE_LIMIT ? note : out;
}
