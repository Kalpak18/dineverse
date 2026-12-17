// DineVerse perks maths — must match backend services/growth.js
// computeDiscounts() exactly, or the server refuses the order as "price changed".
export function computePerks(perks, base, useCredits) {
  let firstVisit = 0;
  if (perks?.first_visit && base >= perks.first_visit.min_bill) {
    firstVisit = Math.min(Math.round(base * perks.first_visit.percent / 100), perks.first_visit.max);
  }
  // Every-order saving only when the first-visit offer doesn't apply
  let saving = 0;
  if (!firstVisit && perks?.saving && base >= perks.saving.min_bill) {
    saving = Math.min(Math.round(base * perks.saving.percent / 100), perks.saving.max);
  }
  let credits = 0;
  if (useCredits && perks?.credits > 0) {
    const room = Math.floor((base - firstVisit - saving) * (perks.max_use_pct ?? 50) / 100);
    credits = Math.max(0, Math.min(Math.floor(perks.credits), room));
  }
  return { firstVisit, saving, credits };
}

// Flat app fee on app delivery/takeaway only (QR dine-in pays none)
export const appFeeFor = (growth, orderType) =>
  (orderType === 'delivery' || orderType === 'takeaway') ? Math.max(0, parseFloat(growth?.app_fee) || 0) : 0;
