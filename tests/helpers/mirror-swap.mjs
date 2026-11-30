// Studio mirror fix (phase 3): tests that compare today's picture code with an OLDER commit of _lib/wheel-svg.js (or of the theme's spoke-studio.js) take the OLD text and
// apply the same two-line swap (the DRIVE face draws 360 - a, the ROTOR face draws a), so "equal to what commit X drew" still means "nothing else changed".
// tests/mirror-fix.test.js proves separately that the swap is a pure left-right reflection of the old pictures.
const SWAPS = [
  ["const a1 = (pov === 'drive' ? p.hub : (360 - p.hub) % 360) * Math.PI / 180;", "const a1 = (pov === 'drive' ? (360 - p.hub) % 360 : p.hub) * Math.PI / 180;"],
  ["const a2 = (pov === 'drive' ? p.rim : (360 - p.rim) % 360) * Math.PI / 180;", "const a2 = (pov === 'drive' ? (360 - p.rim) % 360 : p.rim) * Math.PI / 180;"],
  ["var a1 = (o.pov === 'drive' ? p.hub : (360 - p.hub) % 360) * Math.PI / 180;", "var a1 = (o.pov === 'drive' ? (360 - p.hub) % 360 : p.hub) * Math.PI / 180;"],
  ["var a2 = (o.pov === 'drive' ? p.rim : (360 - p.rim) % 360) * Math.PI / 180;", "var a2 = (o.pov === 'drive' ? (360 - p.rim) % 360 : p.rim) * Math.PI / 180;"]
];
export function mirrorOld(src) {
  let s = String(src);
  for (const [a, b] of SWAPS) if (s.includes(a)) s = s.split(a).join(b); // text that already has the swap (or has no such line) is left alone
  return s;
}
