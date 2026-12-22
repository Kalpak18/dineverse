import { useState, useEffect, useCallback } from 'react';
import { getCommissionSummary, createCommissionPaymentOrder, verifyCommissionPaymentResult, reportCommissionPayment, presignCommissionProof } from '../../services/api';
import ProofUpload from '../../components/ProofUpload';
import { useAuth } from '../../context/AuthContext';
import toast from 'react-hot-toast';
import LoadingSpinner from '../../components/LoadingSpinner';
import UpiQr from '../../components/UpiQr';
import { Link } from 'react-router-dom';
import { loadRazorpayScript } from '../../utils/razorpayLoader';
import { Banknote, Check, CircleCheck, CreditCard, Gift, Landmark, Lightbulb, Mail, Send, Smartphone, Zap } from 'lucide-react';
import { fmtToken } from '../../utils/formatters';

// Same rule as the rest of the app: ₹8 for whole rupees, ₹8.50 otherwise
function fmt(n) {
  const v = Number(n || 0);
  const whole = Math.abs(v - Math.round(v)) < 0.005;
  return v.toLocaleString('en-IN', whole ? { maximumFractionDigits: 0 } : { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function fmtInt(n) {
  return Number(n || 0).toLocaleString('en-IN');
}
function monthLabel(isoDate) {
  return new Date(isoDate).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' });
}

const MODE_LABEL = { cash: 'Cash', upi: 'UPI', card: 'Card', online: 'Online (Razorpay)' };
const STATUS_BADGE = {
  auto_deducted: { text: 'Auto-settled', cls: 'bg-green-100 text-green-700' },
  cash_due:      { text: 'To remit',     cls: 'bg-orange-100 text-orange-700' },
  collected:     { text: 'Remitted',     cls: 'bg-gray-100 text-gray-500' },
  pending:       { text: 'Pending',      cls: 'bg-yellow-100 text-yellow-700' },
};

// Cleared balances, month by month (both directions)
function BalanceHistory({ history }) {
  if (!history?.length) return null;
  const groups = [];
  for (const h of history) {
    const m = new Date(h.settled_at).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
    if (!groups.length || groups[groups.length - 1].month !== m) groups.push({ month: m, items: [] });
    groups[groups.length - 1].items.push(h);
  }
  return (
    <details className="rounded-2xl border border-gray-200 bg-white p-5" data-testid="balance-history">
      <summary className="cursor-pointer font-semibold text-gray-900">Cleared balances</summary>
      <p className="text-xs text-gray-500 mt-1">Screenshots are kept for 90 days.</p>
      <div className="mt-3 space-y-3">
        {groups.map((g) => (
          <div key={g.month}>
            <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">{g.month}</p>
            {g.items.map((h) => (
              <div key={h.id} className="flex items-start justify-between gap-3 py-1.5 border-b border-gray-50 last:border-0 text-sm">
                <div className="min-w-0">
                  <p className="font-medium text-gray-900">{h.net < 0 ? `DineVerse paid you ₹${fmt(-h.net)}` : h.net > 0 ? `You paid ₹${fmt(h.net)}` : 'Balanced out (₹0)'}</p>
                  {h.notes && <p className="text-xs text-gray-500 truncate">{h.notes}</p>}
                </div>
                <div className="text-right flex-shrink-0">
                  <p className="text-xs text-gray-500">{new Date(h.settled_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</p>
                  {h.payment_reference && <p className="text-[11px] text-gray-400 font-mono">{h.payment_reference}</p>}
                  {(h.cafe_proof_url || h.admin_proof_url) && (
                    <a href={h.admin_proof_url || h.cafe_proof_url} target="_blank" rel="noreferrer" className="text-[11px] font-semibold text-brand-600 underline">Screenshot</a>
                  )}
                </div>
              </div>
            ))}
          </div>
        ))}
      </div>
    </details>
  );
}

// Platform charge: free months, then a share of food sales by size (same
// rules as on business.dine-verse.com)
function PlatformChargeCard({ pc }) {
  if (!pc) return null;
  const until = new Date(pc.free_until).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
  return (
    <div className="rounded-2xl border border-gray-200 bg-white p-5" data-testid="platform-charge">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">Platform charge</p>
          {pc.in_free_period ? (
            <p className="text-lg font-bold text-gray-900 mt-0.5">Free until {until}</p>
          ) : (
            <p className="text-lg font-bold text-gray-900 mt-0.5">₹{fmt(pc.this_month.amount)} this month so far</p>
          )}
          <p className="text-sm text-gray-600 mt-0.5">
            <b className="text-gray-800">{pc.tier.label} plan</b> · {pc.tables} table{pc.tables === 1 ? '' : 's'} · {pc.tier.pct}% of food sales{pc.tier.cap > 0 ? `, never more than ₹${fmtInt(pc.tier.cap)} a month` : ''}
            {pc.in_free_period ? ', from the day after.' : `. Sales so far ₹${fmt(pc.this_month.sales)}.`}
          </p>
        </div>
        {pc.due > 0 && (
          <div className="text-right flex-shrink-0">
            <p className="text-xs text-gray-500">Due</p>
            <p className="text-lg font-black text-orange-600">₹{fmt(pc.due)}</p>
          </div>
        )}
      </div>
      <details className="mt-3 text-sm text-gray-600">
        <summary className="cursor-pointer font-semibold text-gray-800">How it works</summary>
        <ul className="mt-2 space-y-1 list-disc pl-5">
          <li>Food sales = paid bills before tax. Not counted: the customer's app fee, delivery fee and tips, and the money you gave away in your own offers.</li>
          <li>Your plan goes by your active tables: {pc.tiers.map((t, i) => `${t.label} (${t.max_tables == null ? `${(pc.tiers[i - 1]?.max_tables || 0) + 1}+ tables` : i === 0 ? `up to ${t.max_tables} tables` : `${(pc.tiers[i - 1]?.max_tables || 0) + 1} to ${t.max_tables} tables`}) ${t.pct}%${t.cap > 0 ? `, never more than ₹${fmtInt(t.cap)} a month` : ''}`).join(' · ')}.</li>
          <li>Worked out once a month and settled with your DineVerse balance: if DineVerse holds money for you, it is taken from that; otherwise you pay it by UPI.</li>
        </ul>
      </details>
    </div>
  );
}

export default function BillingPage() {
  const { cafe } = useAuth();
  const [data, setData]       = useState(null);
  const [loading, setLoading] = useState(true);
  const [tab, setTab]         = useState('overview');
  const [paying, setPaying]   = useState(false);
  const [payAnyway, setPayAnyway] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    getCommissionSummary()
      .then((res) => setData(res.data))
      .catch(() => toast.error('Failed to load revenue data'))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => { load(); }, [load]);

  const handlePayCommission = async () => {
    setPaying(true);
    try {
      const loaded = await loadRazorpayScript();
      if (!loaded) { toast.error('Razorpay failed to load. Check internet connection.'); return; }

      const { data: order } = await createCommissionPaymentOrder();

      await new Promise((resolve, reject) => {
        const rzp = new window.Razorpay({
          key: order.keyId,
          amount: order.amountPaise,
          currency: order.currency,
          name: 'DineVerse',
          description: `Platform service fee — ${order.cafeName}`,
          order_id: order.orderId,
          prefill: { name: cafe?.name || '', email: cafe?.email || '' },
          theme: { color: '#f97316' },
          handler: async (response) => {
            try {
              await verifyCommissionPaymentResult({
                razorpay_order_id:   response.razorpay_order_id,
                razorpay_payment_id: response.razorpay_payment_id,
                razorpay_signature:  response.razorpay_signature,
              });
              toast.success(`₹${fmt(order.amount)} remitted to DineVerse successfully!`);
              load();
              resolve();
            } catch (err) {
              toast.error(err.response?.data?.message || 'Payment verification failed');
              reject(err);
            }
          },
          modal: { ondismiss: () => resolve() },
        });
        rzp.open();
      });
    } catch (err) {
      if (err?.response?.data?.message) toast.error(err.response.data.message);
    } finally {
      setPaying(false);
    }
  };

  if (loading) return <LoadingSpinner />;
  if (!data) return (
    <div className="card text-center py-16 text-gray-400">Could not load billing data. Please refresh.</div>
  );

  const rate              = parseFloat(data.commission_rate ?? 2);
  const fees              = data.fees || { takeaway_low: 4, takeaway_high: 6, takeaway_cutoff: 299, delivery: 12 };
  const growthPct         = parseFloat(data.growth_fee_pct ?? 0);
  const cashOwed          = parseFloat(data.cash_commission_owed || 0);     // net after discount credit (clamped at 0)
  const cashGross         = parseFloat(data.cash_commission_gross || 0);    // before credit
  const platformCredit    = parseFloat(data.platform_discount_credit || 0); // DineVerse-funded offers (cash stream)
  const onlineCredit      = parseFloat(data.online_platform_credit || 0);   // DineVerse-funded offers (online stream)
  const dineVerseOwesYou  = parseFloat(data.dineverse_owes_owner || 0);     // > 0 if total credit exceeds owed
  const onlineSettled     = parseFloat(data.online_commission_auto || 0);
  const cashNetYours      = parseFloat(data.cash_net_yours || 0);
  const onlineReceived    = parseFloat(data.online_net_received || 0);
  const monthNet          = parseFloat(data.month_net_revenue || 0);
  const totalNet          = parseFloat(data.total_net_revenue || 0);
  const totalGmv          = parseFloat(data.total_gmv || 0);
  const totalComm         = parseFloat(data.total_commission || 0);
  const owedEarlier       = parseFloat(data.cash_owed_earlier || 0);
  const smallBelow        = parseFloat(data.small_settle_below ?? 100);
  // Small balances aren't worth a payment: they roll into month-end
  const isSmall           = cashOwed > 0 && cashOwed < smallBelow;
  // Pay options: always for bigger amounts, a claim already sent, or on request
  const showPay           = !isSmall || payAnyway || !!data.balance?.pending_claim;
  const onlineOrders      = data.online_orders === true;

  return (
    <div className="space-y-5 max-w-3xl">

      {/* ── Hero card ── */}
      <div className="rounded-3xl bg-gradient-to-br from-gray-900 to-gray-800 text-white p-6 space-y-5 shadow-xl">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-xs text-gray-400 uppercase tracking-widest font-medium">Your revenue (all time)</p>
            <p className="text-4xl font-black mt-1">₹{fmt(totalNet)}</p>
            <p className="text-xs text-gray-400 mt-1.5">Your food prices, 100% to you</p>
          </div>
          {/* Rate badge */}
          <div className="flex-shrink-0 bg-white/10 border border-white/20 rounded-2xl px-4 py-3 text-center min-w-[80px]">
            <p className="text-xs text-gray-300 font-semibold uppercase tracking-wide">App fee</p>
            <p className="text-2xl font-black leading-none mt-0.5">₹{fees.takeaway_low}–{fees.takeaway_high}</p>
            <p className="text-xs text-gray-400 mt-0.5">app takeaway/delivery</p>
          </div>
        </div>

        {/* This month row */}
        <div className="grid grid-cols-3 gap-3">
          <div className="rounded-2xl bg-white/10 p-3 text-center">
            <p className="text-lg font-black">₹{fmt(data.month_gmv)}</p>
            <p className="text-xs text-gray-300 mt-0.5">Customer bills (this month)</p>
          </div>
          <div className="rounded-2xl bg-white/10 p-3 text-center">
            <p className="text-lg font-black text-green-300">₹{fmt(monthNet)}</p>
            <p className="text-xs text-gray-300 mt-0.5">Your earnings (this month)</p>
          </div>
          <div className="rounded-2xl bg-white/10 p-3 text-center">
            <p className="text-lg font-black text-orange-300">₹{fmt(data.month_commission)}</p>
            <p className="text-xs text-gray-300 mt-0.5">App fees (this month)</p>
          </div>
        </div>

        {/* Key message */}
        <p className="text-xs text-gray-400 text-center border-t border-white/10 pt-3">
          Dine-in has <strong className="text-white">no DineVerse fee</strong>. App takeaway customers pay ₹{fees.takeaway_low} (₹{fees.takeaway_high} from ₹{fees.takeaway_cutoff}), delivery ₹{fees.delivery}. Your prices are never touched.
        </p>
      </div>

      <PlatformChargeCard pc={data.platform_charge} />
      <BalanceHistory history={data.history} />

      {/* ── Settlement banner (3 states: owe / clear / DineVerse owes you) ── */}
      {dineVerseOwesYou > 0 ? (
        <div className="rounded-2xl border-2 border-purple-300 bg-purple-50 p-5">
          <div className="flex items-start gap-3">
            <span className="w-10 h-10 rounded-xl bg-purple-100 text-purple-600 flex items-center justify-center flex-shrink-0"><Zap className="w-5 h-5" /></span>
            <div className="flex-1 min-w-0">
              <p className="font-bold text-purple-800 text-base">
                DineVerse owes you ₹{fmt(dineVerseOwesYou)}
              </p>
              <p className="text-sm text-purple-700 mt-0.5">
                DineVerse rewards credited to you are more than what you owe DineVerse. The difference is sent to your UPI at month end. Nothing to do.
              </p>
              <div className="mt-2 text-xs text-purple-600 space-y-0.5">
                {platformCredit > 0 && <div>· ₹{fmt(platformCredit)} DineVerse rewards credited (counter orders)</div>}
                {onlineCredit > 0   && <div>· ₹{fmt(onlineCredit)} DineVerse rewards credited (online orders)</div>}
                <div>· minus ₹{fmt(cashGross)} app fees you collected for DineVerse</div>
                {data.platform_charge?.due > 0 && <div>· minus ₹{fmt(data.platform_charge.due)} platform charge</div>}
              </div>
              {data.balance?.upi_id ? (
                <p className="mt-2 text-sm text-purple-800">Sent to your UPI <b>{data.balance.upi_id}</b>. You will get a notification when it is paid.</p>
              ) : (
                <p className="mt-2 text-sm text-amber-800 bg-amber-50 rounded-lg px-3 py-2">
                  Add your UPI ID in <Link to="/owner/profile" className="font-semibold underline">Profile</Link> so DineVerse can send it.
                </p>
              )}
            </div>
          </div>
        </div>
      ) : cashOwed > 0 ? (
        <div className="rounded-2xl border-2 border-orange-300 bg-orange-50 p-5">
          <div className="flex items-start gap-3">
            <span className="w-10 h-10 rounded-xl bg-orange-100 text-orange-600 flex items-center justify-center flex-shrink-0"><Send className="w-5 h-5" /></span>
            <div className="flex-1 min-w-0">
              <p className="font-bold text-orange-800 text-base">
                ₹{fmt(cashOwed)} platform fee to remit
                {platformCredit > 0 && <span className="ml-2 text-sm font-normal text-purple-600">(after ₹{fmt(platformCredit)} rewards credited)</span>}
              </p>
              <p className="text-sm text-orange-700 mt-0.5">
                App fees customers paid at your counter{data.balance?.delivery_held > 0 ? `, DineVerse riders' pay you collected on DineVerse deliveries (₹${fmt(data.balance.delivery_held)})` : ''}{data.platform_charge?.due > 0 ? ` plus your platform charge (₹${fmt(data.platform_charge.due)})` : ''}, minus DineVerse rewards credited to you.
                {owedEarlier > 0 && <> Includes ₹{fmt(owedEarlier)} from earlier months, before the current fees.</>}
              </p>
              {isSmall && (
                <p className="mt-2 text-sm font-semibold text-green-800 bg-green-50 border border-green-200 rounded-lg px-3 py-2" data-testid="small-balance">
                  Nothing to pay now. Amounts under ₹{fmt(smallBelow)} are added to your month-end settlement.
                </p>
              )}
              {isSmall && !showPay && (
                <button type="button" onClick={() => setPayAnyway(true)}
                  className="mt-2 min-h-[44px] px-3 text-sm font-semibold text-orange-700 underline">
                  Pay now anyway
                </button>
              )}
            </div>
          </div>
          {showPay && <>
          <RemitPanel
            amount={cashOwed}
            claim={data.balance?.pending_claim}
            cafeName={cafe?.name}
            details={data.remit?.details}
            onReported={load}
          />
          {data.remit?.online && (
            <button
              onClick={handlePayCommission}
              disabled={paying}
              className="mt-3 w-full min-h-[44px] py-3 rounded-xl border-2 border-orange-300 text-orange-700 font-bold text-sm transition-colors disabled:opacity-60 flex items-center justify-center gap-2"
            >
              {paying ? 'Opening Razorpay…' : <><CreditCard className="w-4 h-4 flex-shrink-0" />Or pay ₹{fmt(cashOwed)} by card / netbanking (Razorpay)</>}
            </button>
          )}
          </>}
        </div>
      ) : (
        <div className="rounded-2xl border border-green-200 bg-green-50 p-4 flex items-center gap-3">
          <span className="w-10 h-10 rounded-xl bg-green-100 text-green-600 flex items-center justify-center flex-shrink-0"><CircleCheck className="w-5 h-5" /></span>
          <div>
            <p className="font-semibold text-green-800 text-sm">All platform fees remitted</p>
            <p className="text-xs text-green-600 mt-0.5">Nothing outstanding with DineVerse. You're all clear!</p>
          </div>
        </div>
      )}

      {/* ── Tabs ── */}
      <div className="flex gap-1 bg-gray-100 p-1 rounded-xl w-fit">
        {[['overview','Overview'],['breakdown','Monthly'],['orders','Recent Orders']].map(([v, l]) => (
          <button
            key={v}
            onClick={() => setTab(v)}
            className={`px-4 py-1.5 rounded-lg text-sm font-medium transition-colors ${
              tab === v ? 'bg-white shadow text-gray-900' : 'text-gray-500 hover:text-gray-700'
            }`}
          >
            {l}
          </button>
        ))}
      </div>

      {/* ── OVERVIEW TAB ── */}
      {tab === 'overview' && (
        <div className="space-y-4">

          <div className={`grid grid-cols-1 gap-4 ${onlineReceived > 0 || onlineSettled > 0 ? 'sm:grid-cols-2' : ''}`}>

            {/* Online stream — only once customers have paid online */}
            {(onlineReceived > 0 || onlineSettled > 0) && (
            <div className="rounded-2xl border border-green-200 bg-green-50 p-5 space-y-4">
              <div className="flex items-center gap-2">
                <div className="w-9 h-9 rounded-xl bg-green-100 text-green-700 flex items-center justify-center"><Landmark className="w-5 h-5" /></div>
                <div>
                  <p className="font-bold text-green-800 text-sm">Online (Razorpay)</p>
                  <p className="text-xs text-green-600">Auto-handled at checkout</p>
                </div>
              </div>
              <div className="space-y-2">
                <div className="flex justify-between items-center">
                  <span className="text-xs text-green-700">Transferred to your bank</span>
                  <span className="font-bold text-green-800">₹{fmt(onlineReceived)}</span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-xs text-green-600 opacity-70">Platform fee (customer paid)</span>
                  <span className="text-xs text-green-600 opacity-70">₹{fmt(onlineSettled)}</span>
                </div>
              </div>
              <p className="text-xs text-green-700 bg-green-100 rounded-lg px-3 py-2">
                When a customer pays online, Razorpay splits it instantly — your share goes to your bank, DineVerse's fee goes to us. Zero effort on your part.
              </p>
            </div>
            )}

            {/* Cash/UPI/Card stream */}
            <div className="rounded-2xl border border-blue-200 bg-blue-50 p-5 space-y-4">
              <div className="flex items-center gap-2">
                <div className="w-9 h-9 rounded-xl bg-blue-100 text-blue-700 flex items-center justify-center"><Banknote className="w-5 h-5" /></div>
                <div>
                  <p className="font-bold text-blue-800 text-sm">Cash / UPI / Card</p>
                  <p className="text-xs text-blue-600">You collect, then remit</p>
                </div>
              </div>
              <div className="space-y-2">
                <div className="flex justify-between items-center">
                  <span className="text-xs text-blue-700">Collected from customers</span>
                  <span className="font-bold text-blue-800">₹{fmt(data.cash_gmv_held)}</span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-xs text-blue-700">Your earnings (food prices)</span>
                  <span className="font-bold text-blue-900">₹{fmt(cashNetYours)}</span>
                </div>
                {platformCredit > 0 && (
                  <div className="flex justify-between items-center">
                    <span className="text-xs text-purple-600 inline-flex items-center gap-1"><Zap className="w-3.5 h-3.5" />DineVerse offer credit</span>
                    <span className="text-xs text-purple-600 font-semibold">−₹{fmt(platformCredit)}</span>
                  </div>
                )}
                <div className="flex justify-between items-center border-t border-blue-200 pt-2 mt-1">
                  <span className="text-xs text-orange-600 font-semibold">Net to remit</span>
                  <span className="text-xs text-orange-600 font-semibold">₹{fmt(cashOwed)}</span>
                </div>
              </div>
              {cashOwed > 0 && showPay && data.remit?.online && (
                <button
                  onClick={handlePayCommission}
                  disabled={paying}
                  className="w-full py-2 rounded-xl bg-orange-500 hover:bg-orange-600 text-white font-semibold text-xs transition-colors disabled:opacity-60"
                >
                  {paying ? 'Opening…' : `Remit ₹${fmt(cashOwed)} now`}
                </button>
              )}
            </div>
          </div>

          {/* All-time stats */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {[
              { label: 'Your Total Revenue', value: `₹${fmt(totalNet)}`,         accent: 'text-green-700 bg-green-50 border-green-200' },
              { label: 'Total Customer Billing', value: `₹${fmt(totalGmv)}`,     accent: 'text-gray-700 bg-gray-50 border-gray-200' },
              { label: 'Platform Fees Collected', value: `₹${fmt(totalComm)}`,   accent: 'text-orange-600 bg-orange-50 border-orange-200' },
              { label: 'Paid Orders',        value: fmtInt(data.total_paid_orders), accent: 'text-blue-700 bg-blue-50 border-blue-200' },
            ].map(({ label, value, accent }) => (
              <div key={label} className={`rounded-2xl border p-4 ${accent}`}>
                <p className="text-xs font-semibold uppercase tracking-wide opacity-60 mb-1">{label}</p>
                <p className="text-xl font-black">{value}</p>
              </div>
            ))}
          </div>

          {/* How it works — owner-friendly framing */}
          <div className="rounded-2xl border border-gray-100 bg-gray-50 p-4 space-y-3">
            <p className="font-semibold text-gray-700 text-sm">How the platform fee works</p>
            <div className="space-y-2.5 text-xs text-gray-500">
              <div className="flex gap-2.5 items-start">
                <Lightbulb className="w-4 h-4 mt-px flex-shrink-0 text-amber-500" />
                <p>
                  <strong className="text-gray-700">Your prices stay exactly as you set them.</strong>{' '}
                  Dine-in has no DineVerse fee. On app takeaway/delivery the customer pays a <strong className="text-gray-700">₹{fees.takeaway_low}–{fees.takeaway_high} takeaway / ₹{fees.delivery} delivery app fee</strong> — not you.
                </p>
              </div>
              <div className="flex gap-2.5 items-start">
                <Gift className="w-4 h-4 mt-px flex-shrink-0 text-brand-500" />
                <p>
                  <strong className="text-gray-700">DineVerse offers bring you customers.</strong>{' '}
                  DineVerse rewards on a customer's bill are credited to you in full. Your own offers come off your bill as you set them.
                  {growthPct > 0
                    ? <> On those bills only, you pay a <strong className="text-gray-700">{growthPct}% growth fee</strong>. Regular orders: nothing.</>
                    : <> They cost you <strong className="text-gray-700">nothing</strong>.</>}
                </p>
              </div>
              {onlineOrders && (
              <div className="flex gap-2.5 items-start">
                <span className="mt-1 w-2.5 h-2.5 mx-[3px] rounded-full bg-green-500 flex-shrink-0" aria-hidden="true" />
                <p>
                  <strong className="text-gray-700">Online orders:</strong> Razorpay splits the payment at checkout. Your share goes to your bank; you never handle the app fee.
                </p>
              </div>
              )}
              <div className="flex gap-2.5 items-start">
                <span className="mt-1 w-2.5 h-2.5 mx-[3px] rounded-full bg-amber-400 flex-shrink-0" aria-hidden="true" />
                <p>
                  <strong className="text-gray-700">{onlineOrders ? 'Cash/UPI/Card orders:' : 'Payments:'}</strong> Customers pay at your counter. On app takeaway/delivery the bill includes the app fee; you pass it on to DineVerse once a month (small amounts wait for month end).
                </p>
              </div>
              <div className="flex gap-2.5 items-start">
                <Mail className="w-4 h-4 mt-px flex-shrink-0 text-gray-400" />
                <p>Questions? <a href="mailto:support@dine-verse.com" className="text-brand-500 underline">support@dine-verse.com</a></p>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── MONTHLY BREAKDOWN TAB ── */}
      {tab === 'breakdown' && (
        <div className="card">
          {data.monthly_breakdown?.length > 0 ? (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-gray-100">
                    {['Month','Orders','Customer Billing','Platform Fee','To Remit','Your Revenue'].map((h, i) => (
                      <th key={h} className={`py-2 pr-3 text-xs font-semibold text-gray-400 uppercase tracking-wide ${i === 0 ? 'text-left' : 'text-right'} ${i === 5 ? 'text-green-600 pr-0' : ''}`}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-50">
                  {data.monthly_breakdown.map((row) => (
                    <tr key={row.month} className="hover:bg-gray-50">
                      <td className="py-2.5 pr-3 font-medium text-gray-800">{monthLabel(row.month)}</td>
                      <td className="py-2.5 pr-3 text-right text-gray-500">{fmtInt(row.paid_orders)}</td>
                      <td className="py-2.5 pr-3 text-right text-gray-600">₹{fmtInt(row.gmv)}</td>
                      <td className="py-2.5 pr-3 text-right text-orange-600">₹{fmt(row.commission)}</td>
                      <td className="py-2.5 pr-3 text-right">
                        {Number(row.cash_commission_owed) > 0
                          ? <span className="text-orange-500 font-semibold">₹{fmt(row.cash_commission_owed)}</span>
                          : <span className="text-green-500 font-semibold text-xs inline-flex items-center gap-1"><Check className="w-3.5 h-3.5" />Done</span>}
                      </td>
                      <td className="py-2.5 text-right font-bold text-green-700">₹{fmt(row.net_revenue)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 border-gray-200 bg-gray-50">
                    <td className="py-2.5 pr-3 font-bold text-gray-800">Total</td>
                    <td className="py-2.5 pr-3 text-right font-semibold text-gray-700">{fmtInt(data.total_paid_orders)}</td>
                    <td className="py-2.5 pr-3 text-right font-semibold text-gray-700">₹{fmtInt(totalGmv)}</td>
                    <td className="py-2.5 pr-3 text-right font-semibold text-orange-600">₹{fmt(totalComm)}</td>
                    <td className="py-2.5 pr-3 text-right font-semibold text-orange-500">₹{fmt(cashOwed)}</td>
                    <td className="py-2.5 text-right font-bold text-green-700">₹{fmt(totalNet)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          ) : (
            <p className="text-center py-12 text-gray-400">No paid orders yet.</p>
          )}
        </div>
      )}

      {/* ── RECENT ORDERS TAB ── */}
      {tab === 'orders' && (
        <div className="card divide-y divide-gray-50">
          {data.recent_orders?.length > 0 ? data.recent_orders.map((o) => {
            const badge = STATUS_BADGE[o.commission_status] || STATUS_BADGE.pending;
            return (
              <div key={o.id} className="flex items-center justify-between py-3 gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <p className="font-semibold text-gray-800 text-sm">{fmtToken(o.daily_order_number, o.order_type)}</p>
                    <span className="text-xs text-gray-400 capitalize">{o.order_type?.replace('-', ' ')}</span>
                    <span className="text-xs text-gray-400">{MODE_LABEL[o.payment_mode] || o.payment_mode || ''}</span>
                  </div>
                  <p className="text-xs text-gray-400 mt-0.5">
                    {new Date(o.created_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}
                  </p>
                </div>
                <div className="text-right flex-shrink-0 space-y-1">
                  <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${badge.cls}`}>{badge.text}</span>
                  <p className="text-xs text-gray-400 mt-1">
                    Customer paid ₹{fmt(o.final_amount)} · platform fee ₹{fmt(o.commission_amount)}
                  </p>
                  <p className="font-bold text-green-700 text-sm">₹{fmt(o.net_amount)} → your bank</p>
                </div>
              </div>
            );
          }) : (
            <p className="text-center py-12 text-gray-400">No paid orders yet.</p>
          )}
        </div>
      )}

    </div>
  );
}

// How a café pays DineVerse its platform fee without Razorpay: UPI (opens the
// UPI app with the amount filled in) or bank transfer, then reports the
// reference so the DineVerse team can confirm it and mark the fees collected.
function RemitPanel({ amount, cafeName, details, claim, onReported }) {
  const [form, setForm]       = useState(null); // null = closed
  const [sending, setSending] = useState(false);
  const upi  = details?.upi_id?.trim();
  const bank = details?.account_number?.trim();
  const upiLink = upi && `upi://pay?${new URLSearchParams({
    pa: upi, pn: details.payee_name || 'DineVerse', am: Number(amount).toFixed(2), cu: 'INR',
    tn: `DineVerse platform fee - ${cafeName || ''}`.slice(0, 50),
  })}`;

  const copy = (text) => navigator.clipboard?.writeText(text)
    .then(() => toast.success('Copied'))
    .catch(() => toast.error('Could not copy'));

  const submit = async (e) => {
    e.preventDefault();
    setSending(true);
    try {
      await reportCommissionPayment({ amount: parseFloat(form.amount), reference: form.reference, method: form.method, proof_key: form.proof_key || undefined });
      toast.success('Thanks! We will confirm your payment shortly.');
      setForm(null);
      onReported?.();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Could not send — please try again');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="mt-4 space-y-3">
      {!upi && !bank && (
        <p className="text-sm text-orange-800 bg-white/70 rounded-xl px-3 py-2.5">
          DineVerse will share payment details with you. Once you have paid, tap “I've paid” below.
        </p>
      )}
      {claim && (
        <div className="rounded-xl bg-white border border-amber-300 px-3 py-2.5 text-sm text-amber-900" data-testid="claim-waiting">
          <b>Waiting for DineVerse to confirm</b> your ₹{fmt(claim.amount)} (ref {claim.reference}). Your balance clears when it is confirmed.
          {claim.proof_url && <a href={claim.proof_url} target="_blank" rel="noreferrer" className="block mt-1 text-xs font-semibold underline">View your screenshot</a>}
        </div>
      )}
      {upi && (
        <div className="hidden sm:flex justify-center rounded-xl bg-white border border-orange-200 p-3">
          <UpiQr vpa={upi} name={details.payee_name || 'DineVerse'} amount={amount} note={`DineVerse platform fee - ${cafeName || ''}`} />
        </div>
      )}
      {upi && (
        <div className="rounded-xl bg-white border border-orange-200 p-3 space-y-2 sm:hidden">
          <a href={upiLink} className="flex items-center justify-center gap-2 w-full min-h-[48px] rounded-xl bg-orange-500 hover:bg-orange-600 text-white font-bold text-sm">
            <Smartphone className="w-4 h-4 flex-shrink-0" />Pay ₹{fmt(amount)} with any UPI app
          </a>
          <div className="flex items-center justify-between gap-2 text-sm">
            <span className="text-gray-600 min-w-0 truncate">UPI ID: <strong className="text-gray-900">{upi}</strong></span>
            <button type="button" onClick={() => copy(upi)} className="min-h-[40px] px-3 rounded-lg border border-gray-200 text-xs font-semibold flex-shrink-0">Copy</button>
          </div>
        </div>
      )}
      {bank && (
        <div className="rounded-xl bg-white border border-orange-200 p-3 text-sm text-gray-700 space-y-1">
          <p className="font-semibold text-gray-900">Bank transfer</p>
          {details.account_name && <p>Name: <strong>{details.account_name}</strong></p>}
          <p className="flex items-center justify-between gap-2">
            <span className="min-w-0 truncate">A/c: <strong>{bank}</strong></span>
            <button type="button" onClick={() => copy(bank)} className="min-h-[40px] px-3 rounded-lg border border-gray-200 text-xs font-semibold flex-shrink-0">Copy</button>
          </p>
          {details.ifsc && <p>IFSC: <strong>{details.ifsc}</strong>{details.bank_name && ` · ${details.bank_name}`}</p>}
        </div>
      )}
      {details?.note && <p className="text-xs text-orange-700">{details.note}</p>}

      {!form ? (
        <button
          type="button"
          onClick={() => setForm({ amount: Number(amount).toFixed(2), reference: '', method: upi ? 'upi' : 'bank' })}
          className="w-full min-h-[44px] rounded-xl border-2 border-orange-300 bg-white text-orange-700 font-bold text-sm inline-flex items-center justify-center gap-2"
        >
          <CircleCheck className="w-4 h-4 flex-shrink-0" />I've paid — send the reference
        </button>
      ) : (
        <form onSubmit={submit} className="rounded-xl bg-white border border-orange-200 p-3 space-y-2">
          <div className="grid grid-cols-2 gap-2">
            <label className="text-xs text-gray-600">Amount paid (₹)
              <input type="number" min="1" step="0.01" required className="input mt-1 w-full"
                value={form.amount} onChange={(e) => setForm((f) => ({ ...f, amount: e.target.value }))} />
            </label>
            <label className="text-xs text-gray-600">Paid by
              <select className="input mt-1 w-full" value={form.method} onChange={(e) => setForm((f) => ({ ...f, method: e.target.value }))}>
                <option value="upi">UPI</option>
                <option value="bank">Bank transfer</option>
                <option value="cash">Cash</option>
                <option value="other">Other</option>
              </select>
            </label>
          </div>
          <label className="block text-xs text-gray-600">UPI / bank reference number (UTR)
            <input required minLength={4} maxLength={100} className="input mt-1 w-full" placeholder="e.g. 412345678901"
              value={form.reference} onChange={(e) => setForm((f) => ({ ...f, reference: e.target.value }))} />
          </label>
          <ProofUpload presign={presignCommissionProof} onChange={(k) => setForm((f) => ({ ...f, proof_key: k }))} />
          <div className="flex gap-2">
            <button type="submit" disabled={sending} className="flex-1 min-h-[44px] rounded-xl bg-orange-500 text-white font-bold text-sm disabled:opacity-60">
              {sending ? 'Sending…' : 'Send to DineVerse'}
            </button>
            <button type="button" onClick={() => setForm(null)} className="min-h-[44px] px-4 rounded-xl border border-gray-200 text-sm">Cancel</button>
          </div>
        </form>
      )}
    </div>
  );
}
