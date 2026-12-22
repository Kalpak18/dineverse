// The customer's DineVerse account: one login for every café.
// Log in · Sign up · Forgot password (6-digit email code) · profile · orders.
import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import { User, MailCheck, ChevronLeft, ChevronRight } from 'lucide-react';
import PhoneInput from '../../components/PhoneInput';
import {
  customerLogin, customerRegister, customerForgot, customerReset, customerSignupCode, customerVerifySend, customerVerify,
  customerMe, customerUpdate, customerOrders, customerClaim, customerCredits,
} from '../../services/api';
import { getCustomer, saveCustomer, clearCustomer, deviceOrders } from '../../utils/customerAccount';
import { upsertOrder } from '../../utils/cafeOrderStorage';
import { fmtToken } from '../../utils/formatters';
import { fmtCurrency } from '../../utils/formatters';
import { askLogout } from '../../utils/confirm';

const errMsg = (e, fallback) => e?.response?.data?.message || (e?.response ? fallback : 'No internet — please try again');
const rupees = (n) => fmtCurrency(parseFloat(n) || 0);

function statusOf(o) {
  if (o.status === 'cancelled') return { text: 'Cancelled', tone: 'text-red-600 bg-red-50', live: false };
  if (o.order_type === 'delivery') {
    if (o.delivery_status === 'delivered') return { text: 'Delivered', tone: 'text-green-700 bg-green-50', live: false };
    if (['picked_up', 'out_for_delivery'].includes(o.delivery_status)) return { text: 'On the way', tone: 'text-blue-700 bg-blue-50', live: true };
  }
  if (o.status === 'paid') return { text: 'Completed', tone: 'text-gray-600 bg-gray-100', live: false };
  const map = { pending: 'Placed', confirmed: 'Accepted', preparing: 'Cooking', ready: 'Ready', served: 'Served' };
  return { text: map[o.status] || o.status, tone: 'text-brand-700 bg-brand-50', live: true };
}

export default function AccountPage() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const back = params.get('from') ? `/cafe/${params.get('from')}` : '/explore';
  const [customer, setCustomer] = useState(getCustomer);
  const [mode, setMode] = useState(params.get('mode') === 'signup' ? 'signup' : 'login');
  // Already typed name/number in this café's cart or entry? Don't ask twice.
  const [form, setForm] = useState(() => {
    const from = params.get('from');
    let known = {};
    try {
      if (from) {
        const d = JSON.parse(sessionStorage.getItem(`cartdraft_${from}`) || '{}');
        const sess = JSON.parse(localStorage.getItem(`session_${from}`) || '{}');
        known = { name: d.customer_name || sess.customer_name || '', phone: d.customer_phone || sess.customer_phone || '' };
      }
    } catch { /* ignore */ }
    return { name: known.name || '', email: '', phone: known.phone || '', password: '', code: '' };
  });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [showPw, setShowPw] = useState(false);
  const set = (k) => (e) => { setErr(''); setForm((f) => ({ ...f, [k]: e?.target ? e.target.value : e })); };

  const signedIn = async (data, msg) => {
    saveCustomer(data.token, data.customer);
    setCustomer(data.customer);
    setForm((f) => ({ ...f, password: '', code: '' }));
    toast.success(msg);
    // Orders this phone placed as a guest join the account
    const mine = deviceOrders();
    if (mine.length) customerClaim(mine).catch(() => {});
    // Came from a café (mid-order)? Straight back there with the offer applied
    if (params.get('from') && window.history.length > 1) navigate(-1);
  };

  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    setErr('');
    setBusy(true);
    try {
      if (mode === 'login') {
        const { data } = await customerLogin({ email: form.email, password: form.password });
        await signedIn(data, `Welcome back, ${data.customer.name.split(' ')[0]}!`);
      } else if (mode === 'signup') {
        // Check the form here first, so a typo doesn't waste an email code
        const digits = String(form.phone || '').replace(/^\+\d+\s/, '').replace(/\D/g, '');
        if (!form.name.trim()) throw new Error('Please enter your name');
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) throw new Error('Please enter a valid email');
        if (digits.length < 6) throw new Error('Please enter a valid mobile number');
        if (form.password.length < 8) throw new Error('Password must be at least 8 characters');
        await customerSignupCode(form.email.trim());
        toast.success('Check your email for a 6-digit code');
        setMode('signup-code');
      } else if (mode === 'signup-code') {
        const { data } = await customerRegister({ name: form.name, email: form.email, phone: form.phone, password: form.password, code: form.code });
        await signedIn(data, 'Account created');
      } else if (mode === 'forgot') {
        await customerForgot(form.email);
        toast.success('Check your email for a 6-digit code');
        setMode('reset');
      } else if (mode === 'reset') {
        const { data } = await customerReset({ email: form.email, code: form.code, password: form.password });
        await signedIn(data, 'Password changed — you are logged in');
      }
    } catch (e2) {
      setErr(e2?.response ? errMsg(e2, 'Something went wrong — please try again') : (e2?.message || 'Something went wrong — please try again'));
    } finally {
      setBusy(false);
    }
  };

  // Logged out (or session expired) → back to the log-in form, not sign-up
  const signedOut = () => { setCustomer(null); setMode('login'); setErr(''); };
  if (customer) return <Profile customer={customer} setCustomer={setCustomer} onSignedOut={signedOut} back={back} navigate={navigate} />;

  const titles = {
    login: ['Log in', 'See your orders on any phone and get member offers.'],
    signup: ['Create your account', 'One account for every café on DineVerse.'],
    'signup-code': ['Check your email', `We sent a 6-digit code to ${form.email}. It works for 5 minutes.`],
    forgot: ['Forgot password?', 'Enter your email and we will send you a 6-digit code.'],
    reset: ['Enter the code', `We sent a 6-digit code to ${form.email}. It works for 5 minutes.`],
  };
  const [title, sub] = titles[mode];

  return (
    <div className="min-h-screen bg-gray-50 flex flex-col">
      <header className="flex items-center gap-2 px-4 py-3 bg-white border-b border-gray-100">
        <Link to={back} className="min-h-[44px] flex items-center pr-3 text-gray-600 font-medium"><ChevronLeft className="inline-block w-4 h-4 align-[-3px]" aria-hidden="true" />Back</Link>
        <span className="font-bold text-brand-600">DineVerse</span>
      </header>
      <main className="flex-1 w-full max-w-md mx-auto px-4 py-6">
        <h1 className="text-2xl font-black text-gray-900">{title}</h1>
        <p className="text-sm text-gray-500 mt-1 mb-5">{sub}</p>

        <form onSubmit={submit} className="space-y-4" noValidate>
          {mode === 'signup' && (
            <div>
              <label className="label" htmlFor="acc-name">Your name</label>
              <input id="acc-name" className="input" autoComplete="name" placeholder="e.g. Rahul" value={form.name} onChange={set('name')} />
            </div>
          )}
          {mode !== 'reset' && mode !== 'signup-code' && (
            <div>
              <label className="label" htmlFor="acc-email">Email</label>
              <input id="acc-email" className="input" type="email" inputMode="email" autoComplete="email" autoCapitalize="none"
                placeholder="you@example.com" value={form.email} onChange={set('email')} />
            </div>
          )}
          {mode === 'signup' && (
            <div>
              <label className="label" htmlFor="acc-phone">Mobile number</label>
              <PhoneInput id="acc-phone" value={form.phone} placeholder="e.g. 9876543210" onChange={set('phone')} />
            </div>
          )}
          {(mode === 'reset' || mode === 'signup-code') && (
            <div>
              <label className="label" htmlFor="acc-code">6-digit code</label>
              <input id="acc-code" className="input tracking-[0.4em] text-lg font-bold" inputMode="numeric" autoComplete="one-time-code"
                maxLength={6} placeholder="••••••" value={form.code} onChange={(e) => set('code')(e.target.value.replace(/\D/g, ''))} />
            </div>
          )}
          {mode !== 'forgot' && mode !== 'signup-code' && (
            <div>
              <label className="label" htmlFor="acc-pw">{mode === 'reset' ? 'New password' : 'Password'}</label>
              <div className="relative">
                <input id="acc-pw" className="input pr-16" type={showPw ? 'text' : 'password'}
                  autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                  placeholder={mode === 'login' ? 'Your password' : 'At least 8 characters'} value={form.password} onChange={set('password')} />
                <button type="button" onClick={() => setShowPw((v) => !v)}
                  className="absolute right-1 top-1/2 -translate-y-1/2 min-h-[40px] px-3 text-sm font-semibold text-gray-500">
                  {showPw ? 'Hide' : 'Show'}
                </button>
              </div>
            </div>
          )}

          {err && <p role="alert" className="rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm px-3 py-2.5">{err}</p>}

          <button type="submit" disabled={busy} className="btn-primary w-full min-h-[48px] text-base">
            {busy ? 'Please wait…' : { login: 'Log in', signup: 'Continue', 'signup-code': 'Create account', forgot: 'Send code', reset: 'Change password' }[mode]}
          </button>
        </form>

        <div className="mt-5 space-y-2 text-center text-sm">
          {mode === 'login' && (
            <>
              <button type="button" onClick={() => { setErr(''); setMode('forgot'); }} className="min-h-[40px] font-semibold text-brand-600">Forgot password?</button>
              <p className="text-gray-500">New here? <button type="button" onClick={() => { setErr(''); setMode('signup'); }} className="min-h-[40px] font-semibold text-brand-600">Create an account</button></p>
            </>
          )}
          {mode === 'signup' && (
            <p className="text-gray-500">Already have an account? <button type="button" onClick={() => { setErr(''); setMode('login'); }} className="min-h-[40px] font-semibold text-brand-600">Log in</button></p>
          )}
          {mode === 'reset' && (
            <button type="button" disabled={busy} onClick={async () => {
              try { await customerForgot(form.email); toast.success('New code sent'); } catch (e2) { setErr(errMsg(e2, 'Could not send the code')); }
            }} className="min-h-[40px] font-semibold text-brand-600">Send a new code</button>
          )}
          {mode === 'signup-code' && (
            <>
              <button type="button" disabled={busy} onClick={async () => {
                try { await customerSignupCode(form.email.trim()); toast.success('New code sent'); } catch (e2) { setErr(errMsg(e2, 'Could not send the code')); }
              }} className="min-h-[40px] font-semibold text-brand-600">Send a new code</button>
              <p><button type="button" onClick={() => { setErr(''); setMode('signup'); }} className="min-h-[40px] font-semibold text-gray-600"><ChevronLeft className="inline-block w-4 h-4 align-[-3px]" aria-hidden="true" />Change email</button></p>
            </>
          )}
          {(mode === 'forgot' || mode === 'reset') && (
            <p><button type="button" onClick={() => { setErr(''); setMode('login'); }} className="min-h-[40px] font-semibold text-gray-600"><ChevronLeft className="inline-block w-4 h-4 align-[-3px]" aria-hidden="true" />Back to log in</button></p>
          )}
        </div>

        <p className="mt-8 text-xs text-gray-400 text-center">No account needed to order at the table — just scan the QR.</p>
      </main>
    </div>
  );
}

function Profile({ customer, setCustomer, onSignedOut, back, navigate }) {
  const [orders, setOrders] = useState(null);
  const [credits, setCredits] = useState(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState({ name: customer.name, phone: customer.phone || '' });
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let alive = true;
    customerMe()
      .then(({ data }) => { if (alive) { saveCustomer(null, data.customer); setCustomer(data.customer); } })
      .catch((e) => { if (e?.response?.status === 401 && alive) { clearCustomer(); onSignedOut(); toast('Please log in again'); } });
    customerOrders()
      .then(({ data }) => alive && setOrders(data.orders))
      .catch(() => alive && setOrders([]));
    customerCredits()
      .then(({ data }) => alive && setCredits(data))
      .catch(() => {});
    return () => { alive = false; };
  // Once per visit — onSignedOut is a new function each render
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const save = async () => {
    setSaving(true);
    try {
      const { data } = await customerUpdate(draft);
      saveCustomer(null, data.customer);
      setCustomer(data.customer);
      setEditing(false);
      toast.success('Saved');
    } catch (e) {
      toast.error(errMsg(e, 'Could not save'));
    } finally { setSaving(false); }
  };

  // Accounts made before email codes verify once (savings need it)
  const [verify, setVerify] = useState({ sent: false, code: '', busy: false });
  const sendVerify = async () => {
    setVerify((v) => ({ ...v, busy: true }));
    try {
      await customerVerifySend();
      setVerify((v) => ({ ...v, sent: true }));
      toast.success(`Code sent to ${customer.email}`);
    } catch (e) { toast.error(errMsg(e, 'Could not send the code')); }
    finally { setVerify((v) => ({ ...v, busy: false })); }
  };
  const confirmVerify = async () => {
    setVerify((v) => ({ ...v, busy: true }));
    try {
      const { data } = await customerVerify(verify.code);
      saveCustomer(null, data.customer);
      setCustomer(data.customer);
      toast.success('Email verified — DineVerse savings are on');
    } catch (e) { toast.error(errMsg(e, 'Wrong code')); }
    finally { setVerify((v) => ({ ...v, busy: false })); }
  };

  const track = (o) => {
    // Keep items this phone already has; the confirmation page fetches them otherwise
    const { items_text, ...rest } = o;
    upsertOrder(o.cafe_slug, rest);
    navigate(`/cafe/${o.cafe_slug}/confirmation`);
  };

  return (
    <div className="min-h-screen bg-gray-50 flex flex-col">
      <header className="flex items-center gap-2 px-4 py-3 bg-white border-b border-gray-100">
        <Link to={back} className="min-h-[44px] flex items-center pr-3 text-gray-600 font-medium"><ChevronLeft className="inline-block w-4 h-4 align-[-3px]" aria-hidden="true" />Back</Link>
        <span className="font-bold text-gray-900">My account</span>
      </header>
      <main className="flex-1 w-full max-w-md mx-auto px-4 py-5 space-y-5">
        <section className="card">
          {editing ? (
            <div className="space-y-3">
              <div>
                <label className="label" htmlFor="pf-name">Name</label>
                <input id="pf-name" className="input" value={draft.name} onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))} />
              </div>
              <div>
                <label className="label" htmlFor="pf-phone">Mobile number</label>
                <PhoneInput id="pf-phone" value={draft.phone} onChange={(v) => setDraft((d) => ({ ...d, phone: v }))} />
              </div>
              <div className="flex gap-2">
                <button type="button" onClick={() => setEditing(false)} className="btn-secondary flex-1 min-h-[44px]">Cancel</button>
                <button type="button" onClick={save} disabled={saving} className="btn-primary flex-1 min-h-[44px]">{saving ? 'Saving…' : 'Save'}</button>
              </div>
            </div>
          ) : (
            <div className="flex items-start gap-3">
              <div className="w-12 h-12 rounded-full bg-brand-100 text-brand-700 flex items-center justify-center text-xl font-black flex-shrink-0">
                {customer.name?.[0]?.toUpperCase() || <User className="w-6 h-6" />}
              </div>
              <div className="flex-1 min-w-0">
                <p className="font-bold text-gray-900 text-lg truncate">{customer.name}</p>
                <p className="text-sm text-gray-500 truncate">{customer.email}</p>
                {customer.phone && <p className="text-sm text-gray-500">{customer.phone}</p>}
              </div>
              <button type="button" onClick={() => setEditing(true)} className="min-h-[40px] px-3 text-sm font-semibold text-brand-600">Edit</button>
            </div>
          )}
        </section>

        {customer.email_verified === false && (
          <section className="card border-amber-200 bg-amber-50">
            <p className="font-bold text-gray-900 flex items-center gap-2"><MailCheck className="w-5 h-5 text-amber-600" />Verify your email</p>
            <p className="text-sm text-gray-600 mt-1">One quick step to get DineVerse savings on your bills. We'll send a 6-digit code to {customer.email}.</p>
            {verify.sent ? (
              <div className="mt-3 flex gap-2">
                <input aria-label="6-digit code" className="input flex-1 tracking-[0.4em] text-lg font-bold" inputMode="numeric" autoComplete="one-time-code"
                  maxLength={6} placeholder="••••••" value={verify.code} onChange={(e) => setVerify((v) => ({ ...v, code: e.target.value.replace(/\D/g, '') }))} />
                <button type="button" onClick={confirmVerify} disabled={verify.busy || verify.code.length !== 6} className="btn-primary min-h-[44px] px-4">Verify</button>
              </div>
            ) : (
              <button type="button" onClick={sendVerify} disabled={verify.busy} className="btn-primary mt-3 min-h-[44px] w-full">
                {verify.busy ? 'Sending…' : 'Send code'}
              </button>
            )}
          </section>
        )}

        {/* Old cashback balances only: savings now come straight off the bill */}
        {credits?.balance > 0 && (
          <section className="rounded-2xl bg-gradient-to-br from-green-600 to-emerald-700 text-white p-4">
            <p className="text-xs uppercase tracking-wide text-green-100 font-semibold">DineVerse credits</p>
            <p className="text-3xl font-black mt-0.5">{rupees(credits.balance).replace('.00', '')}</p>
            <p className="text-sm text-green-50 mt-1">
              {credits.cashback_percent > 0 ? `Earn ${credits.cashback_percent}% back on every order. ` : ''}
              Spend them at any DineVerse café — dine-in, takeaway or delivery.
            </p>
            {credits.balance > 0 && (
              <p className="text-xs text-green-100 mt-1">Unused credits lapse after {credits.inactivity_days} days without an order.</p>
            )}
          </section>
        )}

        <section>
          <h2 className="font-bold text-gray-900 mb-2">Your orders</h2>
          {orders === null ? (
            <p className="text-sm text-gray-400">Loading…</p>
          ) : orders.length === 0 ? (
            <div className="card text-center text-sm text-gray-500">
              No orders yet. <Link to="/explore" className="font-semibold text-brand-600">Find a café <ChevronRight className="inline-block w-4 h-4 align-[-3px]" aria-hidden="true" /></Link>
            </div>
          ) : (
            <ul className="space-y-2">
              {orders.map((o) => {
                const st = statusOf(o);
                return (
                  <li key={o.id} className="card !p-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="font-bold text-gray-900 truncate">{o.cafe_name}</p>
                        <p className="text-xs text-gray-500">
                          {fmtToken(o.daily_order_number, o.order_type)} · {new Date(o.created_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}
                          {' · '}{o.order_type === 'delivery' ? 'Delivery' : o.order_type === 'takeaway' ? 'Takeaway' : 'Dine-in'}
                        </p>
                      </div>
                      <span className={`badge ${st.tone} text-xs flex-shrink-0`}>{st.text}</span>
                    </div>
                    {o.items_text && <p className="text-sm text-gray-600 mt-1.5 line-clamp-2">{o.items_text}</p>}
                    <div className="flex items-center justify-between mt-2">
                      <span className="font-bold text-gray-900">{rupees(o.final_amount)}</span>
                      {st.live ? (
                        <button type="button" onClick={() => track(o)} className="btn-primary min-h-[40px] px-4 text-sm">Track</button>
                      ) : (
                        <Link to={`/cafe/${o.cafe_slug}`} className="min-h-[40px] flex items-center px-3 text-sm font-semibold text-brand-600">Order again <ChevronRight className="inline-block w-4 h-4 align-[-3px]" aria-hidden="true" /></Link>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <button type="button" onClick={async () => { if (!(await askLogout())) return; clearCustomer(); onSignedOut(); toast('Logged out'); }}
          className="w-full min-h-[48px] rounded-xl border border-gray-200 bg-white text-gray-700 font-semibold">
          Log out
        </button>
      </main>
    </div>
  );
}
