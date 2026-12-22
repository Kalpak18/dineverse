import { useEffect } from 'react';
import { askForAlerts, syncPush } from '../utils/webPush';

// Alerts are always on; only the phone's notification setting decides.
// `ringForOrders`: people who handle orders get new orders on a locked phone
// (AlertPermission asks them). Other staff are asked on their first tap. Coming back to the app (say, after allowing it in the phone's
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
        .then(() => window.dispatchEvent(new Event('alerts:answered')))
        .catch(() => {});
    };
    sync();
    window.addEventListener('alerts:answered', sync);
    document.addEventListener('visibilitychange', onVisible);
    if (!ringForOrders && Notification.permission === 'default') document.addEventListener('click', onTap, true);
    return () => {
      window.removeEventListener('alerts:answered', sync);
      document.removeEventListener('visibilitychange', onVisible);
      document.removeEventListener('click', onTap, true);
    };
  }, [cafeId, ringForOrders]);
}
