// Kitchen safety flags read from the order note and add-ons:
// allergies, Jain, no onion/garlic — shown in red on every ticket.
const RULES = [
  { key: 'allergy', label: 'ALLERGY', re: /allerg|\bnuts?\b|peanut|cashew|almond|gluten|lactose|dairy[- ]free|shellfish|prawn allergy|एलर्जी/i },
  { key: 'jain', label: 'JAIN', re: /\bjain\b|जैन/i },
  { key: 'no-onion-garlic', label: 'NO ONION / GARLIC', re: /(no|without|bina|बिना)\s*(onion|garlic|pyaa?z|lehsun|lasun|प्याज|लहसुन)|onion[- ]?free|garlic[- ]?free/i },
  { key: 'vegan', label: 'VEGAN', re: /\bvegan\b/i },
];

export function dietaryFlags(order) {
  const mods = (order?.items || []).flatMap((i) => (Array.isArray(i.selected_modifiers) ? i.selected_modifiers.map((m) => m.option_name) : []));
  const text = [order?.notes, ...mods].filter(Boolean).join(' · ');
  if (!text) return [];
  return RULES.filter((r) => r.re.test(text)).map(({ key, label }) => ({ key, label }));
}

// Free food, so the kitchen and the till both know it isn't charged
export const compLabel = (order) => (order?.comp_type === 'staff' ? 'STAFF MEAL' : order?.comp_type === 'guest' ? 'ON THE HOUSE' : null);

// RUSH orders first (earliest flagged first), then oldest first
export function rushFirst(a, b) {
  const ra = a.rush_at ? new Date(a.rush_at).getTime() : null;
  const rb = b.rush_at ? new Date(b.rush_at).getTime() : null;
  if (ra != null && rb == null) return -1;
  if (rb != null && ra == null) return 1;
  if (ra != null && rb != null && ra !== rb) return ra - rb;
  return new Date(a.created_at) - new Date(b.created_at);
}
