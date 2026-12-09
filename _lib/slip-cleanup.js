// _lib/slip-cleanup.js
// SLIP-PICTURES: the pure part of scripts/slip-pictures-cleanup.mjs (which files are old enough to remove). The engine NEVER deletes these files by itself; Jerry keeps them at least 24 months
// (each is a few hundred KB) and runs the script by hand, which lists first and asks before it removes anything.
export const MIN_MONTHS = 24;
export const SLIP_FILE_RE = /^slip-\d{1,9}-(front|rear)\.png$/;          // only files that look exactly like ours are ever touched
export const fileNameOfUrl = (u) => { try { return decodeURIComponent(new URL(u).pathname.split('/').pop() || ''); } catch (e) { return ''; } };

/** nodes: [{ id, createdAt, image: { url } }] (Shopify files). Returns the slip files older than `months` months, oldest first; months below 24 is refused. */
export function selectOldSlipFiles(nodes, { months = MIN_MONTHS, now = Date.now() } = {}) {
  if (!(Number(months) >= MIN_MONTHS)) throw new Error(`the slip pictures are kept at least ${MIN_MONTHS} months; ${months} is too short`);
  const cutoff = new Date(now); cutoff.setMonth(cutoff.getMonth() - Number(months));
  return (nodes || [])
    .map((n) => ({ id: n && n.id, createdAt: n && n.createdAt, name: fileNameOfUrl(n && n.image && n.image.url) }))
    .filter((f) => f.id && SLIP_FILE_RE.test(f.name) && f.createdAt && new Date(f.createdAt) < cutoff)
    .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
}
