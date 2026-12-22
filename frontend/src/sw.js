import { precacheAndRoute, cleanupOutdatedCaches } from 'workbox-precaching';
import { clientsClaim } from 'workbox-core';
import { registerRoute } from 'workbox-routing';
import { NetworkFirst, CacheFirst } from 'workbox-strategies';
import { ExpirationPlugin } from 'workbox-expiration';

// A new version takes over at once instead of waiting for every tab and the
// installed app to close (otherwise phones keep running an old build — e.g.
// one still pointing at a server that has been switched off). boot.jsx
// marks the update; the app switches to it on the next screen change.
self.skipWaiting();
clientsClaim();

// One worker file serves all three apps; each address gets its own copy.
const host = self.location.hostname;
const APP = host.startsWith('business.') ? 'business' : host.startsWith('rider.') ? 'rider' : 'customer';
const APP_ICON = {
  customer: '/icons/header_logo_round_192x192.png',
  business: '/icons/business-192.png',
  rider:    '/icons/rider-192.png',
}[APP];
const APP_HOME = { customer: '/explore', business: '/owner/orders', rider: '/rider/jobs' }[APP];

// Workbox injects the precache manifest here at build time (only the small
// app manifests — see vite.config.js); screens are cached as they are used.
precacheAndRoute(self.__WB_MANIFEST);
cleanupOutdatedCaches();

// Network-first for navigation (always get the latest HTML), but on a weak
// connection fall back to the last copy after 4 s instead of a blank wait.
registerRoute(
  ({ request }) => request.mode === 'navigate',
  new NetworkFirst({
    cacheName: 'pages',
    networkTimeoutSeconds: 4,
    plugins: [new ExpirationPlugin({ maxEntries: 30 })],
  })
);

// Cache-first for hashed assets
registerRoute(
  ({ url }) => /\/assets\/.+\.(js|css|woff2?)$/.test(url.pathname),
  new CacheFirst({
    cacheName: 'assets',
    // Old builds' files drop out instead of piling up deploy after deploy
    plugins: [new ExpirationPlugin({ maxEntries: 250, maxAgeSeconds: 60 * 60 * 24 * 365 })],
  })
);

registerRoute(
  ({ url }) => /\/icons\/.+\.(png|ico|svg)$/.test(url.pathname),
  new CacheFirst({
    cacheName: 'icons',
    plugins: [new ExpirationPlugin({ maxAgeSeconds: 60 * 60 * 24 * 30 })],
  })
);

// ─── Web Push ────────────────────────────────────────────────────

self.addEventListener('push', (event) => {
  if (!event.data) return;
  let data = {};
  try { data = event.data.json(); } catch { data = { title: 'DineVerse', body: event.data.text() }; }

  const title   = data.title || 'DineVerse';
  // A new order stays on the lock screen until someone opens or clears it,
  // with a long buzz, and each order is its own notification (two orders
  // close together don't replace each other)
  const isOrder = data.kind === 'order';
  const options = {
    body:    data.body || '',
    icon:    APP_ICON,
    badge:   '/icons/alert-badge-96.png', // white on clear: Android shows only the shape,
    data:    { url: data.url || APP_HOME },
    vibrate: isOrder ? [600, 250, 600, 250, 600, 250, 1000] : [200, 100, 200],
    tag:     data.tag || 'dineverse-notification',
    renotify: true,
    requireInteraction: isOrder,
    silent:  false,
    timestamp: Date.now(),
    ...(isOrder && { actions: [{ action: 'open', title: 'Open orders' }] }),
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = event.notification.data?.url || APP_HOME;
  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (windowClients) => {
      for (const client of windowClients) {
        if (client.url.includes(url) && 'focus' in client) return client.focus();
      }
      const win = windowClients.find((c) => 'focus' in c);
      if (!win) return clients.openWindow(url);
      await win.focus().catch(() => {});
      // Ask the open app to switch screens itself (no reload). A screen from
      // an older build doesn't answer, so after a moment fall back to a reload.
      const moved = await new Promise((resolve) => {
        const ch = new MessageChannel();
        const t = setTimeout(() => resolve(false), 700);
        ch.port1.onmessage = () => { clearTimeout(t); resolve(true); };
        try { win.postMessage({ type: 'dv-open', url }, [ch.port2]); } catch { clearTimeout(t); resolve(false); }
      });
      if (moved) return undefined;
      if ('navigate' in win) return win.navigate(url).catch(() => clients.openWindow(url));
      return clients.openWindow(url);
    })
  );
});

// Activate immediately
self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
});
