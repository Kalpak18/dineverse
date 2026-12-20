import { useCallback, useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import { getStockReport } from '../../services/api';
import { getApiError } from '../../utils/apiError';
import { fmtQty } from '../../utils/stockUnits';
import { periodRange } from '../../utils/periods';

// ₹1,240 for whole rupees, ₹12.35 otherwise (same rule as the rest of the app)
const money = (n) => {
  const v = Math.round((Number(n) || 0) * 100) / 100;
  return `₹${v.toLocaleString('en-IN', Number.isInteger(v) ? { maximumFractionDigits: 0 } : { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};
const PERIODS = [['week', 'Last 7 days'], ['this', 'This month'], ['last', 'Last month']];

function downloadCsv(report) {
  const head = ['Material', 'Unit', 'Opening', 'Bought', 'Spent (Rs)', 'Used in sales', 'Cancelled after cooking', 'Wasted',
    'Count difference', 'Closing', 'Cost of food used (Rs)', 'Cost of waste (Rs)'];
  const cell = (v) => { const t = String(v ?? ''); return /[",\n]/.test(t) || /^[=+\-@]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
  const rows = report.items.map((i) => [i.name, i.unit, i.opening, i.bought, i.spent, i.used, i.cancelled_cooked, i.wasted,
    i.count_diff, i.closing, i.used_cost, i.waste_cost]);
  const text = '\uFEFF' + [head, ...rows].map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `stock-${report.from}-to-${report.to}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function StockReport() {
  const [period, setPeriod] = useState('week');
  const [report, setReport] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try { const { data } = await getStockReport(periodRange(period)); setReport(data.report); }
    catch (err) { setError(getApiError(err)); }
    finally { setLoading(false); }
  }, [period]);
  useEffect(() => { load(); }, [load]);

  const t = report?.totals;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2 items-center justify-between">
        <div className="flex flex-wrap gap-2" role="group" aria-label="Period">
          {PERIODS.map(([k, label]) => (
            <button key={k} type="button" aria-pressed={period === k} onClick={() => setPeriod(k)}
              className={`px-3 py-1.5 rounded-full text-sm font-medium border ${period === k ? 'bg-gray-900 text-white border-gray-900' : 'bg-white text-gray-700 border-gray-200'}`}>{label}</button>
          ))}
        </div>
        {report?.items.length > 0 && (
          <button type="button" onClick={() => downloadCsv(report)} className="btn-secondary px-3 py-2 text-sm flex items-center gap-1.5">
            <Download className="w-4 h-4" aria-hidden="true" /> Download CSV
          </button>
        )}
      </div>

      {loading && <div className="h-40 rounded-2xl bg-gray-100 animate-pulse" />}
      {error && !loading && <div className="p-4 rounded-xl bg-red-50 text-red-700 text-sm">{error} <button type="button" className="underline ml-2" onClick={load}>Try again</button></div>}

      {report && !loading && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {[
              ['Spent on stock', money(t.spent)],
              ['Food used in sales', money(t.used_cost)],
              ['Wasted', money(t.waste_cost)],
              ['Food cost', t.food_cost_pct == null ? '—' : `${t.food_cost_pct}% of sales`],
            ].map(([label, v]) => (
              <div key={label} className="bg-white rounded-2xl border border-gray-100 shadow-sm p-4">
                <p className="text-xs text-gray-500">{label}</p>
                <p className="text-lg font-bold text-gray-900 tabular-nums" aria-label={label}>{v}</p>
              </div>
            ))}
          </div>
          {t.dishes > 0 && (
            <p className="text-sm text-gray-600" data-testid="recipe-coverage">
              {t.dishes_with_recipe} of {t.dishes} dishes have a recipe.
              {t.dishes_with_recipe < t.dishes
                ? ' Food cost is worked out only on those dishes. Add recipes to the rest for a full picture.'
                : ' Food cost covers your whole menu.'}
            </p>
          )}
          {t.count_cost !== 0 && (
            <p className="text-sm text-gray-600">
              Stock counts found {t.count_cost < 0 ? 'less' : 'more'} than expected: {money(Math.abs(t.count_cost))}.
              {t.count_cost < 0 ? ' Check for unrecorded waste, portions bigger than the recipe, or missing stock.' : ''}
            </p>
          )}
          {!report.items.length ? (
            <p className="text-sm text-gray-500">No raw materials yet.</p>
          ) : (
            <div className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-x-auto">
              <table className="w-full text-sm" aria-label="Stock movement">
                <thead>
                  <tr className="text-left text-xs text-gray-500 border-b">
                    {['Material', 'Opening', 'Bought', 'Used', 'Wasted', 'Count diff', 'Closing'].map((h, i) => (
                      <th key={h} className={`py-2.5 px-3 font-medium whitespace-nowrap ${i ? 'text-right' : ''}`}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {report.items.map((i) => {
                    const waste = i.wasted + i.cancelled_cooked;
                    return (
                      <tr key={i.id} className="border-b border-gray-50">
                        <td className="py-2 px-3 font-medium text-gray-900 whitespace-nowrap">{i.name}{!i.active && <span className="text-xs text-gray-400"> (removed)</span>}</td>
                        <td className="py-2 px-3 text-right tabular-nums whitespace-nowrap">{fmtQty(i.opening, i.unit)}</td>
                        <td className="py-2 px-3 text-right tabular-nums whitespace-nowrap">{i.bought ? fmtQty(i.bought, i.unit) : '—'}</td>
                        <td className="py-2 px-3 text-right tabular-nums whitespace-nowrap">{i.used ? fmtQty(i.used, i.unit) : '—'}</td>
                        <td className="py-2 px-3 text-right tabular-nums whitespace-nowrap" title={i.cancelled_cooked ? `${fmtQty(i.cancelled_cooked, i.unit)} from orders cancelled after cooking` : undefined}>
                          {waste ? fmtQty(waste, i.unit) : '—'}
                        </td>
                        <td className={`py-2 px-3 text-right tabular-nums whitespace-nowrap ${i.count_diff < 0 ? 'text-red-600' : ''}`}>
                          {i.count_diff ? `${i.count_diff > 0 ? '+' : '−'}${fmtQty(Math.abs(i.count_diff), i.unit)}` : '—'}
                        </td>
                        <td className={`py-2 px-3 text-right tabular-nums whitespace-nowrap font-semibold ${i.closing <= 0 ? 'text-red-600' : ''}`}>{fmtQty(i.closing, i.unit)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <p className="text-xs text-gray-500">Wasted includes food cancelled after the kitchen started it. Food cost compares the recipe cost of what was sold with your sales before tax.</p>
        </>
      )}
    </div>
  );
}
