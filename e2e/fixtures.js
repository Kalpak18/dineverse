// Playwright `test` with app-level defaults: first-visit tours dismissed,
// sound muted, a fake GPS position in Pune (near the seeded cafés).
const base = require('@playwright/test');

// Three apps on three addresses, as in production (see frontend/src/utils/appOrigins.js):
//   customer → localhost:PORT, business → business.localhost:PORT, rider → rider.localhost:PORT
// Tests keep writing page.goto('/owner/orders'); it opens on the right address.
const PORT = Number(process.env.E2E_WEB_PORT || 4610);
const ORIGIN = {
  business: `http://business.localhost:${PORT}`,
  rider: `http://rider.localhost:${PORT}`,
};
function appFor(path) {
  if (/^\/(owner|admin)(\/|$|\?)/.test(path)) return 'business';
  if (/^\/(rider|driver)(\/|$|\?)/.test(path)) return 'rider';
  return null;
}
function routeGoto(page) {
  const goto = page.goto.bind(page);
  page.goto = (url, opts) => {
    const app = typeof url === 'string' && url.startsWith('/') ? appFor(url) : null;
    return goto(app ? `${ORIGIN[app]}${url}` : url, opts);
  };
}

const test = base.test.extend({
  context: async ({ context }, use) => {
    await context.grantPermissions(['geolocation']);
    await context.setGeolocation({ latitude: 18.5314, longitude: 73.8446 }); // ≈0.3 km from the café
    await context.addInitScript(() => {
      try {
        localStorage.setItem('dineverse_customer_tour_done', '1');
        localStorage.setItem('dineverse_announcement_dismissed', '1');
        localStorage.setItem('dv_sound', 'off');
        if (!sessionStorage.getItem('e2e_ask_alerts')) sessionStorage.setItem('dv_alerts_seen', '1'); // notifications pop-up
      } catch { /* opaque origin */ }
    });
    context.pages().forEach(routeGoto);
    context.on('page', routeGoto);
    await use(context);
  },
});

module.exports = { test, expect: base.expect, ORIGIN };
