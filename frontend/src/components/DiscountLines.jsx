import { Gift, Coins } from 'lucide-react';

// Discount lines on a customer bill: the café's own offer, then what
// DineVerse paid for (first-visit offer, every-order saving, credits) — named, so customers see
// exactly where their savings came from.
export default function DiscountLines({ order, c, small = false }) {
  const total = parseFloat(order?.discount_amount || 0);
  if (!(total > 0)) return null;
  const fv = parseFloat(order.first_visit_discount || 0);
  const sv = parseFloat(order.instant_discount || 0);
  const cr = parseFloat(order.credits_used || 0);
  const cafe = Math.max(0, total - fv - sv - cr);
  const cls = `flex justify-between text-green-600 ${small ? 'text-xs' : ''}`;
  return (
    <>
      {cafe > 0 && <div className={cls}><span>Discount</span><span>−{c(cafe)}</span></div>}
      {fv > 0 && <div className={cls}><span className="inline-flex items-center gap-1.5"><Gift className={small ? 'w-3.5 h-3.5' : 'w-4 h-4'} />First visit offer · DineVerse</span><span>−{c(fv)}</span></div>}
      {sv > 0 && <div className={cls}><span className="inline-flex items-center gap-1.5"><Gift className={small ? 'w-3.5 h-3.5' : 'w-4 h-4'} />Reward · paid by DineVerse</span><span>−{c(sv)}</span></div>}
      {cr > 0 && <div className={cls}><span className="inline-flex items-center gap-1.5"><Coins className={small ? 'w-3.5 h-3.5' : 'w-4 h-4'} />DineVerse credits</span><span>−{c(cr)}</span></div>}
    </>
  );
}
