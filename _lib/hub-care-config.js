// HUB-CARE: which parts get a one-time care reminder, and what it says. To add a maker or model, add one line to HUB_CARE_RULES (and a text entry if its instructions differ).
//   maker     the start of the hub title in the store ("Chris King R45D Rear Hub - Centerlock")
//   position  'rear' or 'front'
//   models    null = every model of that maker, else a list of words one of which the title must contain (['R45', 'Boost'])
//   excludeModels  words; a title containing one is left out
//   delayDays days after the last shipment; an order more than LATE_DAYS past that is dropped, never sent very late
export const HUB_CARE_RULES = [
  // BMX left out until the break-in instruction is confirmed.
  { id: 'chris-king-rear', maker: 'Chris King', position: 'rear', models: null, excludeModels: ['BMX'], delayDays: 28, textId: 'chris-king-rear' }
];
export const LATE_DAYS = 17; // 28 + 17 = day 45 is the last day an email still goes out

// A verified how-to link can be added without a code change: set the env variable named in linkEnv to an https address.
export const HUB_CARE_TEXTS = {
  'chris-king-rear': {
    subject: 'A quick tip for your Chris King rear hub',
    intro: [
      'Just a friendly heads-up, in case it\'s useful: Chris King asks every owner to give their rear hub a quick bearing adjustment check after the first 10 to 20 hours of riding.',
      'The bearings wear in over that time, and the hub needs a small readjustment afterward to take out any play. It\'s quick and you only need a T10 Torx key (or a 2.5 mm hex key on some hubs):'
    ],
    steps: ['Loosen the clamp screw (counter clockwise).', 'Rotate the adjustment clamp clockwise to eliminate play.', 'Tighten the clamp screw (clockwise) to 1.1 Nm.'],
    outro: ['If anything feels off, or you\'d rather not do it yourself, just reply to this email and I\'ll help.', 'Thanks again for riding LoamLabs wheels.'],
    signature: ['Jerry', 'LoamLabs'],
    footer: 'You are getting this one-time note because your LoamLabs order included a Chris King rear hub.',
    slipLine: 'Chris King rear hub: please re-check the bearing adjustment after your first 10 to 20 hours of riding (T10 or 2.5 mm hex key, 1.1 Nm).',
    linkEnv: 'HUB_CARE_LINK_CHRIS_KING_REAR'
  }
};

/** Does this hub title fall under the rule? Only real hub titles ("... Rear Hub" then the end or " - "), so parts and kits for a hub never match. */
export function ruleMatchesTitle(rule, title) {
  const t = String(title || '').trim();
  if (!t.toLowerCase().startsWith(rule.maker.toLowerCase() + ' ')) return false;
  if (!new RegExp(`\\b${rule.position} hub( - |$)`, 'i').test(t)) return false;
  if ((rule.excludeModels || []).some((m) => t.toLowerCase().includes(String(m).toLowerCase()))) return false;
  return !rule.models || rule.models.some((m) => t.toLowerCase().includes(String(m).toLowerCase()));
}
