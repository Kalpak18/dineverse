import { useCallback, useEffect, useState } from 'react';
import { BellRing } from 'lucide-react';
import { askForAlerts, isInstalled, isIos, pushSupported } from '../utils/webPush';

const SEEN = 'dv_alerts_seen';          // answered during this opening of the app
const ASKED = 'dv_alerts_first_ask';    // this phone has had its first automatic question
const AWAY_MS = 5 * 60 * 1000;          // back after this long counts as opening the app again

const isOff = () => pushSupported() && Notification.permission !== 'granted';

const steps = () => {
  if (isIos()) return ['Open the iPhone Settings app', 'Tap Notifications, then DV Business', 'Turn on Allow Notifications'];
  if (/Android/.test(navigator.userAgent)) {
    return isInstalled()
      ? ['Press and hold the DineVerse icon on your Home Screen', 'Tap App info, then Notifications', 'Turn notifications on']
      : ['Tap the icon to the left of the web address', 'Tap Permissions, then Notifications', 'Choose Allow'];
  }
  return ['Click the icon to the left of the web address', 'Find Notifications', 'Choose Allow'];
};

// Asks for notifications as soon as the app opens, and again on every opening
// while they are off. Phones show their own question only until someone taps
// Block; after that only the phone's settings can bring alerts back, so this
// shows how.
export default function AlertPermission() {
  const [open, setOpen] = useState(() => isOff() && sessionStorage.getItem(SEEN) !== '1');
  const [blocked, setBlocked] = useState(() => 'Notification' in window && Notification.permission === 'denied');

  const refresh = useCallback(() => {
    if (!('Notification' in window)) return;
    setBlocked(Notification.permission === 'denied');
    if (Notification.permission === 'granted') setOpen(false);
  }, []);

  const ask = useCallback(() => askForAlerts().catch(() => false).then(() => {
    refresh();
    window.dispatchEvent(new Event('alerts:answered'));
  }), [refresh]);

  // The very first time, the phone's question comes up by itself. Only once:
  // Chrome stops asking for a week after a few ignored questions. iPhones need
  // a tap, so they start from the button.
  useEffect(() => {
    if (!open || isIos() || Notification.permission !== 'default' || localStorage.getItem(ASKED) === '1') return;
    localStorage.setItem(ASKED, '1');
    ask();
  }, [open, ask]);

  useEffect(() => {
    let leftAt = 0;
    const onVisible = () => {
      if (document.visibilityState !== 'visible') { leftAt = Date.now(); return; }
      refresh();
      if (leftAt && Date.now() - leftAt >= AWAY_MS && isOff()) setOpen(true);
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', refresh);
    return () => { document.removeEventListener('visibilitychange', onVisible); window.removeEventListener('focus', refresh); };
  }, [refresh]);

  if (!open) return null;
  const notNow = () => { sessionStorage.setItem(SEEN, '1'); setOpen(false); };

  return (
    <div className="fixed inset-0 z-[100] bg-black/50 flex items-end sm:items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="alert-permission-title">
      <div className="w-full max-w-sm max-h-full overflow-y-auto rounded-2xl bg-white p-5 shadow-xl">
        <span className="w-11 h-11 rounded-xl bg-brand-50 text-brand-600 flex items-center justify-center"><BellRing className="w-6 h-6" aria-hidden="true" /></span>
        <h2 id="alert-permission-title" className="mt-3 text-lg font-bold text-gray-900">Notifications are off</h2>
        <p className="mt-1 text-sm text-gray-600">This device will not ring for new orders until you allow notifications.</p>
        {blocked && (
          <ol className="mt-3 space-y-1.5 text-sm text-gray-800 list-decimal pl-5">
            {steps().map((s) => <li key={s}>{s}</li>)}
          </ol>
        )}
        <div className="mt-5 flex flex-col gap-2">
          {!blocked && (
            <button type="button" onClick={ask} className="min-h-[48px] rounded-xl bg-brand-500 text-white font-semibold">Allow notifications</button>
          )}
          <button type="button" onClick={notNow} className="min-h-[44px] rounded-xl text-sm font-medium text-gray-600 hover:bg-gray-50">Not now</button>
        </div>
      </div>
    </div>
  );
}
