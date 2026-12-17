import { Wallet, Clock, Gift, Smartphone } from 'lucide-react';
import { fmtCurrency } from '../utils/formatters';

// Who paid what on an order, in a word or two each, so the café never has to
// guess: the takeaway advance (and what's still due), the reward DineVerse
// pays back, and the app fee the café holds for DineVerse.
const chip = 'inline-flex items-center gap-1 text-[10px] font-semibold px-1.5 py-0.5 rounded-full border whitespace-nowrap';

export default function MoneyFlags({ order, currency }) {
  const c = (n) => fmtCurrency(n, currency);
  const total = parseFloat(order.final_amount || order.total_amount) || 0;
  const paid = parseFloat(order.amount_paid) || 0;
  const due = Math.max(0, Math.round((total - paid) * 100) / 100);
  const advance = order.advance_status === 'paid' ? parseFloat(order.advance_amount) || 0 : 0;
  const dv = parseFloat(order.platform_discount_amount) || 0;
  const fee = parseFloat(order.platform_fee) || 0;
  const open = !['paid', 'cancelled'].includes(order.status);
  if (!advance && !dv && !fee) return null;
  return (
    <div className="mt-1.5 flex flex-wrap gap-1" data-testid="money-flags">
      {advance > 0 && (
        <span className={`${chip} bg-emerald-50 text-emerald-700 border-emerald-200`} title={order.advance_utr ? `UPI ref ${order.advance_utr}` : undefined}>
          <Smartphone className="w-3 h-3" />Advance {c(advance)} · UPI
        </span>
      )}
      {advance > 0 && open && due > 0.004 && (
        <span className={`${chip} bg-amber-50 text-amber-800 border-amber-200`}>
          <Clock className="w-3 h-3" />Due {c(due)}
        </span>
      )}
      {dv > 0 && (
        <span className={`${chip} bg-violet-50 text-violet-700 border-violet-200`} title="DineVerse pays this back to you">
          <Gift className="w-3 h-3" />DineVerse pays {c(dv)}
        </span>
      )}
      {fee > 0 && (
        <span className={`${chip} bg-gray-50 text-gray-600 border-gray-200`} title="Collected from the customer for DineVerse">
          <Wallet className="w-3 h-3" />App fee {c(fee)}
        </span>
      )}
    </div>
  );
}
