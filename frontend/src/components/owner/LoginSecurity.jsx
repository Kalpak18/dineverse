// Login & security: the owner changes the email (checked with a code) and
// password they log in with. Made for cafés that are set up first and handed over.
import { useEffect, useState } from 'react';
import { CheckCircle2, Eye, EyeOff, KeyRound, Mail } from 'lucide-react';
import toast from 'react-hot-toast';
import { useAuth } from '../../context/AuthContext';
import { changeEmailSend, changeEmailConfirm, changePassword } from '../../services/api';
import { getApiError } from '../../utils/apiError';

function PasswordField({ id, label, value, onChange, autoComplete, hint }) {
  const [show, setShow] = useState(false);
  return (
    <div>
      <label className="label" htmlFor={id}>{label}</label>
      <div className="relative">
        <input id={id} type={show ? 'text' : 'password'} className="input pr-12" autoComplete={autoComplete}
          value={value} onChange={(e) => onChange(e.target.value)} required />
        <button type="button" onClick={() => setShow((s) => !s)} aria-label={show ? 'Hide password' : 'Show password'}
          className="absolute inset-y-0 right-0 w-11 inline-flex items-center justify-center text-gray-400 hover:text-gray-700">
          {show ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
        </button>
      </div>
      {hint && <p className="text-xs text-gray-500 mt-1">{hint}</p>}
    </div>
  );
}

const Problem = ({ text }) => (text ? <p role="alert" className="text-sm text-red-600">{text}</p> : null);

function EmailForm({ onClose, onChanged }) {
  const [step, setStep] = useState('email');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [wait, setWait] = useState(0); // seconds until another code may be asked
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');

  useEffect(() => {
    if (!wait) return undefined;
    const t = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);

  const run = async (fn) => {
    setBusy(true); setProblem('');
    try { await fn(); } catch (err) { setProblem(getApiError(err)); } finally { setBusy(false); }
  };
  const send = () => run(async () => {
    await changeEmailSend(email.trim(), password);
    setStep('code'); setCode(''); setWait(60);
  });
  const confirm = () => run(async () => {
    const { data } = await changeEmailConfirm(email.trim(), code);
    onChanged(data.email);
  });

  if (step === 'code') {
    return (
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); confirm(); }}>
        <p className="text-sm text-gray-700">We sent a 6-digit code to <b className="break-all">{email.trim()}</b>. It works for 5 minutes. Check spam if you don&apos;t see it.</p>
        <div>
          <label className="label" htmlFor="new-email-code">Code</label>
          <input id="new-email-code" className="input text-center text-xl tracking-[0.4em] font-semibold" inputMode="numeric" autoComplete="one-time-code"
            maxLength={6} autoFocus value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
        </div>
        <Problem text={problem} />
        <button type="submit" disabled={busy || code.length !== 6} className="btn-primary w-full min-h-[44px]">{busy ? 'Checking…' : 'Confirm new email'}</button>
        <div className="flex justify-between text-sm">
          <button type="button" onClick={() => { setStep('email'); setProblem(''); }} className="min-h-[44px] font-medium text-gray-600">Use another email</button>
          <button type="button" onClick={send} disabled={busy || wait > 0} className="min-h-[44px] font-medium text-brand-600 disabled:text-gray-400">
            {wait > 0 ? `Send again in ${wait}s` : 'Send again'}
          </button>
        </div>
      </form>
    );
  }
  return (
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); send(); }}>
      <div>
        <label className="label" htmlFor="new-email">New email</label>
        <input id="new-email" type="email" className="input" autoComplete="email" autoFocus required
          value={email} onChange={(e) => setEmail(e.target.value)} />
      </div>
      <PasswordField id="email-password" label="Current password" value={password} onChange={setPassword} autoComplete="current-password" />
      <Problem text={problem} />
      <div className="flex gap-2">
        <button type="button" onClick={onClose} className="btn-secondary min-h-[44px]">Cancel</button>
        <button type="submit" disabled={busy} className="btn-primary flex-1 min-h-[44px]">{busy ? 'Sending…' : 'Send code'}</button>
      </div>
    </form>
  );
}

function PasswordForm({ email, onClose, onChanged }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');

  const submit = async (e) => {
    e.preventDefault();
    if (next.length < 8) { setProblem('New password must be at least 8 characters'); return; }
    if (next !== again) { setProblem('The two new passwords are not the same'); return; }
    setBusy(true); setProblem('');
    try {
      const { data } = await changePassword(current, next);
      // Every other device is signed out; this one goes on with a new session
      localStorage.setItem('dineverse_token', data.token);
      localStorage.setItem('dineverse_refresh_token', data.refreshToken);
      onChanged();
    } catch (err) {
      setProblem(getApiError(err));
      setBusy(false);
    }
  };
  return (
    <form className="space-y-3" onSubmit={submit}>
      {/* lets the phone's password manager update the right login */}
      <input type="email" autoComplete="username" value={email} readOnly hidden />
      <PasswordField id="current-password" label="Current password" value={current} onChange={setCurrent} autoComplete="current-password" />
      <PasswordField id="new-password" label="New password" value={next} onChange={setNext} autoComplete="new-password" hint="At least 8 characters" />
      <PasswordField id="new-password-again" label="New password again" value={again} onChange={setAgain} autoComplete="new-password" />
      <Problem text={problem} />
      <p className="text-xs text-gray-500">Every other phone and computer using this owner login will be signed out. Staff logins keep working.</p>
      <div className="flex gap-2">
        <button type="button" onClick={onClose} className="btn-secondary min-h-[44px]">Cancel</button>
        <button type="submit" disabled={busy} className="btn-primary flex-1 min-h-[44px]">{busy ? 'Saving…' : 'Change password'}</button>
      </div>
    </form>
  );
}

function Row({ icon: Icon, title, value, action, open, onOpen, children }) {
  return (
    <div className="py-4 first:pt-0 last:pb-0">
      <div className="flex items-center gap-3">
        <span className="w-10 h-10 rounded-xl bg-brand-50 text-brand-600 inline-flex items-center justify-center flex-shrink-0"><Icon className="w-5 h-5" /></span>
        <div className="flex-1 min-w-0">
          <p className="text-sm font-semibold text-gray-900">{title}</p>
          <p className="text-sm text-gray-500 break-all">{value}</p>
        </div>
        {!open && <button type="button" onClick={onOpen} className="btn-secondary text-sm min-h-[44px] flex-shrink-0">{action}</button>}
      </div>
      {open && <div className="mt-4">{children}</div>}
    </div>
  );
}

export default function LoginSecurity() {
  const { cafe, updateCafe } = useAuth();
  const [open, setOpen] = useState(null); // 'email' | 'password'
  const [nudge, setNudge] = useState(false); // email just changed: the old password may be known to others

  if (cafe?.parent_cafe_id) {
    return (
      <div className="card">
        <h2 className="text-sm font-semibold text-gray-500 uppercase tracking-wide">Login &amp; security</h2>
        <p className="text-sm text-gray-600 mt-2">All outlets use the main café&apos;s login. Switch to the main café to change its email or password.</p>
      </div>
    );
  }
  return (
    <div className="card" data-testid="login-security">
      <h2 className="text-sm font-semibold text-gray-500 uppercase tracking-wide mb-4">Login &amp; security</h2>
      <div className="divide-y divide-gray-100">
        <Row icon={Mail} title="Login email" value={cafe?.email} action="Change email" open={open === 'email'} onOpen={() => setOpen('email')}>
          <EmailForm onClose={() => setOpen(null)} onChanged={(email) => {
            updateCafe({ email }); setOpen(null); setNudge(true);
            toast.success('Login email changed');
          }} />
        </Row>
        {nudge && open !== 'password' && (
          <div className="py-4">
            <p className="flex items-start gap-2 text-sm text-green-800 bg-green-50 border border-green-200 rounded-xl px-3 py-2.5">
              <CheckCircle2 className="w-5 h-5 flex-shrink-0" />
              <span>From now on, log in with this email. If someone else set up this café for you, change the password too, so only you can open it.</span>
            </p>
          </div>
        )}
        <Row icon={KeyRound} title="Password" value="Only you should know it" action="Change password" open={open === 'password'} onOpen={() => setOpen('password')}>
          <PasswordForm email={cafe?.email || ''} onClose={() => setOpen(null)} onChanged={() => {
            setOpen(null); setNudge(false);
            toast.success('Password changed. Other devices were signed out.');
          }} />
        </Row>
      </div>
    </div>
  );
}
