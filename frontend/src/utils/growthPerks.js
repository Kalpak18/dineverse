// DineVerse rewards maths — must match backend services/growth.js
// computeDiscounts() exactly, or the server refuses the order as "price changed".
export function computePerks(perks, base, useCredits) {
  const r = perks?.ladder?.reward;
  const reward = r && base >= r.min_bill ? Math.min(r.amount, Math.floor(base)) : 0;
  let credits = 0;
  if (useCredits && perks?.credits > 0) {
    const room = Math.floor((base - reward) * (perks.max_use_pct ?? 50) / 100);
    credits = Math.max(0, Math.min(Math.floor(perks.credits), room));
  }
  return { reward, credits };
}

// App fee (shown openly): takeaway ₹8 under ₹299 / ₹12 from ₹299, delivery
// ₹12, dine-in ₹0 — the admin can change these. itemTotal = food before discounts.
export function appFeeFor(growth, orderType, itemTotal = 0) {
  const f = growth?.fees;
  const n = (v) => Math.max(0, parseFloat(v) || 0);
  // Older API: one flat fee on app delivery/takeaway
  if (!f) return (orderType === 'delivery' || orderType === 'takeaway') ? n(growth?.app_fee) : 0;
  if (orderType === 'takeaway') return itemTotal >= n(f.takeaway_cutoff) ? n(f.takeaway_high) : n(f.takeaway_low);
  if (orderType === 'delivery') return n(f.delivery);
  return n(f.dine_in);
}

// What the next rewards look like, in a few words (cart + order screens)
export function ladderLine(ladder) {
  if (!ladder) return null;
  const { visits = 0, stamps } = ladder;
  if (visits === 0) return null;
  if (visits === 1) return 'This visit unlocks a reward for your next one';
  if (stamps) return `Stamp card: ${stamps.done} of ${stamps.every} — ${stamps.every - stamps.done} more for a reward`;
  return null;
}

// Advance on takeaway: the café's UPI takes 50% or full before cooking
export const advanceAmount = (total, pct) => (pct === 100 ? total : Math.ceil(total * pct / 100));
