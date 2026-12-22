import { useEffect } from 'react';
import { askForAlerts, syncPush } from '../utils/webPush';

// Alerts are always on. If the phone hasn't been asked yet, its own question
// comes up on the first tap; after that only the phone's notification setting
// decides. `ringForOrders`: people who handle orders also get new orders on a
// locked phone. Coming back to the app (say, after allowing it in the phone's
// settings) connects it again.
export default function useOrderAlerts(cafeId, ringForOrders) {
  useEffect(() => {
    if (!cafeId || !('Notification' in window)) return undefined;
    let connected = false;
    const sync = async () => { if (ringForOrders && !connected) connected = await syncPush(); };
    const onVisible = () => { if (document.visibilityState === 'visible') sync(); };
    const onTap = () => {
      document.removeEventListener('click', onTap, true);
      if (Notification.permission !== 'default') return;
      askForAlerts()
        .then((allowed) => (allowed ? sync() : null))
        .then(() => window.dispatchEvent(new Event('alerts:answered')))
        .catch(() => {});
    };
    sync();
    document.addEventListener('visibilitychange', onVisible);
    if (Notification.permission === 'default') document.addEventListener('click', onTap, true);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      document.removeEventListener('click', onTap, true);
    };
  }, [cafeId, ringForOrders]);
}
