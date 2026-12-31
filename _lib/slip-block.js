// SLIP-BLOCK: the short block for the customer's packing slip. It is appended to the END of the order note between two marker lines; the slip template prints only what is between them
// (and the whole note, as before, when there are no markers). The note above it is not changed: bench, cancel restock and the duplicate guard keep reading it.
// Whenever a clean block cannot be built the answer is '' and the slip prints the full note. Never throws.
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
const model = (title) => clean(String(title ?? '').replace(/\s+(Spokes?|Nipples?)$/i, ''));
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
 * @param {{ recipe: object, report: object, studio?: Array|null, studioKeyed?: boolean }} o  report = the finished build report (lengths, inventory, crosses);
 *   studio = the color data per wheel of a Studio order (standardExtra.wheels), studioKeyed = the order carries Studio data.
 * @returns {string} the block between the two markers, without a leading line break, or ''
 */
export function slipBlock({ recipe, report, studio = null, studioKeyed = false }) {
  try {
    const positions = recipe.buildType === 'Front' ? ['front'] : recipe.buildType === 'Rear' ? ['rear'] : recipe.buildType === 'Wheel Set' ? ['front', 'rear'] : [];
    const parts = recipe.components || {};
    const sections = [];
    for (const pos of positions) {
      const wheel = report[pos], rim = parts[`${pos}Rim`], hub = parts[`${pos}Hub`], spokes = parts[`${pos}Spokes`], nipples = parts[`${pos}Nipples`];
      const own = isOwn(rim) || isOwn(hub);
      const ok = !!(wheel && wheel.calculationSuccessful);
      if (!ok && !own) return ''; // a wheel that could not be calculated for another reason: no half block
      const colors = studioKeyed ? (studio || []).find((w) => w.position === pos) : null;
      if (studioKeyed && spokes && !colors) return '';

      const lines = [`${pos.toUpperCase()} WHEEL`];
      if (rim && !isOwn(rim)) lines.push(`Rim: ${rimText(ok ? wheel.inputs.rim : rim.title)}`);
      if (hub && !isOwn(hub)) lines.push(`Hub: ${hubText(hub.title, hub.variantTitle)}`);
      if (ok && wheel.inputs.freehubBody) lines.push(`Freehub body: ${clean(wheel.inputs.freehubBody)}`);
      if (spokes) { const l = partLines('Spokes', spokes, colors); if (!l) return ''; lines.push(...l); }
      if (nipples) { const l = partLines('Nipples', nipples, colors && colors.nipples ? colors.nipples : null); if (!l) return ''; lines.push(...l); }
      if (ok) {
        const lacing = crossText(wheel.crossPattern);
        const { left, right } = wheel.inventory || {};
        if (!lacing || !left || !right || !(left.length > 0) || !(right.length > 0)) return '';
        lines.push(`Lacing: ${lacing}`, `Spoke lengths: Left ${left.length} mm, Right ${right.length} mm`);
      }
      if (lines.length > 1) sections.push(lines.join('\n'));
    }
    if (!sections.length) return '';
    return `${SLIP_START}\nYOUR WHEEL BUILD\n\n${sections.join('\n\n')}\n${SLIP_END}`;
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
