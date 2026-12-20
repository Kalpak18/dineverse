import { useState, useEffect } from 'react';
import { getRatings, replyToReview } from '../../services/api';
import { fmtToken, fmtTime } from '../../utils/formatters';
import toast from 'react-hot-toast';
import { ShoppingBag, Star, Motorbike, Utensils, Reply, Store } from 'lucide-react';

function Stars({ value, size = 'sm' }) {
  const sizes = { sm: 'w-3.5 h-3.5', lg: 'w-6 h-6' };
  return (
    <span className="inline-flex items-center gap-0.5" title={`${Math.round(value)} / 5`}>
      {[1, 2, 3, 4, 5].map((s) => (
        <Star key={s} className={`${sizes[size]} ${s <= Math.round(value) ? 'text-yellow-400' : 'text-gray-200'}`} fill="currentColor" />
      ))}
    </span>
  );
}

// Public reply under a review (shown on the café's reviews page)
function ReplyBox({ r, onSaved }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(r.reply || '');
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    try {
      const { data } = await replyToReview(r.id, text.trim());
      onSaved(data.rating);
      setOpen(false);
      toast.success(text.trim() ? 'Reply posted' : 'Reply removed');
    } catch (e) { toast.error(e.response?.data?.message || 'Could not save reply'); }
    finally { setSaving(false); }
  };
  if (!open) {
    return r.reply ? (
      <div className="mt-3 pl-3 border-l-2 border-gray-200">
        <p className="text-xs font-semibold text-gray-700 flex items-center gap-1"><Store className="w-3.5 h-3.5" />Your reply</p>
        <p className="text-sm text-gray-600 whitespace-pre-line">{r.reply}</p>
        <button onClick={() => setOpen(true)} className="text-xs font-semibold text-brand-600 mt-1">Edit reply</button>
      </div>
    ) : (
      <button onClick={() => setOpen(true)} data-testid="reply-btn" className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-brand-600">
        <Reply className="w-3.5 h-3.5" />Reply publicly
      </button>
    );
  }
  return (
    <div className="mt-3 space-y-2">
      <textarea value={text} onChange={(e) => setText(e.target.value)} maxLength={500} rows={3} autoFocus
        data-testid="reply-text" className="input w-full text-sm" placeholder="Thank the guest or answer their point. Everyone can see this." />
      <div className="flex gap-2 justify-end">
        <button onClick={() => { setOpen(false); setText(r.reply || ''); }} className="btn-secondary text-xs px-3 py-1.5">Cancel</button>
        <button onClick={save} disabled={saving || (!text.trim() && !r.reply)} data-testid="reply-save" className="btn-primary text-xs px-3 py-1.5">
          {saving ? 'Saving…' : 'Post reply'}
        </button>
      </div>
    </div>
  );
}

export default function RatingsPage() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    getRatings()
      .then(({ data }) => setData(data))
      .catch(() => toast.error('Failed to load ratings'))
      .finally(() => setLoading(false));
  }, []);

  if (loading) return <div className="card text-center py-16 text-gray-400">Loading ratings...</div>;

  const { ratings = [], summary = {} } = data || {};
  const avg = parseFloat(summary.average || 0);
  const total = parseInt(summary.total || 0);

  const barMax = Math.max(
    parseInt(summary.five_star || 0), parseInt(summary.four_star || 0),
    parseInt(summary.three_star || 0), parseInt(summary.two_star || 0),
    parseInt(summary.one_star || 0), 1
  );

  return (
    <div className="max-w-3xl space-y-5">
      <h1 className="text-2xl font-bold text-gray-900">Customer Ratings</h1>

      {/* Summary card */}
      {total > 0 ? (
        <div className="card flex flex-col sm:flex-row gap-6 items-center">
          <div className="text-center flex-shrink-0">
            <p className="text-6xl font-extrabold text-gray-900">{avg.toFixed(1)}</p>
            <Stars value={avg} size="lg" />
            <p className="text-sm text-gray-500 mt-1">{total} review{total !== 1 ? 's' : ''}</p>
          </div>
          <div className="flex-1 w-full space-y-2">
            {[5, 4, 3, 2, 1].map((star) => {
              const count = parseInt(summary[`${['', 'one', 'two', 'three', 'four', 'five'][star]}_star`] || 0);
              const pct = Math.round((count / barMax) * 100);
              return (
                <div key={star} className="flex items-center gap-2">
                  <span className="text-xs w-5 text-right text-gray-500">{star}</span>
                  <Star className="w-3 h-3 text-yellow-400 flex-shrink-0" fill="currentColor" />
                  <div className="flex-1 bg-gray-100 rounded-full h-2 overflow-hidden">
                    <div className="bg-yellow-400 h-2 rounded-full transition-all" style={{ width: `${pct}%` }} />
                  </div>
                  <span className="text-xs text-gray-500 w-6">{count}</span>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="card text-center py-16 text-gray-400">
          <div className="w-12 h-12 mx-auto mb-3 rounded-xl bg-amber-50 text-amber-500 flex items-center justify-center"><Star className="w-6 h-6" fill="currentColor" /></div>
          <p className="font-medium text-gray-700">No ratings yet</p>
          <p className="text-sm mt-1">Ratings appear here after customers mark their orders as received and rate their experience</p>
        </div>
      )}

      {/* Individual reviews */}
      {ratings.length > 0 && (
        <div className="space-y-3">
          <h2 className="font-semibold text-gray-700 text-sm uppercase tracking-wide">All Reviews</h2>
          {ratings.map((r) => (
            <div key={r.id} className="card p-4 flex gap-3">
              <div className="w-10 h-10 rounded-full bg-brand-100 flex items-center justify-center text-brand-700 font-bold text-sm flex-shrink-0">
                {r.customer_name?.charAt(0).toUpperCase()}
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2">
                    <p className="font-semibold text-gray-900 text-sm">{r.customer_name}</p>
                    <Stars value={r.rating} />
                  </div>
                  <p className="text-xs text-gray-400">{fmtTime(r.created_at)}</p>
                </div>
                <p className="text-xs text-gray-400 mt-0.5 flex items-center gap-1 flex-wrap">
                  Token {fmtToken(r.daily_order_number, r.order_type)} ·{' '}
                  <span className="inline-flex items-center gap-1">{r.order_type === 'takeaway' ? <><ShoppingBag className="w-3.5 h-3.5" />Takeaway</> : r.order_type === 'delivery' ? <><Motorbike className="w-3.5 h-3.5" />Delivery</> : <><Utensils className="w-3.5 h-3.5" />{r.table_number}</>}</span>
                </p>
                {r.comment && (
                  <p className="text-sm text-gray-700 mt-2 leading-relaxed">"{r.comment}"</p>
                )}
                <ReplyBox r={r} onSaved={(u) => setData((d) => ({ ...d, ratings: d.ratings.map((x) => (x.id === u.id ? { ...x, reply: u.reply, replied_at: u.replied_at } : x)) }))} />
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
