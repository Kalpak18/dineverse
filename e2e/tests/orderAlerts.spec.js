// New-order alerts: the new tunes all play, "keep ringing" repeats until the
// screen is touched, and phone alerts are always on (the phone's setting decides).
const { test, expect } = require('../fixtures');
const { seedCafe, signIn, watchPage, api, login, q } = require('../support');

// Counts tunes played by watching Web Audio start oscillators
const countSounds = () => {
  window.__osc = 0;
  const C = window.AudioContext || window.webkitAudioContext;
  const orig = C.prototype.createOscillator;
  C.prototype.createOscillator = function () { window.__osc += 1; return orig.call(this); };
};

test('every tune plays without errors; the new ones are marked New', async ({ page }) => {
  const problems = watchPage(page);
  await page.addInitScript(countSounds);
  const c = await seedCafe();
  await signIn(page, c.cafe.email);
  await page.goto('/owner/profile');
  await page.getByRole('button', { name: 'Appearance', exact: true }).or(page.getByRole('tab', { name: 'Appearance' })).first().click();
  for (const name of ['Kitchen Bell', 'Temple Bell', 'Marimba', 'Sitar Pluck', 'Tabla', 'Soft Chime', 'Rush Alarm (loud)', 'Classic Beep']) {
    const btn = page.getByRole('button', { name: new RegExp(`^${name.replace(/[()]/g, '\\$&')}`) });
    const before = await page.evaluate(() => window.__osc);
    await btn.click();
    await expect.poll(() => page.evaluate(() => window.__osc)).toBeGreaterThan(before);
  }
  await expect(page.getByRole('button', { name: /^Kitchen Bell/ })).toContainText('New');
  expect(await page.evaluate(() => localStorage.getItem('dv_sound_tune'))).toBe('classic');
  expect(problems).toEqual([]);
});

test('keep ringing: a new order repeats the tune until the screen is touched', async ({ page }) => {
  await page.addInitScript(countSounds);
  await page.clock.install();
  const c = await seedCafe();
  await signIn(page, c.cafe.email);
  await page.goto('/owner/profile');
  await page.getByRole('button', { name: 'Appearance', exact: true }).or(page.getByRole('tab', { name: 'Appearance' })).first().click();
  const ring = page.getByRole('switch', { name: /Keep ringing until someone looks/ });
  await ring.check();
  expect(await page.evaluate(() => localStorage.getItem('dv_sound_repeat'))).toBe('true');

  await page.goto('/owner/orders');
  await page.waitForLoadState('networkidle');
  const { placeOrder } = require('../support');
  await placeOrder(c.slug, [c.item['Cold Coffee'].id], { table_token: c.tables['1'].qr_token });
  await expect.poll(() => page.evaluate(() => window.__osc), { timeout: 15000 }).toBeGreaterThan(0);
  const first = await page.evaluate(() => window.__osc);
  await page.clock.runFor(5100);
  await expect.poll(() => page.evaluate(() => window.__osc)).toBeGreaterThan(first);   // rang again
  await page.mouse.click(5, 300);                                                      // someone looks
  const after = await page.evaluate(() => window.__osc);
  await page.clock.runFor(11000);
  expect(await page.evaluate(() => window.__osc)).toBe(after);                         // stopped
});

test('iPhone in the browser: Orders says how to get alerts; "not now" is remembered', async ({ browser }) => {
  const c = await seedCafe();
  const ctx = await browser.newContext({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1', serviceWorkers: 'block' });
  const page = await ctx.newPage();
  await signIn(page, c.cafe.email);
  await page.goto('/owner/orders');
  const prompt = page.getByTestId('phone-alert-prompt');
  await expect(prompt).toContainText('Add to Home Screen');
  await prompt.getByRole('button', { name: 'Not now' }).click();
  await expect(prompt).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Orders', level: 1 })).toBeVisible();
  await expect(page.getByTestId('phone-alert-prompt')).toHaveCount(0);
  await ctx.close();
});

test('test alert: only for a signed-in café, and says when this phone is not signed up', async () => {
  const c = await seedCafe();
  expect((await api('POST', '/push/test', { body: { endpoint: 'https://push.example/x' } })).status).toBe(401);
  const { token } = await login(c.cafe.email);
  const r = await api('POST', '/push/test', { token, body: { endpoint: 'https://push.example/x' } });
  expect([404, 503]).toContain(r.status);   // 503 where the server has no alert keys
});

// A phone with a push service. Only the browser's own part is faked: the key,
// the sign-up and the server are real.
const fakePhone = ({ permission, answer = 'granted' }) => {
  window.__key = null;
  let perm = permission; let sub = null;
  const bytes = (n) => btoa(String.fromCharCode(...Array.from({ length: n }, (_, i) => i + 1))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
  window.PushManager = window.PushManager || function PushManager() {};
  Object.defineProperty(Notification, 'permission', { get: () => perm });
  window.__asked = 0;
  Notification.requestPermission = async () => { window.__asked += 1; perm = answer; return answer; };
  window.__setAnswer = (v) => { answer = v; };
  window.__setPerm = (v) => { perm = v; };
  const pushManager = {
    getSubscription: async () => sub,
    subscribe: async ({ applicationServerKey }) => {
      window.__key = applicationServerKey.length;
      const endpoint = `https://push.invalid/${Math.random().toString(36).slice(2)}`;
      const json = { endpoint, keys: { p256dh: bytes(65), auth: bytes(16) } };
      sub = { endpoint, toJSON: () => json, unsubscribe: async () => { sub = null; window.__dropped = true; return true; } };
      return sub;
    },
  };
  Object.defineProperty(navigator.serviceWorker, 'ready', { get: () => Promise.resolve({ pushManager }) });
};
const signedUp = async (c) => (await q('SELECT COUNT(*)::int AS n FROM push_subscriptions WHERE cafe_id = $1', [c.cafe.id]))[0].n;

const openAlerts = async (page) => {
  await page.goto('/owner/profile');
  await page.getByRole('button', { name: 'Appearance', exact: true }).or(page.getByRole('tab', { name: 'Appearance' })).first().click();
  return page.getByTestId('phone-alerts');
};

// Opens Orders like a fresh start of the app
const freshOpen = async (page) => {
  await page.evaluate(() => { sessionStorage.setItem('e2e_ask_alerts', '1'); sessionStorage.removeItem('dv_alerts_seen'); });
  await page.goto('/owner/orders');
};
const popup = (page) => page.getByRole('dialog', { name: 'Notifications are off' });

test('first opening: the phone asks at once, and Allow signs it up', async ({ page }) => {
  const c = await seedCafe();
  await page.addInitScript(fakePhone, { permission: 'default' });
  await signIn(page, c.cafe.email);
  await freshOpen(page);
  await expect.poll(() => signedUp(c)).toBe(1);               // no tap needed
  expect(await page.evaluate(() => window.__asked)).toBe(1);
  expect(await page.evaluate(() => window.__key)).toBe(65);   // a real alert key
  await expect(popup(page)).toHaveCount(0);
});

test('still off: the pop-up comes back on every opening, and its button asks again', async ({ page }) => {
  const c = await seedCafe();
  await page.addInitScript(fakePhone, { permission: 'default', answer: 'default' });
  await signIn(page, c.cafe.email);
  await freshOpen(page);
  await expect(popup(page)).toBeVisible();
  await popup(page).getByRole('button', { name: 'Not now' }).click();
  await expect(popup(page)).toHaveCount(0);
  await page.goto('/owner/menu');                             // same opening: not again
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
  await expect(popup(page)).toHaveCount(0);

  await freshOpen(page);                                      // next opening
  await expect(popup(page)).toBeVisible();
  expect(await page.evaluate(() => window.__asked)).toBe(0);  // the phone's own question waits for the tap
  await page.evaluate(() => window.__setAnswer('granted'));
  await popup(page).getByRole('button', { name: 'Allow notifications' }).click();
  await expect(popup(page)).toHaveCount(0);
  await expect.poll(() => signedUp(c)).toBe(1);
});

test('away for a while counts as opening the app again', async ({ page }) => {
  await page.clock.install();
  const c = await seedCafe();
  await page.addInitScript(fakePhone, { permission: 'denied' });
  await signIn(page, c.cafe.email);
  await freshOpen(page);
  await popup(page).getByRole('button', { name: 'Not now' }).click();
  const setVisible = (v) => page.evaluate((state) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
    document.dispatchEvent(new Event('visibilitychange'));
  }, v);
  await setVisible('hidden'); await page.clock.runFor(60 * 1000); await setVisible('visible');
  await expect(popup(page)).toHaveCount(0);
  await setVisible('hidden'); await page.clock.runFor(6 * 60 * 1000); await setVisible('visible');
  await expect(popup(page)).toBeVisible();
});

test('blocked: every opening shows how to turn notifications on; doing it closes the pop-up', async ({ page }) => {
  const c = await seedCafe();
  await page.addInitScript(fakePhone, { permission: 'denied' });
  await signIn(page, c.cafe.email);
  await freshOpen(page);
  await expect(popup(page)).toContainText('Notifications');
  await expect(popup(page).getByRole('listitem')).toHaveCount(3);
  await expect(popup(page).getByRole('button', { name: 'Allow notifications' })).toHaveCount(0);
  await page.screenshot({ path: `test-results/alert-popup-${page.viewportSize().width}.png` });
  await page.evaluate(() => { window.__setPerm('granted'); document.dispatchEvent(new Event('visibilitychange')); });
  await expect(popup(page)).toHaveCount(0);
  await expect.poll(() => signedUp(c)).toBe(1);
});

test('already allowed: any screen connects the phone; logging out stops it', async ({ page }) => {
  const c = await seedCafe();
  await page.addInitScript(fakePhone, { permission: 'granted' });
  await signIn(page, c.cafe.email);
  const box = await openAlerts(page);
  await expect(box).toContainText('Working. This phone rings even when it is locked');
  await expect(box.getByRole('switch')).toHaveCount(0);
  await expect(box.getByRole('button', { name: 'Send test alert' })).toBeVisible();
  expect(await signedUp(c)).toBe(1);
  await page.evaluate(() => window.dispatchEvent(new Event('auth:logout')));
  await expect.poll(() => page.evaluate(() => window.__dropped === true)).toBe(true);
});

test('blocked by the phone: says so; allowing it in the phone settings connects it', async ({ page }) => {
  const c = await seedCafe();
  await page.addInitScript(fakePhone, { permission: 'denied' });
  await signIn(page, c.cafe.email);
  const box = await openAlerts(page);
  await expect(box).toContainText('Blocked by this phone');
  expect(await signedUp(c)).toBe(0);
  await page.evaluate(() => { window.__setPerm('granted'); document.dispatchEvent(new Event('visibilitychange')); });
  await expect(box).toContainText('Working.');
  expect(await signedUp(c)).toBe(1);
});

test('never says working when the server did not sign the phone up', async ({ page }) => {
  const c = await seedCafe();
  await page.addInitScript(fakePhone, { permission: 'granted' });
  await page.route('**/push/subscribe', (r) => r.fulfill({ status: 500, contentType: 'application/json', body: '{"success":false}' }));
  await signIn(page, c.cafe.email);
  const box = await openAlerts(page);
  await expect(box).toContainText('could not connect for alerts');
  await expect(box.getByRole('button', { name: 'Send test alert' })).toHaveCount(0);
});

test('installed app: asks on the login screen, before anyone logs in', async ({ page }) => {
  await page.addInitScript(fakePhone, { permission: 'default', answer: 'default' });
  await page.addInitScript(() => { Object.defineProperty(navigator, 'standalone', { get: () => true }); sessionStorage.setItem('e2e_ask_alerts', '1'); sessionStorage.removeItem('dv_alerts_seen'); });
  await page.goto('/owner/login');
  await expect(popup(page)).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.__asked)).toBe(1);
});
