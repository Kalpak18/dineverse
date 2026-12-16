// DineVerse perks maths — must match backend services/growth.js
// computeDiscounts() exactly, or the server refuses the order as "price changed".
export function computePerks(perks, base, useCredits) {
  let firstVisit = 0;
  if (perks?.first_visit && base >= perks.first_visit.min_bill) {
    firstVisit = Math.min(Math.round(base * perks.first_visit.percent / 100), perks.first_visit.max);
  }
  let credits = 0;
  if (useCredits && perks?.credits > 0) {
    const room = Math.floor((base - firstVisit) * (perks.max_use_pct ?? 50) / 100);
    credits = Math.max(0, Math.min(Math.floor(perks.credits), room));
  }
  return { firstVisit, credits };
}

// Flat app fee on app delivery/takeaway only (QR dine-in pays none)
export const appFeeFor = (growth, orderType) =>
  (orderType === 'delivery' || orderType === 'takeaway') ? Math.max(0, parseFloat(growth?.app_fee) || 0) : 0;
