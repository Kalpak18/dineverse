import { useState } from 'react';
import { BellRing, X } from 'lucide-react';
import { isIosBrowser } from '../utils/webPush';

const DISMISS_KEY = 'dv_alert_prompt_dismissed';

// iPhones only allow alerts for apps on the Home Screen, so say so once on the
// Orders screen. Other phones just ask (see useOrderAlerts).
export default function PhoneAlertPrompt() {
  const [show, setShow] = useState(() => isIosBrowser() && localStorage.getItem(DISMISS_KEY) !== '1');
  if (!show) return null;
  const dismiss = () => { localStorage.setItem(DISMISS_KEY, '1'); setShow(false); };

  return (
    <div className="rounded-xl border border-brand-200 bg-brand-50 px-3 py-2.5 flex items-start gap-3" data-testid="phone-alert-prompt">
      <BellRing className="w-5 h-5 text-brand-600 flex-shrink-0 mt-0.5" aria-hidden="true" />
      <div className="flex-1 min-w-0">
        <p className="text-sm font-semibold text-gray-900">Never miss an order</p>
        <p className="text-xs text-gray-600">
          To let this iPhone ring for new orders, tap Share, then Add to Home Screen. Open DineVerse from there and tap Allow when it asks.
        </p>
      </div>
      <button type="button" onClick={dismiss} aria-label="Not now" className="p-2 -m-1 text-gray-400 hover:text-gray-600 flex-shrink-0">
        <X className="w-4 h-4" />
      </button>
    </div>
  );
}
