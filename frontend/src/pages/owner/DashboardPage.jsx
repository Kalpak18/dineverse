import { useState, useEffect, useCallback, useRef } from 'react';
import { useSocketIO } from '../../hooks/useSocketIO';
import { useAuth } from '../../context/AuthContext';
import { getDashboardStats, getPublicSetting, toggleCafeOpen, submitTestimonial, getMyTestimonial } from '../../services/api';
import CafeQRCard from '../../components/CafeQRCard';
import { Link, useNavigate } from 'react-router-dom';
import { STATUS_CONFIG } from '../../constants/statusConfig';
import { fmtToken, fmtCurrency, fmtClock } from '../../utils/formatters';
import toast from 'react-hot-toast';
import { AlertTriangle, Armchair, BookOpen, Check, ChefHat, ChevronDown, ChevronRight, QrCode, ReceiptIndianRupee as Receipt, CircleCheck, ClipboardList, Hourglass, Info, MapPin, Palette, Power, Rocket, Star, Utensils, Wallet, X } from 'lucide-react';
import { appUrl } from '../../utils/appOrigins';
import { askConfirm } from '../../utils/confirm';


// Onboarding steps — shown inline on dashboard until dismissed
const ONBOARDING = [
  { id: 'menu',    icon: Utensils, label: 'Add your menu items',         route: '/owner/menu',    check: (s) => s.total_items > 0 },
  { id: 'tables',  icon: Armchair, label: 'Set up tables & QR codes',    route: '/owner/tables',  check: (s) => s.total_tables > 0 },
  { id: 'profile', icon: Palette, label: 'Upload logo & fill profile',  route: '/owner/profile', check: (_, cafe) => !!cafe?.logo_url },
  { id: 'live',    icon: Power,    label: 'Toggle café Open to go live', route: null,             check: (s) => s.cafe_is_open },
];

export default function DashboardPage() {
  const { cafe, updateCafe, role } = useAuth();
  const isOwner = role !== 'STAFF';  // managers see the dashboard but can't change café settings
  const c = (n) => fmtCurrency(n, cafe?.currency);
  const navigate  = useNavigate();

  const [stats,    setStats]    = useState(null);
  const [loading,  setLoading]  = useState(true);
  const [announcement, setAnnouncement] = useState(null);
  const [isOpen,   setIsOpen]   = useState(cafe?.is_open ?? true);
  const [togglingOpen, setTogglingOpen] = useState(false);
  const [dismissedAnnouncement, setDismissedAnnouncement] = useState(
    () => localStorage.getItem('dineverse_announcement_dismissed') || ''
  );
  const [onboardingDismissed, setOnboardingDismissed] = useState(
    () => !!localStorage.getItem(`dv_ob_done_${cafe?.id}`)
  );

  const loadDashboard = useCallback(async () => {
    try {
      const [statsRes, annRes] = await Promise.all([
        getDashboardStats(),
        getPublicSetting('announcement').catch(() => null),
      ]);

      setStats(statsRes.data);
      setIsOpen(statsRes.data?.cafe_is_open ?? true);
      // Keep the top bar / sidebar switch in step with the real state
      if (statsRes.data?.cafe_is_open != null) updateCafe({ is_open: statsRes.data.cafe_is_open });

      if (annRes?.data?.value?.active && annRes.data.value.text) {
        setAnnouncement(annRes.data.value);
      }
    } catch {
      toast.error('Failed to load dashboard');
    } finally {
      setLoading(false);
    }
  // cafe?.id ensures this re-runs if the owner switches outlet, but nothing else
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cafe?.id]);

  useEffect(() => { loadDashboard(); }, [loadDashboard]);

  // ── Live: refresh today's numbers as orders arrive / change ──
  const [updatedAt, setUpdatedAt] = useState(null);
  const refreshTimer = useRef(null);
  const refreshStats = useCallback(() => {
    clearTimeout(refreshTimer.current);
    // Batch bursts (several status changes at once) into one request
    refreshTimer.current = setTimeout(() => {
      getDashboardStats()
        .then(({ data }) => { setStats(data); setUpdatedAt(new Date()); })
        .catch(() => { /* keep the last numbers; next event retries */ });
    }, 1500);
  }, []);
  useEffect(() => () => clearTimeout(refreshTimer.current), []);
  useEffect(() => { if (stats && !updatedAt) setUpdatedAt(new Date()); }, [stats, updatedAt]);
  useSocketIO(cafe?.id, refreshStats, refreshStats, null, { onReconnect: refreshStats });
  useEffect(() => {
    const id = setInterval(() => { if (document.visibilityState === 'visible') refreshStats(); }, 60000);
    return () => clearInterval(id);
  }, [refreshStats]);

  const handleToggleOpen = async () => {
    if (isOpen && !(await askConfirm({ title: 'Close the café?', body: 'Customers will not be able to order until you open it again.', action: 'Close café' }))) return;
    setTogglingOpen(true);
    try {
      const res = await toggleCafeOpen();
      setIsOpen(res.data.is_open);
      updateCafe({ is_open: res.data.is_open });
      toast.success(res.data.is_open ? 'Café is now Open' : 'Café is now Closed');
    } catch {
      toast.error('Failed to update status');
    } finally {
      setTogglingOpen(false);
    }
  };

  if (loading) return <DashboardSkeleton />;

  const cafeUrl = appUrl('customer', `/cafe/${cafe?.slug}`);

  return (
    <>
      <div className="space-y-6 max-w-4xl">

        {/* Platform announcement */}
        {announcement && dismissedAnnouncement !== announcement.text && (
          <div className={`rounded-xl px-4 py-3 flex items-start gap-3 text-sm border ${
            announcement.type === 'warning' ? 'bg-amber-50 border-amber-200 text-amber-800' :
            announcement.type === 'success' ? 'bg-green-50 border-green-200 text-green-800' :
                                              'bg-blue-50 border-blue-200 text-blue-800'
          }`}>
            <span className="flex-shrink-0 mt-0.5">
              {announcement.type === 'warning' ? <AlertTriangle className="w-4 h-4" /> : announcement.type === 'success' ? <CircleCheck className="w-4 h-4" /> : <Info className="w-4 h-4" />}
            </span>
            <span className="flex-1">{announcement.text}</span>
            <button
              onClick={() => {
                localStorage.setItem('dineverse_announcement_dismissed', announcement.text);
                setDismissedAnnouncement(announcement.text);
              }}
              className="flex-shrink-0 opacity-60 hover:opacity-100 font-bold text-lg leading-none"
            >×</button>
          </div>
        )}


        {/* One setup checklist: first steps plus bill details (GSTIN, UPI) */}
        {isOwner && stats && <SetupChecklist cafe={cafe} stats={stats} onboardingDismissed={onboardingDismissed}
          onDismissOnboarding={() => { localStorage.setItem(`dv_ob_done_${cafe?.id}`, '1'); setOnboardingDismissed(true); }}
          onOpenNow={handleToggleOpen} togglingOpen={togglingOpen} navigate={navigate} />}

        {/* Profile header card */}
        <div className="card flex items-center gap-4">
          {cafe?.logo_url ? (
            <img
              src={cafe.logo_url}
              alt={cafe.name}
              className="w-16 h-16 rounded-xl object-cover border border-gray-200 flex-shrink-0"
            />
          ) : (
            <div className="w-16 h-16 rounded-xl bg-brand-500 flex items-center justify-center text-white text-2xl font-bold flex-shrink-0">
              {cafe?.name?.charAt(0) || 'C'}
            </div>
          )}
          <div className="flex-1 min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0">
              <h1 className="text-xl font-bold text-gray-900 break-words min-w-0">{cafe?.name}</h1>
              {updatedAt && (
                <span className="flex-shrink-0 inline-flex items-center gap-1 text-[11px] font-semibold text-green-700" aria-live="polite"
                  title="Numbers update automatically as orders come in">
                  <span className="w-2 h-2 rounded-full bg-green-500 animate-pulse" aria-hidden="true" />
                  Live · {fmtClock(updatedAt)}
                </span>
              )}
            </div>
            <p className="text-xs text-gray-400 mt-0.5 truncate">/{cafe?.slug}</p>
            <div className="flex items-center gap-2 mt-1.5 flex-wrap">
              <span className="inline-flex items-center gap-1 text-xs font-semibold px-2 py-0.5 rounded-full bg-green-100 text-green-700">
                <CircleCheck className="w-3.5 h-3.5" /> All Features Included
              </span>
              {cafe?.city && (
                <span className="text-xs text-gray-500 inline-flex items-center gap-1"><MapPin className="w-3.5 h-3.5 flex-shrink-0" />{cafe.city}{cafe.state ? `, ${cafe.state}` : ''}</span>
              )}
            </div>
          </div>
          <div className="flex flex-col items-end gap-2 flex-shrink-0">
            {isOwner && (
              <Link
                to="/owner/profile"
                className="whitespace-nowrap text-xs font-medium text-brand-600 hover:text-brand-700 bg-brand-50 hover:bg-brand-100 border border-brand-200 px-3 py-1.5 rounded-lg transition-colors"
              >
                Edit Profile
              </Link>
            )}
          </div>
        </div>

        {/* Welcome */}
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-xl font-bold text-gray-900">Today's Overview</h2>
            <p className="text-gray-500 text-sm mt-0.5">Live stats for {new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'short' })}.</p>
          </div>
          <button
            onClick={() => { localStorage.removeItem(`dv_ob_done_${cafe?.id}`); setOnboardingDismissed(false); }}
            className="hidden sm:flex items-center gap-1.5 text-xs text-gray-500 hover:text-brand-600 border border-gray-200 hover:border-brand-300 px-3 py-1.5 rounded-lg transition-colors"
          >
            <BookOpen className="w-3.5 h-3.5" /> Setup Guide
          </button>
        </div>

        {/* Today stats */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <StatCard label="Today's Orders" value={stats?.today?.total_orders || 0} icon={ClipboardList} color="blue" sub="placed today" />
          <StatCard label="Collected Revenue" value={c(stats?.today?.total_revenue || 0)} icon={Wallet} color="green" sub="from paid orders" />
          <StatCard
            label="Pending"
            value={stats?.statusBreakdown?.find((s) => s.status === 'pending')?.count || 0}
            icon={Hourglass}
            color={(stats?.statusBreakdown?.find((s) => s.status === 'pending')?.count || 0) > 0 ? 'red' : 'yellow'}
            href="/owner/orders"
            pulse={(stats?.statusBreakdown?.find((s) => s.status === 'pending')?.count || 0) > 0}
          />
          <StatCard
            label="Preparing"
            value={stats?.statusBreakdown?.find((s) => s.status === 'preparing')?.count || 0}
            icon={ChefHat}
            color="orange"
          />
        </div>

        {/* QR / Link share — below today's numbers, which are what a manager checks */}
        <CafeQRCard url={cafeUrl} cafeName={cafe?.name} />

        <div className="grid md:grid-cols-2 gap-6">
          {/* Recent orders */}
          <div className="card">
            <div className="flex items-center justify-between mb-4">
              <h2 className="font-semibold text-gray-900">Recent Orders</h2>
              <Link to="/owner/orders" className="text-xs text-brand-600 hover:underline">View all</Link>
            </div>
            {stats?.recentOrders?.length === 0 ? (
              <div className="text-center py-6">
                <div className="w-10 h-10 mx-auto mb-2 rounded-xl bg-brand-50 text-brand-600 flex items-center justify-center"><ClipboardList className="w-5 h-5" /></div>
                <p className="text-gray-400 text-sm">No orders yet today</p>
                <p className="text-xs text-gray-400 mt-1">Share your café QR code or link to start receiving orders.</p>
              </div>
            ) : (
              <div className="space-y-2">
                {stats?.recentOrders?.map((order) => (
                  <div key={order.id} className="flex items-center justify-between text-sm py-2 border-b border-gray-50 last:border-0">
                    <div>
                      <span className="font-medium text-gray-800">{fmtToken(order.daily_order_number || order.order_number, order.order_type)}</span>
                      <span className="text-gray-400 ml-2">{order.customer_name} · {order.table_number}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="font-medium">{c(order.final_amount || order.total_amount)}</span>
                      <span className={`badge ${STATUS_CONFIG[order.status]?.color}`}>{STATUS_CONFIG[order.status]?.label || order.status}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Top items */}
          <div className="card">
            <h2 className="font-semibold text-gray-900 mb-4">Top Items (This Week)</h2>
            {stats?.topItems?.length === 0 ? (
              <div className="text-center py-6">
                <div className="w-10 h-10 mx-auto mb-2 rounded-xl bg-brand-50 text-brand-600 flex items-center justify-center"><Utensils className="w-5 h-5" /></div>
                <p className="text-gray-400 text-sm">No sales data yet.</p>
                <Link to="/owner/menu" className="text-xs text-brand-600 hover:underline mt-1 block">Add menu items <ChevronRight className="inline-block w-4 h-4 align-[-3px]" aria-hidden="true" /></Link>
              </div>
            ) : (
              <div className="space-y-2">
                {stats?.topItems?.map((item, i) => (
                  <div key={item.item_name} className="flex items-center gap-3 text-sm">
                    <span className="w-5 h-5 rounded-full bg-brand-100 text-brand-700 flex items-center justify-center text-xs font-bold flex-shrink-0">
                      {i + 1}
                    </span>
                    <span className="flex-1 font-medium text-gray-800 truncate">{item.item_name}</span>
                    <span className="text-gray-400">{item.total_qty} sold</span>
                    <span className="font-medium text-gray-900">{c(item.total_revenue)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Testimonial widget */}
        <TestimonialWidget />

      </div>
    </>
  );
}

// ── Leave a review for DineVerse ─────────────────────────────────
function TestimonialWidget() {
  const { cafe } = useAuth();
  const [existing, setExisting]   = useState(undefined); // undefined = loading
  const [rating, setRating]       = useState(0);
  const [hovered, setHovered]     = useState(0);
  const [ownerName, setOwnerName] = useState('');
  const [title, setTitle]         = useState('');
  const [text, setText]           = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  useEffect(() => {
    getMyTestimonial()
      .then((r) => {
        const rev = r.data.review;
        setExisting(rev);
        if (rev) {
          setRating(rev.rating);
          setOwnerName(rev.owner_name || '');
          setTitle(rev.title || '');
          setText(rev.review_text || '');
        }
      })
      .catch(() => setExisting(null));
  }, []);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!rating) { toast.error('Please select a star rating'); return; }
    if (text.trim().length < 10) { toast.error('Please write at least 10 characters'); return; }
    setSubmitting(true);
    try {
      const res = await submitTestimonial({ rating, owner_name: ownerName.trim() || undefined, title: title.trim(), review_text: text.trim() });
      setExisting(res.data.review);
      setSubmitted(true);
      toast.success('Thank you! Your review is now on our homepage.');
    } catch {
      toast.error('Failed to save review — please try again');
    } finally {
      setSubmitting(false);
    }
  };

  // Still loading
  if (existing === undefined) return null;

  return (
    <div className="card border border-brand-100 bg-gradient-to-br from-brand-50 to-orange-50">
      <div className="flex items-start justify-between gap-3 mb-4">
        <div>
          <h2 className="font-semibold text-gray-900 text-sm">How's DineVerse working for you?</h2>
          <p className="text-xs text-gray-500 mt-0.5">
            {existing
              ? 'Your review is live on our homepage — edit it anytime.'
              : 'Your experience helps other restaurant owners discover us.'}
          </p>
        </div>
        <div className="w-10 h-10 rounded-xl bg-amber-50 text-amber-500 flex items-center justify-center flex-shrink-0"><Star className="w-5 h-5" fill="currentColor" /></div>
      </div>

      {submitted && (
        <div className="bg-green-50 border border-green-200 rounded-xl px-4 py-3 text-sm text-green-800 font-medium mb-4 flex items-center gap-2">
          <Check className="w-4 h-4 flex-shrink-0" /> Review saved and published on the DineVerse homepage!
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-3">
        {/* Star rating */}
        <div className="flex items-center gap-1">
          {[1, 2, 3, 4, 5].map((s) => (
            <button
              key={s}
              type="button"
              onMouseEnter={() => setHovered(s)}
              onMouseLeave={() => setHovered(0)}
              onClick={() => setRating(s)}
              className="text-2xl leading-none transition-transform hover:scale-110"
            >
              <Star className={`w-7 h-7 ${(hovered || rating) >= s ? 'text-amber-400' : 'text-gray-200'}`} fill="currentColor" />
            </button>
          ))}
          {(hovered || rating) > 0 && (
            <span className="text-xs text-gray-500 ml-1">
              {['', 'Poor', 'Fair', 'Good', 'Great', 'Excellent!'][(hovered || rating)]}
            </span>
          )}
        </div>

        <input
          className="input text-sm"
          placeholder={`Your name (default: ${cafe?.name || 'your café name'})`}
          value={ownerName}
          onChange={(e) => setOwnerName(e.target.value)}
          maxLength={60}
        />

        <input
          className="input text-sm"
          placeholder="Short headline (optional) — e.g. 'Saved us an hour every night'"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          maxLength={100}
        />

        <textarea
          className="input resize-none text-sm"
          rows={3}
          placeholder="Tell other owners what you love about DineVerse — or what we can improve…"
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={600}
          required
        />

        <div className="flex items-center justify-between">
          <span className="text-xs text-gray-400">{text.length}/600</span>
          <button
            type="submit"
            disabled={submitting || !rating || text.trim().length < 10}
            className="btn-primary text-sm px-5 py-2 disabled:opacity-50"
          >
            {submitting ? 'Saving…' : existing ? 'Update Review' : 'Publish Review'}
          </button>
        </div>
      </form>
    </div>
  );
}

function StatCard({ label, value, icon: Icon, color, href, pulse, sub }) {
  const colors = {
    blue:   'bg-blue-50 text-blue-600',
    green:  'bg-green-50 text-green-600',
    yellow: 'bg-yellow-50 text-yellow-600',
    orange: 'bg-orange-50 text-orange-600',
    red:    'bg-red-50 text-red-600',
  };
  const inner = (
    <>
      <div className={`w-10 h-10 rounded-lg ${colors[color] || colors.blue} flex items-center justify-center mb-3 relative`}>
        {Icon && <Icon className="w-5 h-5" />}
        {pulse && <span className="absolute -top-1 -right-1 w-3 h-3 bg-red-500 rounded-full animate-ping" />}
      </div>
      <p className={`text-2xl font-bold ${color === 'red' ? 'text-red-600' : 'text-gray-900'}`}>{value}</p>
      <p className="text-xs text-gray-500 mt-0.5">{label}</p>
      {sub && <p className="text-[10px] text-gray-400 mt-0.5">{sub}</p>}
      {href && pulse && <p className="text-xs text-red-500 font-medium mt-1">Needs action <ChevronRight className="inline-block w-4 h-4 align-[-3px]" aria-hidden="true" /></p>}
    </>
  );
  if (href) return <Link to={href} className="card hover:shadow-md transition-shadow">{inner}</Link>;
  return <div className="card">{inner}</div>;
}

function Shimmer({ className = '' }) {
  return <div className={`animate-pulse bg-gray-200 rounded-lg ${className}`} />;
}

function DashboardSkeleton() {
  return (
    <div className="space-y-6 max-w-4xl">
      {/* Profile card */}
      <div className="card flex items-center gap-4">
        <Shimmer className="w-16 h-16 rounded-xl flex-shrink-0" />
        <div className="flex-1 space-y-2">
          <Shimmer className="h-5 w-40" />
          <Shimmer className="h-3 w-24" />
          <Shimmer className="h-5 w-20 rounded-full" />
        </div>
        <div className="flex flex-col items-end gap-2">
          <Shimmer className="h-7 w-24 rounded-lg" />
          <Shimmer className="h-7 w-20 rounded-lg" />
        </div>
      </div>

      {/* "Good day!" heading */}
      <div className="flex items-center justify-between">
        <div className="space-y-1.5">
          <Shimmer className="h-6 w-32" />
          <Shimmer className="h-4 w-48" />
        </div>
        <Shimmer className="hidden sm:block h-8 w-28 rounded-lg" />
      </div>

      {/* Stat cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="card space-y-3">
            <Shimmer className="w-10 h-10 rounded-lg" />
            <Shimmer className="h-7 w-12" />
            <Shimmer className="h-3 w-24" />
          </div>
        ))}
      </div>

      {/* QR card placeholder */}
      <Shimmer className="h-24 rounded-2xl" />

      {/* Two-col grid */}
      <div className="grid md:grid-cols-2 gap-6">
        {[0, 1].map((i) => (
          <div key={i} className="card space-y-3">
            <Shimmer className="h-5 w-32" />
            {[0, 1, 2].map((j) => (
              <div key={j} className="flex items-center justify-between py-1.5 border-b border-gray-50 last:border-0">
                <Shimmer className="h-4 w-40" />
                <Shimmer className="h-4 w-16" />
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

// The café's setup checklist. First steps (menu, tables, logo, open) can be
// dismissed; the bill details stay until filled: GSTIN (else bills show 0%
// GST; a café that isn't GST-registered can say so) and UPI ID (else
// customers can't scan to pay). Folds to one line; the choice is remembered.
function SetupChecklist({ cafe, stats, onboardingDismissed, onDismissOnboarding, onOpenNow, togglingOpen, navigate }) {
  const gstKey = `dv_no_gst_${cafe?.id}`;
  const foldKey = `dv_setup_folded_${cafe?.id}`;
  const [noGst, setNoGst] = useState(() => { try { return localStorage.getItem(gstKey) === '1'; } catch { return false; } });
  const [folded, setFolded] = useState(() => { try { return localStorage.getItem(foldKey) === '1'; } catch { return false; } });
  if (!cafe) return null;

  const first = onboardingDismissed ? [] : ONBOARDING.map((st) => ({ ...st, done: st.check(stats, cafe) }));
  if (first.length && first.every((st) => st.done)) {
    try { localStorage.setItem(`dv_ob_done_${cafe.id}`, '1'); } catch { /* private mode */ }
  }
  const steps = first.every((st) => st.done) ? [] : first;
  const gaps = [];
  if (!cafe.gst_number && !noGst) gaps.push({ id: 'gst', icon: Receipt, label: 'Add your GSTIN, or your bills show no GST', route: '/owner/profile', action: 'Add GSTIN' });
  if (!cafe.upi_id) gaps.push({ id: 'upi', icon: QrCode, label: 'Add your UPI ID so customers can scan to pay', route: '/owner/profile', action: 'Add UPI ID' });
  if (!steps.length && !gaps.length) return null;

  const total = steps.length + gaps.length;
  const doneCount = steps.filter((st) => st.done).length;
  const toggleFold = () => {
    const v = !folded;
    setFolded(v);
    try { localStorage.setItem(foldKey, v ? '1' : '0'); } catch { /* private mode */ }
  };

  return (
    <div className="bg-brand-50 border border-brand-200 rounded-2xl overflow-hidden" data-testid="setup-gaps">
      <div className="px-4 sm:px-5 py-3 flex items-center gap-3">
        <div className="w-8 h-8 rounded-xl bg-brand-500 flex items-center justify-center text-white flex-shrink-0"><Rocket className="w-4 h-4" /></div>
        <button type="button" onClick={toggleFold} aria-expanded={!folded} className="flex-1 min-w-0 text-left min-h-[40px]">
          <p className="font-semibold text-gray-900 text-sm">Finish your café setup</p>
          <p className="text-xs text-gray-500">{doneCount} of {total} done</p>
        </button>
        <button type="button" onClick={toggleFold} aria-label={folded ? 'Show setup steps' : 'Hide setup steps'}
          className="w-9 h-9 rounded-lg flex items-center justify-center text-gray-500 hover:bg-brand-100 flex-shrink-0">
          <ChevronDown className={`w-4 h-4 transition-transform ${folded ? '' : 'rotate-180'}`} />
        </button>
      </div>
      <div className="h-1 bg-brand-100">
        <div className="h-1 bg-brand-500 transition-all" style={{ width: `${(doneCount / total) * 100}%` }} />
      </div>
      {!folded && (
        <div className="divide-y divide-brand-100">
          {steps.map((step) => (
            <div key={step.id} className={`flex items-center gap-3 px-4 sm:px-5 py-2.5 min-h-[48px] ${step.done ? 'opacity-40' : ''}`}>
              <div className={`w-5 h-5 rounded-full border-2 flex items-center justify-center flex-shrink-0 ${step.done ? 'bg-brand-500 border-brand-500' : 'border-gray-300 bg-white'}`}>
                {step.done && <Check className="w-3 h-3 text-white" strokeWidth={3} />}
              </div>
              <span className="text-sm flex-1 text-gray-700 flex items-center gap-2"><step.icon className="w-4 h-4 text-brand-500 flex-shrink-0" />{step.label}</span>
              {!step.done && (
                step.route
                  ? <button onClick={() => navigate(step.route)} className="text-xs font-semibold text-brand-600 hover:underline flex-shrink-0 inline-flex items-center gap-0.5 min-h-[36px]">Go<ChevronRight className="w-3.5 h-3.5" /></button>
                  : <button onClick={onOpenNow} disabled={togglingOpen} className="text-xs font-semibold text-green-700 hover:underline flex-shrink-0 inline-flex items-center gap-0.5 min-h-[36px]">{togglingOpen ? 'Opening…' : 'Open now'}<ChevronRight className="w-3.5 h-3.5" /></button>
              )}
            </div>
          ))}
          {gaps.map((g) => (
            <div key={g.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 sm:px-5 py-2.5 min-h-[48px]">
              <div className="w-5 h-5 rounded-full border-2 border-gray-300 bg-white flex-shrink-0" />
              <span className="text-sm flex-1 min-w-[10rem] text-gray-700 flex items-center gap-2"><g.icon className="w-4 h-4 text-brand-500 flex-shrink-0" />{g.label}</span>
              <span className="flex items-center gap-3 flex-shrink-0">
                {g.id === 'gst' && (
                  <button type="button" className="text-xs text-gray-500 underline min-h-[36px]"
                    onClick={() => { try { localStorage.setItem(gstKey, '1'); } catch { /* private mode */ } setNoGst(true); }}>
                    Not registered
                  </button>
                )}
                <Link to={g.route} className="text-xs font-semibold text-brand-600 hover:underline inline-flex items-center gap-0.5 min-h-[36px]">{g.action}<ChevronRight className="w-3.5 h-3.5" /></Link>
              </span>
            </div>
          ))}
          {steps.length > 0 && (
            <div className="px-4 sm:px-5 py-2 text-right">
              <button type="button" onClick={onDismissOnboarding} className="text-xs text-gray-500 hover:text-gray-700 underline min-h-[32px]">I'll do the first steps later</button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
