import { useState, useEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import { AlertTriangle, ChevronDown, FileSpreadsheet, FileCode2, Info } from 'lucide-react';
import { getGstReport, exportGstCsv, exportTallyXml } from '../../services/api';
import { getApiError } from '../../utils/apiError';
import { fmtCurrency } from '../../utils/formatters';
import { useAuth } from '../../context/AuthContext';

// India dates, as the server uses
const ymd = (d) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
function periodRange(key) {
  const today = ymd(new Date());
  const [y, m] = today.split('-').map(Number);
  const first = (yy, mm) => `${yy}-${String(mm).padStart(2, '0')}-01`;
  const last = (yy, mm) => ymd(new Date(Date.UTC(yy, mm, 0, 12)));
  if (key === 'last') {
    const [py, pm] = m === 1 ? [y - 1, 12] : [y, m - 1];
    return { from: first(py, pm), to: last(py, pm) };
  }
  if (key === 'quarter') {
    // Indian quarters: Apr–Jun, Jul–Sep, Oct–Dec, Jan–Mar
    const qStart = [1, 4, 7, 10].filter((s) => s <= m).pop();
    return { from: first(y, qStart), to: today };
  }
  return { from: first(y, m), to: today };
}

const PERIODS = [
  { key: 'this', label: 'This month' },
  { key: 'last', label: 'Last month' },
  { key: 'quarter', label: 'This quarter' },
  { key: 'custom', label: 'Custom' },
];

const LEDGER_FIELDS = [
  ['sales', 'Sales'], ['cgst', 'CGST output'], ['sgst', 'SGST output'],
  ['cash', 'Cash'], ['upi', 'UPI'], ['card', 'Card'], ['online', 'Online payments'],
  ['delivery', 'Delivery charges'], ['tip', 'Tips'], ['app_fee', 'DineVerse fee'], ['round', 'Round off'],
];
const LEDGER_DEFAULTS = {
  sales: 'Sales - Restaurant', cgst: 'Output CGST', sgst: 'Output SGST', cash: 'Cash', upi: 'UPI Collections',
  card: 'Card Collections', online: 'Online Payments', delivery: 'Delivery Charges', tip: 'Staff Tips Payable',
  app_fee: 'DineVerse Fee Payable', round: 'Round Off',
};
const MODE_LABEL = { cash: 'Cash', upi: 'UPI', card: 'Card', online: 'Online', other: 'Other' };

function save(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
// Errors on blob requests arrive as a Blob — read the message out of it
async function blobError(err) {
  const data = err?.response?.data;
  if (data instanceof Blob) {
    try { return JSON.parse(await data.text()).message || 'Download failed'; } catch { return 'Download failed'; }
  }
  return getApiError(err);
}

function Section({ title, sub, children }) {
  return (
    <section className="bg-white rounded-2xl border border-gray-100 shadow-sm">
      <div className="px-4 pt-4 pb-2">
        <h2 className="font-semibold text-gray-900">{title}</h2>
        {sub && <p className="text-xs text-gray-500 mt-0.5">{sub}</p>}
      </div>
      <div className="px-4 pb-4">{children}</div>
    </section>
  );
}

function Table({ head, rows, foot, label }) {
  return (
    <div className="overflow-x-auto -mx-4 px-4">
      <table className="w-full text-sm" aria-label={label}>
        <thead>
          <tr className="text-left text-xs text-gray-500 border-b">
            {head.map((h, i) => <th key={h} className={`py-2 pr-3 font-medium whitespace-nowrap ${i ? 'text-right' : ''}`}>{h}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, ri) => (
            <tr key={ri} className="border-b border-gray-50">
              {r.map((c, i) => <td key={i} className={`py-2 pr-3 whitespace-nowrap ${i ? 'text-right tabular-nums' : ''}`}>{c}</td>)}
            </tr>
          ))}
        </tbody>
        {foot && (
          <tfoot>
            <tr className="font-semibold">
              {foot.map((c, i) => <td key={i} className={`py-2 pr-3 whitespace-nowrap ${i ? 'text-right tabular-nums' : ''}`}>{c}</td>)}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}

export default function GstReportPage() {
  const { cafe } = useAuth();
  const c = (n) => fmtCurrency(n, cafe?.currency || 'INR');
  const [period, setPeriod] = useState('this');
  const [range, setRange] = useState(() => periodRange('this'));
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const settingsKey = `dv_tally_${cafe?.id}`;
  const [tally, setTally] = useState(() => {
    try { return { company: '', create: false, ledgers: { ...LEDGER_DEFAULTS }, ...JSON.parse(localStorage.getItem(settingsKey) || '{}') }; }
    catch { return { company: '', create: false, ledgers: { ...LEDGER_DEFAULTS } }; }
  });
  const [showLedgers, setShowLedgers] = useState(false);
  const [showDays, setShowDays] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const { data } = await getGstReport(range);
      setReport(data.report);
    } catch (err) { setError(getApiError(err)); setReport(null); }
    finally { setLoading(false); }
  }, [range]);
  useEffect(() => { load(); }, [load]);

  const pick = (key) => {
    setPeriod(key);
    if (key !== 'custom') setRange(periodRange(key));
  };
  const setTallyField = (patch) => setTally((t) => {
    const next = { ...t, ...patch };
    localStorage.setItem(settingsKey, JSON.stringify(next));
    return next;
  });

  const downloadCsv = async () => {
    setBusy('csv');
    try {
      const res = await exportGstCsv(range);
      save(new Blob([res.data], { type: 'text/csv' }), `gst-invoices-${range.from}-to-${range.to}.csv`);
    } catch (err) { toast.error(await blobError(err)); }
    finally { setBusy(''); }
  };
  const downloadTally = async () => {
    setBusy('tally');
    try {
      const res = await exportTallyXml({ ...range, company: tally.company, ledgers: tally.ledgers, create_ledgers: tally.create });
      save(new Blob([res.data], { type: 'application/xml' }), `tally-sales-${range.from}-to-${range.to}.xml`);
      toast.success('Tally file ready. In Tally: Import > Transactions, pick this file.');
    } catch (err) { toast.error(await blobError(err)); }
    finally { setBusy(''); }
  };

  const r = report;
  const t = r?.totals;
  const otherTotal = r ? r.other_collections.app_fee + r.other_collections.delivery + r.other_collections.tip : 0;

  return (
    <div className="max-w-4xl mx-auto space-y-4 pb-10">
      <div>
        <h1 className="text-xl font-bold text-gray-900">GST & Tally</h1>
        <p className="text-sm text-gray-500">Your paid bills, laid out for GST returns. Download for your CA or import into Tally.</p>
      </div>

      {/* Period */}
      <div className="flex flex-wrap gap-2" role="group" aria-label="Period">
        {PERIODS.map((p) => (
          <button key={p.key} type="button" onClick={() => pick(p.key)} aria-pressed={period === p.key}
            className={`px-3 py-2 rounded-full text-sm font-medium border ${period === p.key ? 'bg-brand-600 text-white border-brand-600' : 'bg-white text-gray-700 border-gray-200'}`}>
            {p.label}
          </button>
        ))}
      </div>
      {period === 'custom' && (
        <div className="flex flex-wrap gap-3 items-end">
          <label className="text-sm text-gray-600">From
            <input type="date" className="input block mt-1" value={range.from} max={range.to}
              onChange={(e) => e.target.value && setRange((x) => ({ ...x, from: e.target.value }))} />
          </label>
          <label className="text-sm text-gray-600">To
            <input type="date" className="input block mt-1" value={range.to} min={range.from}
              onChange={(e) => e.target.value && setRange((x) => ({ ...x, to: e.target.value }))} />
          </label>
        </div>
      )}
      <p className="text-xs text-gray-500">{range.from} to {range.to} (both days included)</p>

      {r && !r.cafe.gstin && (
        <div className="flex gap-2 items-start p-3 rounded-xl bg-amber-50 border border-amber-200 text-sm text-amber-900">
          <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
          <span>Your GSTIN is not set. <Link to="/owner/profile" className="underline font-medium">Add it in Profile</Link> so bills and returns carry it.</span>
        </div>
      )}

      {loading && <div className="h-40 rounded-2xl bg-gray-100 animate-pulse" />}
      {error && !loading && (
        <div className="p-4 rounded-xl bg-red-50 text-red-700 text-sm">
          {error} <button type="button" className="underline ml-2" onClick={load}>Try again</button>
        </div>
      )}

      {r && !loading && (
        <>
          {/* Headline numbers */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3" aria-label="GST totals">
            {[
              ['Bills', t.invoices, false],
              ['Taxable value', t.taxable, true],
              ['CGST', t.cgst, true],
              ['SGST', t.sgst, true],
            ].map(([label, v, money]) => (
              <div key={label} className="bg-white rounded-2xl border border-gray-100 shadow-sm p-4">
                <p className="text-xs text-gray-500">{label}</p>
                <p className="text-lg font-bold text-gray-900 tabular-nums" aria-label={label}>{money ? c(v) : v}</p>
              </div>
            ))}
          </div>

          {/* Downloads */}
          <Section title="Download" sub="Invoice list for your CA, or a file Tally can import (one sales entry per day).">
            <div className="grid sm:grid-cols-2 gap-3">
              <button type="button" onClick={downloadCsv} disabled={!!busy || !t.invoices}
                className="btn-secondary flex items-center justify-center gap-2 py-3">
                <FileSpreadsheet className="w-4 h-4" aria-hidden="true" />
                {busy === 'csv' ? 'Preparing…' : 'Invoice list (Excel / CSV)'}
              </button>
              <button type="button" onClick={downloadTally} disabled={!!busy || !t.invoices}
                className="btn-primary flex items-center justify-center gap-2 py-3">
                <FileCode2 className="w-4 h-4" aria-hidden="true" />
                {busy === 'tally' ? 'Preparing…' : 'Tally file (XML)'}
              </button>
            </div>
            <button type="button" onClick={() => setShowLedgers((s) => !s)} aria-expanded={showLedgers}
              className="mt-3 text-sm text-brand-700 font-medium flex items-center gap-1">
              Tally settings <ChevronDown className={`w-4 h-4 transition ${showLedgers ? 'rotate-180' : ''}`} aria-hidden="true" />
            </button>
            {showLedgers && (
              <div className="mt-3 space-y-3">
                <label className="block text-sm text-gray-700">Company name in Tally (exactly as in Tally; leave empty to use the open company)
                  <input className="input mt-1 w-full" value={tally.company} maxLength={100}
                    onChange={(e) => setTallyField({ company: e.target.value })} />
                </label>
                <p className="text-xs text-gray-500">Ledger names must match your Tally ledgers. Change any that differ.</p>
                <div className="grid sm:grid-cols-2 gap-3">
                  {LEDGER_FIELDS.map(([k, label]) => (
                    <label key={k} className="block text-sm text-gray-700">{label}
                      <input className="input mt-1 w-full" value={tally.ledgers[k] ?? ''} maxLength={100}
                        placeholder={LEDGER_DEFAULTS[k]}
                        onChange={(e) => setTallyField({ ledgers: { ...tally.ledgers, [k]: e.target.value } })} />
                    </label>
                  ))}
                </div>
                <label className="flex items-start gap-2 text-sm text-gray-700">
                  <input type="checkbox" className="mt-1" checked={tally.create} onChange={(e) => setTallyField({ create: e.target.checked })} />
                  <span>Also create these ledgers in Tally (tick only for the first import)</span>
                </label>
                <button type="button" className="text-xs text-gray-500 underline"
                  onClick={() => setTallyField({ ledgers: { ...LEDGER_DEFAULTS } })}>Reset ledger names</button>
              </div>
            )}
          </Section>

          <Section title="GSTR-3B · 3.1(a)" sub="Outward taxable supplies (restaurant service, intra-state)">
            <Table label="GSTR-3B" head={['', 'Amount']} rows={[
              ['Taxable value', c(r.gstr3b.taxable)],
              ['Integrated tax (IGST)', c(r.gstr3b.igst)],
              ['Central tax (CGST)', c(r.gstr3b.cgst)],
              ['State/UT tax (SGST)', c(r.gstr3b.sgst)],
              ['Cess', c(r.gstr3b.cess)],
              ...(r.gstr3b.nil_exempt ? [['3.1(c) Nil rated / exempt', c(r.gstr3b.nil_exempt)]] : []),
            ]} />
          </Section>

          <Section title="GSTR-1 · B2C (small)" sub={`Place of supply ${r.cafe.state_code || 'not set'}${r.cafe.state ? ` (${r.cafe.state})` : ''}`}>
            <Table label="GSTR-1 B2C" head={['Rate', 'Taxable value', 'CGST', 'SGST']}
              rows={r.b2cs.map((x) => [`${x.rate}%`, c(x.taxable), c(x.cgst), c(x.sgst)])}
              foot={r.b2cs.length > 1 ? ['Total', c(r.gstr3b.taxable), c(r.gstr3b.cgst), c(r.gstr3b.sgst)] : null} />
            {!r.b2cs.length && <p className="text-sm text-gray-500">No taxed bills in this period.</p>}
          </Section>

          <Section title="HSN / SAC summary" sub="SAC 996331 — restaurant and café service">
            <Table label="HSN summary" head={['Rate', 'Bills', 'Taxable value', 'Total tax', 'Total value']}
              rows={r.hsn.map((h) => [`${h.rate}%`, h.quantity, c(h.taxable), c(h.cgst + h.sgst), c(h.value)])} />
          </Section>

          <Section title="Documents issued" sub="Bill numbers in this period">
            <Table label="Documents issued" head={['From', 'To', 'Total', 'Cancelled', 'Net issued']}
              rows={[[r.documents.from || '—', r.documents.to || '—', r.documents.total, r.documents.cancelled, r.documents.total - r.documents.cancelled]]} />
          </Section>

          <Section title="Collected on bills, not your sales" sub="Kept out of the taxable value above">
            <Table label="Other collections" head={['', 'Amount']} rows={[
              ['DineVerse fee (passed on)', c(r.other_collections.app_fee)],
              ['Delivery charges', c(r.other_collections.delivery)],
              ['Tips', c(r.other_collections.tip)],
            ]} foot={['Total', c(otherTotal)]} />
          </Section>

          <Section title="Money received" sub={`Total of bills: ${c(t.value)}`}>
            <Table label="Money received" head={['Paid by', 'Amount']}
              rows={Object.entries(r.payments).map(([k, v]) => [MODE_LABEL[k] || k, c(v)])} />
          </Section>

          <Section title="Day by day">
            <button type="button" onClick={() => setShowDays((s) => !s)} aria-expanded={showDays}
              className="text-sm text-brand-700 font-medium flex items-center gap-1">
              {showDays ? 'Hide' : `Show ${r.days.length} day${r.days.length === 1 ? '' : 's'}`}
              <ChevronDown className={`w-4 h-4 transition ${showDays ? 'rotate-180' : ''}`} aria-hidden="true" />
            </button>
            {showDays && (
              <div className="mt-2">
                <Table label="Day by day" head={['Date', 'Bills', 'Taxable', 'GST', 'Bill total']}
                  rows={r.days.map((d) => [d.date, d.invoices, c(d.taxable), c(d.tax), c(d.value)])} />
              </div>
            )}
          </Section>

          <p className="text-xs text-gray-500 flex gap-1.5 items-start">
            <Info className="w-3.5 h-3.5 mt-0.5 shrink-0" aria-hidden="true" />
            Figures are taken from your paid bills as printed. Please have your CA check them before filing.
          </p>
        </>
      )}
    </div>
  );
}
