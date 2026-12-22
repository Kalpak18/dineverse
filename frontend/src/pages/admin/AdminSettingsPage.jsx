import { useState, useEffect } from 'react';
import { adminGetSettings, adminUpdateSetting, adminBroadcast, adminGrowthStats } from '../../services/api';
import toast from 'react-hot-toast';
import LoadingSpinner from '../../components/LoadingSpinner';
import { X, Info, AlertTriangle, CheckCircle2, Users, CreditCard, Clock, Send, Gift, UtensilsCrossed, Megaphone, Mail } from 'lucide-react';
import { askConfirm } from '../../utils/confirm';

// ─── Emoji Map Editor ─────────────────────────────────────────
function EmojiMapEditor({ initial, onSave, saving }) {
  const [pairs, setPairs] = useState(
    Object.entries(initial || {}).map(([keyword, emoji]) => ({ keyword, emoji, id: Math.random() }))
  );
  const [newKeyword, setNewKeyword] = useState('');
  const [newEmoji, setNewEmoji]     = useState('');

  const update = (id, field, val) =>
    setPairs((prev) => prev.map((p) => p.id === id ? { ...p, [field]: val } : p));

  const remove = (id) => setPairs((prev) => prev.filter((p) => p.id !== id));

  const add = () => {
    if (!newKeyword.trim() || !newEmoji.trim()) return;
    setPairs((prev) => [...prev, { keyword: newKeyword.trim().toLowerCase(), emoji: newEmoji.trim(), id: Math.random() }]);
    setNewKeyword(''); setNewEmoji('');
  };

  const handleSave = () => {
    const map = {};
    for (const { keyword, emoji } of pairs) {
      if (keyword.trim() && emoji.trim()) map[keyword.trim().toLowerCase()] = emoji.trim();
    }
    onSave(map);
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-white font-semibold">Category Emoji Map</h3>
          <p className="text-gray-400 text-xs mt-0.5">
            When a category name contains a keyword, this emoji shows as its icon on the customer menu.
          </p>
        </div>
        <button
          onClick={handleSave}
          disabled={saving}
          className="px-4 py-2 bg-brand-600 hover:bg-brand-500 text-white text-sm font-medium rounded-lg disabled:opacity-50"
        >
          {saving ? 'Saving…' : 'Save Changes'}
        </button>
      </div>

      {/* Existing pairs */}
      <div className="bg-gray-900 rounded-xl border border-gray-800 overflow-hidden">
        <div className="grid grid-cols-[1fr_80px_40px] gap-0 text-xs font-semibold text-gray-500 uppercase tracking-wide px-4 py-2 border-b border-gray-800">
          <span>Keyword</span><span className="text-center">Emoji</span><span />
        </div>
        <div className="max-h-80 overflow-y-auto divide-y divide-gray-800">
          {pairs.map((p) => (
            <div key={p.id} className="grid grid-cols-[1fr_80px_40px] items-center gap-2 px-4 py-2">
              <input
                value={p.keyword}
                onChange={(e) => update(p.id, 'keyword', e.target.value)}
                className="bg-gray-800 border border-gray-700 rounded-lg px-2 py-1 text-sm text-white w-full focus:outline-none focus:border-brand-500"
                placeholder="keyword"
              />
              <input
                value={p.emoji}
                onChange={(e) => update(p.id, 'emoji', e.target.value)}
                className="bg-gray-800 border border-gray-700 rounded-lg px-2 py-1 text-sm text-white text-center w-full focus:outline-none focus:border-brand-500"
                placeholder="Emoji"
              />
              <button
                onClick={() => remove(p.id)}
                aria-label="Remove"
                className="w-8 h-8 flex items-center justify-center text-gray-500 hover:text-red-400 hover:bg-red-400/10 rounded-lg transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          ))}
        </div>
      </div>

      {/* Add new pair */}
      <div className="flex gap-2">
        <input
          value={newKeyword}
          onChange={(e) => setNewKeyword(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && add()}
          placeholder="New keyword (e.g. sushi)"
          className="flex-1 bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-brand-500"
        />
        <input
          value={newEmoji}
          onChange={(e) => setNewEmoji(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && add()}
          placeholder="Emoji"
          className="w-20 bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-sm text-white text-center focus:outline-none focus:border-brand-500"
        />
        <button
          onClick={add}
          className="px-4 py-2 bg-gray-700 hover:bg-gray-600 text-white text-sm rounded-lg"
        >
          + Add
        </button>
      </div>

      <p className="text-xs text-gray-500">
        {pairs.length} keyword{pairs.length !== 1 ? 's' : ''} configured · Changes are live immediately after saving
      </p>
    </div>
  );
}

// ─── Announcement Editor ──────────────────────────────────────
function AnnouncementEditor({ initial, onSave, saving }) {
  const [text, setText]     = useState(initial?.text || '');
  const [active, setActive] = useState(initial?.active || false);
  const [type, setType]     = useState(initial?.type || 'info');

  const handleSave = () => onSave({ text: text.trim(), active, type });

  const typeOptions = [
    { value: 'info',    label: 'Info (blue)',       icon: Info,    bg: 'bg-blue-900/30 border-blue-700' },
    { value: 'warning', label: 'Warning (amber)', icon: AlertTriangle, bg: 'bg-amber-900/30 border-amber-700' },
    { value: 'success', label: 'Success (green)', icon: CheckCircle2, bg: 'bg-green-900/30 border-green-700' },
  ];

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-white font-semibold">Platform Announcement</h3>
          <p className="text-gray-400 text-xs mt-0.5">
            Shows a banner on the owner dashboard for all cafés when active.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-2 cursor-pointer">
            <div
              onClick={() => setActive((v) => !v)}
              className={`w-10 h-6 rounded-full transition-colors relative ${active ? 'bg-brand-600' : 'bg-gray-700'}`}
            >
              <span className={`absolute top-1 w-4 h-4 bg-white rounded-full shadow transition-transform ${active ? 'translate-x-5' : 'translate-x-1'}`} />
            </div>
            <span className="text-sm text-gray-300">{active ? 'Active' : 'Inactive'}</span>
          </label>
          <button
            onClick={handleSave}
            disabled={saving}
            className="px-4 py-2 bg-brand-600 hover:bg-brand-500 text-white text-sm font-medium rounded-lg disabled:opacity-50"
          >
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>

      <div className="flex gap-2">
        {typeOptions.map((t) => (
          <button
            key={t.value}
            onClick={() => setType(t.value)}
            className={`flex-1 px-3 py-2 text-xs rounded-lg border transition-colors inline-flex items-center justify-center gap-1.5 ${
              type === t.value ? t.bg + ' text-white' : 'border-gray-700 text-gray-400 hover:border-gray-500'
            }`}
          >
            <t.icon className="w-3.5 h-3.5 flex-shrink-0" />{t.label}
          </button>
        ))}
      </div>

      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={3}
        placeholder="e.g. We will be doing maintenance on Sunday 2AM–4AM IST. Expect brief downtime."
        className="w-full bg-gray-800 border border-gray-700 rounded-xl px-4 py-3 text-sm text-white placeholder-gray-500 focus:outline-none focus:border-brand-500 resize-none"
      />

      {text && (
        <div className={`rounded-xl px-4 py-3 text-sm border ${
          type === 'warning' ? 'bg-amber-900/30 border-amber-700 text-amber-200' :
          type === 'success' ? 'bg-green-900/30 border-green-700 text-green-200' :
                               'bg-blue-900/30 border-blue-700 text-blue-200'
        }`}>
          <strong>Preview:</strong> {text}
        </div>
      )}
    </div>
  );
}

// ─── Broadcast Email ──────────────────────────────────────────
function BroadcastPanel() {
  const [subject, setSubject]       = useState('');
  const [message, setMessage]       = useState('');
  const [planFilter, setPlanFilter] = useState('all');
  const [sending, setSending]       = useState(false);

  const handleSend = async () => {
    if (!subject.trim() || !message.trim()) { toast.error('Subject and message are required'); return; }
    if (!(await askConfirm({ title: `Email all ${planFilter === 'all' ? '' : planFilter + ' '}cafés?`, body: 'A sent email cannot be taken back.', action: 'Send' }))) return;
    setSending(true);
    try {
      const { data } = await adminBroadcast({ subject, message, plan_filter: planFilter });
      toast.success(`Sent to ${data.sent} cafés${data.failed > 0 ? `, ${data.failed} failed` : ''}`);
      setSubject(''); setMessage('');
    } catch {
      toast.error('Broadcast failed — check SMTP config');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-white font-semibold">Broadcast Email</h3>
        <p className="text-gray-400 text-xs mt-0.5">Send an email to all café owners on the platform.</p>
      </div>

      <div className="flex gap-2">
        {[
          { value: 'all',   label: 'All Cafés',  icon: Users },
          { value: 'paid',  label: 'Paid Only',  icon: CreditCard },
          { value: 'trial', label: 'Trial Only', icon: Clock },
        ].map((f) => (
          <button
            key={f.value}
            onClick={() => setPlanFilter(f.value)}
            className={`flex-1 px-3 py-2 text-xs rounded-lg border transition-colors inline-flex items-center justify-center gap-1.5 ${
              planFilter === f.value
                ? 'bg-brand-600 border-brand-500 text-white'
                : 'border-gray-700 text-gray-400 hover:border-gray-500'
            }`}
          >
            <f.icon className="w-3.5 h-3.5 flex-shrink-0" />{f.label}
          </button>
        ))}
      </div>

      <input
        value={subject}
        onChange={(e) => setSubject(e.target.value)}
        placeholder="Email subject"
        className="w-full bg-gray-800 border border-gray-700 rounded-xl px-4 py-3 text-sm text-white placeholder-gray-500 focus:outline-none focus:border-brand-500"
      />
      <textarea
        value={message}
        onChange={(e) => setMessage(e.target.value)}
        rows={5}
        placeholder="Email message body..."
        className="w-full bg-gray-800 border border-gray-700 rounded-xl px-4 py-3 text-sm text-white placeholder-gray-500 focus:outline-none focus:border-brand-500 resize-none"
      />
      <button
        onClick={handleSend}
        disabled={sending || !subject || !message}
        className="w-full py-3 bg-brand-600 hover:bg-brand-500 text-white font-semibold rounded-xl disabled:opacity-50 transition-colors inline-flex items-center justify-center gap-2"
      >
        {sending ? 'Sending…' : <><Send className="w-4 h-4" />Send Broadcast</>}
      </button>
    </div>
  );
}

// ─── Payments: online switch + where cafés remit the platform fee ─────
const REMIT_FIELDS = [
  ['upi_id',         'DineVerse UPI ID',      'e.g. dineverse@okaxis'],
  ['payee_name',     'Payee name (UPI)',      'DineVerse'],
  ['account_name',   'Bank account name',     ''],
  ['account_number', 'Bank account number',   ''],
  ['ifsc',           'IFSC',                  ''],
  ['bank_name',      'Bank name',             ''],
  ['note',           'Note shown to cafés',   'e.g. Please remit by the 5th of every month'],
];

function PaymentsSettings({ online, remittance, onSave, saving }) {
  const [enabled, setEnabled] = useState(online?.enabled === true);
  const [remit, setRemit]     = useState(() => Object.fromEntries(REMIT_FIELDS.map(([k]) => [k, remittance?.[k] || ''])));

  const toggle = async () => {
    const next = !enabled;
    if (!(await askConfirm(next
      ? { title: 'Turn on online payments?', body: 'Only cafés with an active Razorpay payout account will show "Pay via UPI". Razorpay live keys and the webhook must be set up first.', action: 'Turn on', danger: false }
      : { title: 'Turn off online payments?', body: 'Customers will only be able to pay at the counter.', action: 'Turn off' }))) return;
    setEnabled(next);
    onSave('online_order_payments', { enabled: next });
  };

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h3 className="text-white font-semibold">Online payments for customers</h3>
          <p className="text-gray-400 text-xs mt-0.5 max-w-md">
            Off: customers pay at the counter, and every café remits DineVerse's platform fee using the details below.
            On: cafés with a Razorpay payout account also let customers pay online, and the fee is deducted automatically.
          </p>
        </div>
        <button
          type="button" role="switch" aria-checked={enabled} aria-label="Online payments for customers"
          onClick={toggle} disabled={saving === 'online_order_payments'}
          className={`w-12 h-7 rounded-full relative flex-shrink-0 transition-colors ${enabled ? 'bg-brand-600' : 'bg-gray-700'}`}
        >
          <span className={`absolute top-1 w-5 h-5 bg-white rounded-full shadow transition-transform ${enabled ? 'translate-x-6' : 'translate-x-1'}`} />
        </button>
      </div>
      <p className={`text-sm font-semibold ${enabled ? 'text-green-400' : 'text-amber-400'}`}>
        {enabled ? '● Online payments are ON' : '● Counter payments only'}
      </p>

      <div className="border-t border-gray-800 pt-5 space-y-3">
        <div>
          <h3 className="text-white font-semibold">Platform fee remittance</h3>
          <p className="text-gray-400 text-xs mt-0.5">Shown on every owner's Billing page with a one-tap UPI payment link.</p>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {REMIT_FIELDS.map(([key, label, placeholder]) => (
            <label key={key} className={`text-xs text-gray-400 ${key === 'note' ? 'sm:col-span-2' : ''}`}>
              {label}
              <input
                className="mt-1 w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-sm text-white"
                placeholder={placeholder} value={remit[key]}
                onChange={(e) => setRemit((r) => ({ ...r, [key]: e.target.value }))}
              />
            </label>
          ))}
        </div>
        <button
          onClick={() => onSave('remittance', Object.fromEntries(Object.entries(remit).map(([k, v]) => [k, v.trim()])))}
          disabled={saving === 'remittance'}
          className="px-4 py-2 bg-brand-600 hover:bg-brand-500 text-white text-sm font-medium rounded-lg disabled:opacity-50"
        >
          {saving === 'remittance' ? 'Saving…' : 'Save remittance details'}
        </button>
      </div>
    </div>
  );
}

// ─── Growth offers: app fee, savings off the bill, budget from profit ────
const GROWTH_FIELDS = [
  // [path, label, hint, suffix]
  ['fees.takeaway_low',         'Takeaway fee (small bill)',  'App takeaway under the cut-off', '₹'],
  ['fees.takeaway_high',        'Takeaway fee (big bill)',    'App takeaway from the cut-off', '₹'],
  ['fees.takeaway_cutoff',      'Takeaway cut-off',           'Food total where the bigger fee starts', '₹'],
  ['fees.delivery',             'Delivery fee',               'Per app delivery order', '₹'],
  ['fees.dine_in',              'Dine-in fee',                'QR dine-in (keep 0 — nobody charges for ordering at the table)', '₹'],
  ['keep_per_fee',              'Kept per fee',               'DineVerse keeps this from each fee; the rest fills the reward pool', '₹'],
  ['ladder.first_amount',       'Visit 1 reward',             'Off the first DineVerse order', '₹'],
  ['ladder.first_min',          'Visit 1 minimum bill',       '', '₹'],
  ['ladder.unlock_amount',      'Visit 3 voucher',            'Unlocked on visit 2, used on visit 3', '₹'],
  ['ladder.unlock_min',         'Visit 3 minimum bill',       '', '₹'],
  ['ladder.unlock_days',        'Voucher valid for',          'Days after visit 2', 'days'],
  ['ladder.stamp_every',        'Stamp card size',            'From visit 4: every Nth visit gets the stamp reward', 'visits'],
  ['ladder.stamp_amount',       'Stamp reward',               '', '₹'],
  ['ladder.stamp_min',          'Stamp reward minimum bill',  '', '₹'],
  ['ladder.visit_min',          'Smallest bill that counts',  'A visit = a paid order of at least this, one per café per day', '₹'],
  ['reserve',                   'Pool safety floor',          'Rewards pause while less than this would be left', '₹'],
  ['monthly_costs',             'Monthly running costs',      'Server and other fixed costs, taken out before profit', '₹'],
  ['profit_share_pct',          'Share of profit for rewards','Added to the pool each month', '%'],
];
const getPath = (o, p) => p.split('.').reduce((a, k) => (a == null ? a : a[k]), o);
function setPath(o, p, v) {
  const keys = p.split('.'); const out = { ...o }; let cur = out;
  keys.slice(0, -1).forEach((k) => { cur[k] = { ...(cur[k] || {}) }; cur = cur[k]; });
  cur[keys.at(-1)] = v; return out;
}
const inr = (n) => `₹${Math.round(parseFloat(n) || 0).toLocaleString('en-IN')}`;

function GrowthSettings({ initial, onSave, saving }) {
  const [v, setV] = useState(() => initial || {});
  const [stats, setStats] = useState(null);
  useEffect(() => { adminGrowthStats().then(({ data }) => setStats(data)).catch(() => {}); }, []);
  const m = stats?.month;
  const spend  = m ? m.first_visit_spent + m.saving_spent + m.credits_issued : 0;
  const lad = m?.ladder || {};
  const toggle = (path) => setV((x) => setPath(x, path, !(getPath(x, path) !== false)));

  return (
    <div className="space-y-6">
      {m && (
        <div>
          <h3 className="text-white font-semibold mb-2">This month</h3>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2">
            {[
              ['Received', inr(m.received), `subscriptions ${inr(m.subscriptions)} + fees ${inr(m.fees_received)}`, 'text-green-400'],
              ['Profit', inr(m.profit), `after ${inr(m.costs)} running costs`, m.profit > 0 ? 'text-green-400' : 'text-red-400'],
              ['Reward pool', inr(m.budget), `fees ${inr(m.pool)} + ${m.share_pct}% profit ${inr(m.from_profit)} · ${inr(m.usable)} usable`, m.usable > 0 ? 'text-white' : 'text-red-400'],
              ['Spent on rewards', inr(spend), `visit 1 ×${lad.first || 0} · voucher ×${lad.voucher || 0} · stamp ×${lad.stamp || 0}`, 'text-amber-400'],
              ['Customers', String(stats.accounts), `${stats.new_accounts} new · ${m.account_orders}/${m.all_orders} orders logged in`, 'text-white'],
            ].map(([k, big, small, tone]) => (
              <div key={k} className="bg-gray-800 rounded-xl p-3">
                <p className="text-[11px] text-gray-400">{k}</p>
                <p className={`text-xl font-bold ${tone}`}>{big}</p>
                <p className="text-[11px] text-gray-500 mt-0.5">{small}</p>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="flex flex-wrap gap-3">
        {[['ladder.enabled', 'Reward ladder']].map(([path, label]) => {
          const on = getPath(v, path) !== false;
          return (
            <button key={path} type="button" role="switch" aria-checked={on} onClick={() => toggle(path)}
              className={`px-3 py-2 rounded-lg text-sm font-medium border ${on ? 'bg-green-900/40 border-green-700 text-green-300' : 'bg-gray-800 border-gray-700 text-gray-400'}`}>
              {on ? '● ' : '○ '}{label} {on ? 'on' : 'off'}
            </button>
          );
        })}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {GROWTH_FIELDS.map(([path, label, hint, suffix]) => (
          <label key={path} className="text-xs text-gray-400">
            {label} <span className="text-gray-600">({suffix})</span>
            <input type="number" min="0" inputMode="decimal"
              className="mt-1 w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-sm text-white"
              value={getPath(v, path) ?? ''}
              onChange={(e) => setV((x) => setPath(x, path, e.target.value === '' ? '' : Number(e.target.value)))} />
            {hint && <span className="block mt-1 text-[11px] text-gray-500">{hint}</span>}
          </label>
        ))}
      </div>
      <p className="text-xs text-gray-500">
        Rewards come straight off the customer's bill. Cafés pay nothing for them: DineVerse pays the café back (netted against the fees the café holds, the rest by UPI). Paid only from the pool: fees above the kept share + the profit share.
      </p>
      <button onClick={() => onSave(v)} disabled={saving}
        className="px-4 py-2 bg-brand-600 hover:bg-brand-500 text-white text-sm font-medium rounded-lg disabled:opacity-50">
        {saving ? 'Saving…' : 'Save growth offers'}
      </button>
    </div>
  );
}

// ─── Main Page ────────────────────────────────────────────────
export default function AdminSettingsPage() {
  const [settings, setSettings] = useState(null);
  const [loading, setLoading]   = useState(true);
  const [saving, setSaving]     = useState(null); // key being saved
  const [activeTab, setActiveTab] = useState('payments');

  useEffect(() => {
    adminGetSettings()
      .then(({ data }) => {
        // API returns array of rows; convert to keyed object for easy lookup
        const map = {};
        for (const s of data.settings) map[s.key] = s;
        setSettings(map);
      })
      .catch(() => toast.error('Failed to load settings'))
      .finally(() => setLoading(false));
  }, []);

  const handleSave = async (key, value) => {
    setSaving(key);
    try {
      await adminUpdateSetting(key, value);
      setSettings((prev) => ({ ...prev, [key]: { ...prev[key], value } }));
      toast.success('Saved');
    } catch {
      toast.error('Failed to save');
    } finally {
      setSaving(null);
    }
  };

  if (loading) return <LoadingSpinner />;

  const tabs = [
    { id: 'payments',     label: 'Payments',         icon: CreditCard },
    { id: 'growth',       label: 'Growth',           icon: Gift },
    { id: 'emoji',        label: 'Category Emojis',  icon: UtensilsCrossed },
    { id: 'announcement', label: 'Announcement',     icon: Megaphone },
    { id: 'broadcast',    label: 'Broadcast Email',  icon: Mail },
  ];

  return (
    <div className="space-y-6 max-w-3xl">
      <div>
        <h1 className="text-2xl font-bold text-white">Platform Settings</h1>
        <p className="text-gray-400 text-sm mt-1">
          Control platform-wide configuration without touching code.
        </p>
      </div>

      {/* Tabs */}
      <div className="flex gap-1 bg-gray-900 border border-gray-800 rounded-xl p-1">
        {tabs.map((t) => (
          <button
            key={t.id}
            onClick={() => setActiveTab(t.id)}
            className={`flex-1 py-2 px-3 text-sm font-medium rounded-lg transition-colors inline-flex items-center justify-center gap-1.5 ${
              activeTab === t.id
                ? 'bg-brand-600 text-white'
                : 'text-gray-400 hover:text-white'
            }`}
          >
            <t.icon className="w-4 h-4 flex-shrink-0" />{t.label}
          </button>
        ))}
      </div>

      <div className="bg-gray-900 border border-gray-800 rounded-2xl p-6">
        {activeTab === 'payments' && (
          <PaymentsSettings
            online={settings?.online_order_payments?.value}
            remittance={settings?.remittance?.value}
            onSave={handleSave}
            saving={saving}
          />
        )}
        {activeTab === 'growth' && (
          <GrowthSettings
            initial={settings?.growth?.value}
            onSave={(val) => handleSave('growth', val)}
            saving={saving === 'growth'}
          />
        )}
        {activeTab === 'emoji' && (
          <EmojiMapEditor
            initial={settings?.category_emoji_map?.value}
            onSave={(val) => handleSave('category_emoji_map', val)}
            saving={saving === 'category_emoji_map'}
          />
        )}
        {activeTab === 'announcement' && (
          <AnnouncementEditor
            initial={settings?.announcement?.value}
            onSave={(val) => handleSave('announcement', val)}
            saving={saving === 'announcement'}
          />
        )}
        {activeTab === 'broadcast' && <BroadcastPanel />}
      </div>

      {/* Last updated info */}
      {settings && (
        <div className="text-xs text-gray-600 space-y-1">
          {Object.entries(settings).map(([key, s]) => (
            <p key={key}>
              <span className="text-gray-500">{s.label || key}</span> last updated{' '}
              {new Date(s.updated_at).toLocaleString('en-IN')}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}
