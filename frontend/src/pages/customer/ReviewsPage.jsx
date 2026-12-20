// Public reviews of a café: score, 5→1 breakdown, sort/filter, café replies.
// Only people who paid for an order there can write one, so every review is real.
import { useEffect, useState, useCallback } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { Helmet } from 'react-helmet-async';
import { ArrowLeft, MessageSquareText, ShoppingBag, Motorbike, Utensils, Store, BadgeCheck } from 'lucide-react';
import { getCafeReviews } from '../../services/api';
import RatingPill, { Stars, ratingTone } from '../../components/RatingPill';

const SORTS = [
  { key: 'recent', label: 'Newest' },
  { key: 'top',    label: 'Highest' },
  { key: 'low',    label: 'Lowest' },
];
const TYPE = {
  takeaway: { icon: ShoppingBag, label: 'Takeaway' },
  delivery: { icon: Motorbike, label: 'Delivery' },
  'dine-in': { icon: Utensils, label: 'Dine-in' },
};

function ago(ts) {
  const d = (Date.now() - new Date(ts).getTime()) / 86400000;
  if (d < 1) return 'Today';
  if (d < 2) return 'Yesterday';
  if (d < 30) return `${Math.floor(d)} days ago`;
  return new Date(ts).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

function Review({ r, cafeName }) {
  const t = TYPE[r.order_type];
  return (
    <article data-testid="review" className="py-4 border-b border-gray-100 last:border-0">
      <div className="flex items-center gap-3">
        <div className="w-9 h-9 rounded-full bg-gray-100 text-gray-700 font-semibold text-sm flex items-center justify-center flex-shrink-0">
          {r.name?.charAt(0) || 'G'}
        </div>
        <div className="flex-1 min-w-0">
          <p className="text-sm font-semibold text-gray-900 truncate">{r.name}</p>
          <p className="text-[11px] text-gray-400 flex items-center gap-1">
            <BadgeCheck className="w-3 h-3 text-emerald-600" /> Ordered here
            {t && <><span>·</span><t.icon className="w-3 h-3" />{t.label}</>}
          </p>
        </div>
      </div>
      <div className="mt-2 flex items-center gap-2">
        <span className={`text-[11px] font-bold px-1.5 py-0.5 rounded ${ratingTone(r.rating)}`}>{r.rating}★</span>
        <span className="text-xs text-gray-400">{ago(r.created_at)}</span>
      </div>
      {r.comment && <p className="mt-2 text-sm text-gray-700 leading-relaxed whitespace-pre-line">{r.comment}</p>}
      {r.reply && (
        <div data-testid="review-reply" className="mt-3 ml-3 pl-3 border-l-2 border-gray-200">
          <p className="text-xs font-semibold text-gray-800 flex items-center gap-1"><Store className="w-3.5 h-3.5" />{cafeName} replied</p>
          <p className="text-sm text-gray-600 mt-0.5 whitespace-pre-line">{r.reply}</p>
        </div>
      )}
    </article>
  );
}

export default function ReviewsPage() {
  const { slug } = useParams();
  const navigate = useNavigate();
  const [sort, setSort] = useState('recent');
  const [withText, setWithText] = useState(false);
  const [data, setData] = useState(null);
  const [reviews, setReviews] = useState([]);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  const load = useCallback(async (p) => {
    setLoading(true);
    try {
      const { data: d } = await getCafeReviews(slug, { sort, page: p, with_text: withText ? 1 : undefined });
      setData(d);
      setReviews((prev) => (p === 1 ? d.reviews : [...prev, ...d.reviews]));
      setPage(p);
      setError(false);
    } catch { setError(true); }
    finally { setLoading(false); }
  }, [slug, sort, withText]);

  useEffect(() => { load(1); }, [load]);

  const s = data?.summary;
  const max = s ? Math.max(1, ...Object.values(s.breakdown)) : 1;
  const name = data?.cafe?.name || '';

  return (
    <div className="min-h-screen bg-white">
      <Helmet><title>{name ? `${name} reviews` : 'Reviews'} | DineVerse</title></Helmet>
      <header className="sticky top-0 z-20 bg-white/95 backdrop-blur border-b border-gray-100">
        <div className="max-w-2xl mx-auto px-4 h-14 flex items-center gap-3">
          <button onClick={() => navigate(-1)} aria-label="Back" className="p-2 -ml-2 rounded-lg hover:bg-gray-100"><ArrowLeft className="w-5 h-5" /></button>
          <div className="min-w-0">
            <p className="text-sm font-bold text-gray-900 truncate">{name || 'Reviews'}</p>
            <p className="text-[11px] text-gray-400">Ratings & reviews</p>
          </div>
        </div>
      </header>

      <main className="max-w-2xl mx-auto px-4 pb-16">
        {error && !data && (
          <div className="text-center py-20">
            <p className="text-gray-700 font-semibold">Couldn't load reviews</p>
            <button onClick={() => load(1)} className="mt-3 px-4 py-2 rounded-lg bg-brand-500 text-white text-sm font-semibold">Try again</button>
          </div>
        )}

        {s && (
          <section data-testid="review-summary" className="py-5 flex gap-5 items-center border-b border-gray-100">
            <div className="text-center flex-shrink-0 w-24">
              {s.average != null ? (
                <>
                  <p className="text-4xl font-extrabold text-gray-900 leading-none">{s.average.toFixed(1)}</p>
                  <Stars value={s.average} className="w-3.5 h-3.5 mt-1.5" />
                  <p className="text-[11px] text-gray-500 mt-1">{s.total} rating{s.total === 1 ? '' : 's'}</p>
                </>
              ) : <RatingPill value={null} count={0} size="lg" />}
            </div>
            <div className="flex-1 space-y-1.5">
              {[5, 4, 3, 2, 1].map((k) => (
                <div key={k} className="flex items-center gap-2 text-xs text-gray-500">
                  <span className="w-3 text-right">{k}</span>
                  <div className="flex-1 h-1.5 rounded-full bg-gray-100 overflow-hidden">
                    <div className={`h-full rounded-full ${k >= 4 ? 'bg-emerald-500' : k === 3 ? 'bg-amber-400' : 'bg-red-400'}`}
                      style={{ width: `${(s.breakdown[k] / max) * 100}%` }} />
                  </div>
                  <span className="w-6 tabular-nums">{s.breakdown[k]}</span>
                </div>
              ))}
            </div>
          </section>
        )}

        {s && s.total > 0 && (
          <div className="flex gap-2 py-3 overflow-x-auto no-scrollbar">
            {SORTS.map((o) => (
              <button key={o.key} onClick={() => setSort(o.key)}
                className={`px-3 py-1.5 rounded-full text-xs font-semibold border whitespace-nowrap ${sort === o.key ? 'bg-gray-900 text-white border-gray-900' : 'bg-white text-gray-700 border-gray-200'}`}>
                {o.label}
              </button>
            ))}
            <button onClick={() => setWithText((v) => !v)}
              className={`px-3 py-1.5 rounded-full text-xs font-semibold border whitespace-nowrap inline-flex items-center gap-1 ${withText ? 'bg-gray-900 text-white border-gray-900' : 'bg-white text-gray-700 border-gray-200'}`}>
              <MessageSquareText className="w-3.5 h-3.5" /> With comments{s.with_text ? ` (${s.with_text})` : ''}
            </button>
          </div>
        )}

        {s && s.total === 0 && (
          <div className="text-center py-16">
            <p className="font-semibold text-gray-800">No reviews yet</p>
            <p className="text-sm text-gray-500 mt-1">Order here and be the first to rate it.</p>
            <Link to={`/cafe/${slug}`} className="inline-block mt-4 px-4 py-2 rounded-lg bg-brand-500 text-white text-sm font-semibold">See the menu</Link>
          </div>
        )}

        <div>{reviews.map((r) => <Review key={r.id} r={r} cafeName={name} />)}</div>

        {data?.has_more && (
          <button disabled={loading} onClick={() => load(page + 1)}
            className="w-full mt-2 py-2.5 rounded-xl border border-gray-200 text-sm font-semibold text-gray-700 disabled:opacity-50">
            {loading ? 'Loading…' : 'More reviews'}
          </button>
        )}
        {loading && !data && <div className="flex justify-center py-20"><div className="w-7 h-7 border-2 border-brand-500 border-t-transparent rounded-full animate-spin" /></div>}
      </main>
    </div>
  );
}
