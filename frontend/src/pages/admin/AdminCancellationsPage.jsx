import { useState, useEffect } from 'react';
import { adminGetCancellations } from '../../services/api';
import LoadingSpinner from '../../components/LoadingSpinner';
import { fmtCurrency } from '../../utils/formatters';
import { TriangleExclamationPoint, ChevronDown } from 'lucide-react';

const PERIODS = [7, 30, 90];

// Cancellations per café: a café hiding sales would show many cancels, or
// cancels after the food was served (those keep DineVerse's fee owed)
export default function AdminCancellationsPage() {
  const [days, setDays] = useState(30);
  const [data, setData] = useState(null);
  const [error, setError] = useState(false);
  const [onlyFlagged, setOnlyFlagged] = useState(false);

  useEffect(() => {
    setData(null); setError(false);
    adminGetCancellations({ days }).then(({ data: d }) => setData(d)).catch(() => setError(true));
  }, [days]);

  const cafes = (data?.cafes || []).filter((c) => !onlyFlagged || c.flag);
  const flagged = (data?.cafes || []).filter((c) => c.flag).length;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-white">Cancellations</h1>
        <p className="text-gray-400 text-sm mt-1">
          Orders and dishes each café cancelled, and who did it. Flagged: any cancel after the food was served, or 10% or more of orders cancelled.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-xl bg-gray-800 p-1" role="group" aria-label="Period">
          {PERIODS.map((d) => (
            <button key={d} onClick={() => setDays(d)} aria-pressed={days === d}
              className={`px-3 py-1.5 rounded-lg text-sm font-medium ${days === d ? 'bg-brand-500 text-white' : 'text-gray-300 hover:text-white'}`}>
              {d} days
            </button>
          ))}
        </div>
        <label className="inline-flex items-center gap-2 text-sm text-gray-300 ml-auto">
          <input type="checkbox" checked={onlyFlagged} onChange={(e) => setOnlyFlagged(e.target.checked)} className="accent-brand-500" />
          Only flagged ({flagged})
        </label>
      </div>

      {error ? <p className="text-red-400 text-sm">Could not load the report.</p>
        : !data ? <LoadingSpinner />
        : cafes.length === 0 ? <p className="text-gray-400 text-sm">No cancellations in this period.</p>
        : (
          <div className="space-y-3" data-testid="cancellations">
            {cafes.map((c) => (
              <details key={c.id} data-cafe={c.slug} className={`rounded-2xl border ${c.flag ? 'border-amber-500/60 bg-amber-500/5' : 'border-gray-800 bg-gray-900'}`}>
                <summary className="list-none cursor-pointer p-4">
                  <div className="flex items-start gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="font-semibold text-white flex items-center gap-1.5">
                        {c.flag && <TriangleExclamationPoint className="w-4 h-4 text-amber-400 flex-shrink-0" aria-label="Flagged" />}
                        <span className="truncate">{c.name}</span>
                      </p>
                      <p className="text-xs text-gray-400 mt-0.5">
                        {c.cancelled} of {c.orders} orders cancelled ({c.rate}%)
                        {c.items_cancelled > 0 && ` · ${c.items_cancelled} dish${c.items_cancelled === 1 ? '' : 'es'} taken off bills`}
                      </p>
                    </div>
                    <div className="text-right flex-shrink-0">
                      <p className="text-white font-semibold">{fmtCurrency(c.cancelled_value + c.items_cancelled_value)}</p>
                      <p className="text-[11px] text-gray-500">voided</p>
                    </div>
                    <ChevronDown className="w-4 h-4 text-gray-500 mt-1 flex-shrink-0" aria-hidden="true" />
                  </div>
                  {c.cancelled_after_served > 0 && (
                    <p className="mt-2 text-xs text-amber-300">
                      {c.cancelled_after_served} cancelled after the food was served · fee kept {fmtCurrency(c.fee_kept)}
                    </p>
                  )}
                </summary>
                <div className="px-4 pb-4 grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
                  <Stat label="Paid sales" value={fmtCurrency(c.paid_value)} />
                  <Stat label="Cancelled orders" value={fmtCurrency(c.cancelled_value)} />
                  <Stat label="Dishes taken off" value={fmtCurrency(c.items_cancelled_value)} />
                  <Stat label="Fee kept" value={fmtCurrency(c.fee_kept)} />
                  <div className="col-span-2 sm:col-span-4">
                    <p className="text-xs text-gray-400 mb-1">Cancelled by</p>
                    <div className="flex flex-wrap gap-1.5">
                      {(c.by_person || []).length === 0 ? <span className="text-xs text-gray-500">No order cancels</span>
                        : c.by_person.map((p) => (
                          <span key={p.name} className="text-xs bg-gray-800 text-gray-200 rounded-full px-2.5 py-1">{p.name} · {p.count}</span>
                        ))}
                    </div>
                  </div>
                </div>
              </details>
            ))}
          </div>
        )}
    </div>
  );
}

function Stat({ label, value }) {
  return (
    <div className="bg-gray-800/60 rounded-xl px-3 py-2">
      <p className="text-[11px] text-gray-400">{label}</p>
      <p className="text-white font-semibold">{value}</p>
    </div>
  );
}
