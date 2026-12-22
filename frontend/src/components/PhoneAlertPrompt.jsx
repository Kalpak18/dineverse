import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { BellRing, X } from 'lucide-react';
import { subscribeToPush, syncPush, getPushPermission, pushSupported, isIosBrowser } from '../utils/webPush';

const DISMISS_KEY = 'dv_alert_prompt_dismissed';

// Asks once, on the Orders screen, to let this phone ring for new orders even
// when it is locked. Hidden once alerts are on, blocked, or dismissed.
export default function PhoneAlertPrompt() {
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const ios = isIosBrowser();

  // Alerts allowed earlier on this phone: keep it signed up
  useEffect(() => { syncPush(); }, []);

  useEffect(() => {
    if (localStorage.getItem(DISMISS_KEY) === '1') return;
    if (ios) { setShow(true); return; }        // iPhone: explain Add to Home Screen
    if (!pushSupported()) return;
    getPushPermission().then((p) => setShow(p === 'default')).catch(() => {});
  }, [ios]);

  if (!show) return null;
  const dismiss = () => { localStorage.setItem(DISMISS_KEY, '1'); setShow(false); };
  const turnOn = async () => {
    setBusy(true);
    const sub = await subscribeToPush();
    setBusy(false);
    if (sub) { toast.success('This phone will now ring for new orders'); setShow(false); }
    else if ((await getPushPermission()) === 'denied') { toast.error('Alerts are blocked. Allow notifications for this site in the browser settings'); setShow(false); }
    else toast.error('Could not turn on alerts on this phone');
  };

  return (
    <div className="rounded-xl border border-brand-200 bg-brand-50 px-3 py-2.5 flex items-start gap-3" data-testid="phone-alert-prompt">
      <BellRing className="w-5 h-5 text-brand-600 flex-shrink-0 mt-0.5" aria-hidden="true" />
      <div className="flex-1 min-w-0">
        <p className="text-sm font-semibold text-gray-900">Never miss an order</p>
        <p className="text-xs text-gray-600">
          {ios
            ? 'On iPhone, tap Share, then Add to Home Screen, and open DineVerse from there. Then turn on alerts in Profile.'
            : 'Let this phone ring for new orders, even when it is locked.'}
        </p>
      </div>
      {!ios && (
        <button type="button" onClick={turnOn} disabled={busy}
          className="min-h-[40px] px-3 rounded-lg bg-brand-500 hover:bg-brand-600 text-white text-xs font-bold flex-shrink-0 disabled:opacity-60">
          {busy ? 'Turning on…' : 'Turn on'}
        </button>
      )}
      <button type="button" onClick={dismiss} aria-label="Not now" className="p-2 -m-1 text-gray-400 hover:text-gray-600 flex-shrink-0">
        <X className="w-4 h-4" />
      </button>
    </div>
  );
}
