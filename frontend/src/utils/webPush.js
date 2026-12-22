import api from '../services/api';

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64  = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw     = atob(base64);
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}

// Set when someone turns alerts off here, so we don't sign the phone up again
const OFF_KEY = 'dv_push_off';

// `ready` never settles when the service worker could not be installed
const swReady = () => Promise.race([
  navigator.serviceWorker.ready,
  new Promise((_, reject) => { setTimeout(() => reject(new Error('Service worker not ready')), 10_000); }),
]);

export async function subscribeToPush() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return null;

  try {
    const { data } = await api.get('/push/vapid-key');
    const vapidKey = data.vapidPublicKey;
    if (!vapidKey) return null;

    const reg = await swReady();
    // Already signed up on this phone: sign it up with the server again too
    // (the server may have dropped it, or the café changed)
    const subscription = (await reg.pushManager.getSubscription()) || await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(vapidKey),
    });

    await api.post('/push/subscribe', { subscription, subscriber_type: 'owner' });
    localStorage.removeItem(OFF_KEY);
    return subscription;
  } catch (err) {
    console.warn('Push subscription failed:', err);
    return null;
  }
}

// Notifications already allowed on this phone: make sure the server has it
// signed up (true only when it is). Never asks for permission.
export async function syncPush() {
  if (!pushSupported() || Notification.permission !== 'granted' || localStorage.getItem(OFF_KEY) === '1') return false;
  return !!(await subscribeToPush());
}

export async function unsubscribeFromPush() {
  localStorage.setItem(OFF_KEY, '1');
  if (!('serviceWorker' in navigator)) return;
  try {
    const reg = await swReady();
    const sub = await reg.pushManager.getSubscription();
    if (!sub) return;
    await api.post('/push/unsubscribe', { endpoint: sub.endpoint });
    await sub.unsubscribe();
  } catch (err) {
    console.warn('Push unsubscribe failed:', err);
  }
}

export async function getPushPermission() {
  if (!('Notification' in window)) return 'unsupported';
  return Notification.permission; // 'default' | 'granted' | 'denied'
}

// This phone's sign-up, if any (null when alerts are off here)
export async function currentPushSubscription() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return null;
  try { return await (await swReady()).pushManager.getSubscription(); } catch { return null; }
}

// Sends a test alert to this phone only. Returns '' when sent, else a message.
export async function sendTestPush() {
  const sub = await currentPushSubscription();
  if (!sub) return 'Turn on phone alerts first';
  try { await api.post('/push/test', { endpoint: sub.endpoint }); return ''; } catch (err) {
    return err?.response?.data?.message || 'Could not send the test alert';
  }
}

// iPhone: alerts only work once DineVerse is added to the Home Screen
export const isIosBrowser = () => /iP(hone|ad|od)/.test(navigator.userAgent)
  && !window.matchMedia?.('(display-mode: standalone)').matches && !navigator.standalone;
export const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
