// New-order alerts: the new tunes all play, "keep ringing" repeats until the
// screen is touched, and the Orders screen asks once to let the phone ring.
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

test('Orders asks once to let the phone ring; "not now" is remembered', async ({ page }) => {
  const c = await seedCafe();
  await page.addInitScript(() => {
    // The test browser has no push service: pretend it can ask
    window.PushManager = window.PushManager || function PushManager() {};
    Object.defineProperty(Notification, 'permission', { get: () => 'default' });
  });
  await signIn(page, c.cafe.email);
  await page.goto('/owner/orders');
  const prompt = page.getByTestId('phone-alert-prompt');
  await expect(prompt).toContainText('ring for new orders, even when it is locked');
  await prompt.getByRole('button', { name: 'Not now' }).click();
  await expect(prompt).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Orders' })).toBeVisible();
  await expect(page.getByTestId('phone-alert-prompt')).toHaveCount(0);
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
const fakePhone = (permission) => {
  window.__key = null;
  let perm = permission; let sub = null;
  const bytes = (n) => btoa(String.fromCharCode(...Array.from({ length: n }, (_, i) => i + 1))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
  window.PushManager = window.PushManager || function PushManager() {};
  Object.defineProperty(Notification, 'permission', { get: () => perm });
  const pushManager = {
    getSubscription: async () => sub,
    subscribe: async ({ applicationServerKey }) => {
      window.__key = applicationServerKey.length; perm = 'granted';
      const endpoint = `https://push.invalid/${Math.random().toString(36).slice(2)}`;
      const json = { endpoint, keys: { p256dh: bytes(65), auth: bytes(16) } };
      sub = { endpoint, toJSON: () => json, unsubscribe: async () => { sub = null; return true; } };
      return sub;
    },
  };
  Object.defineProperty(navigator.serviceWorker, 'ready', { get: () => Promise.resolve({ pushManager }) });
};
const signedUp = async (c) => (await q('SELECT COUNT(*)::int AS n FROM push_subscriptions WHERE cafe_id = $1', [c.cafe.id]))[0].n;

test('Turn on signs this phone up with the server', async ({ page }) => {
  const c = await seedCafe();
  await page.addInitScript(fakePhone, 'default');
  await signIn(page, c.cafe.email);
  await page.goto('/owner/orders');
  await page.getByTestId('phone-alert-prompt').getByRole('button', { name: 'Turn on' }).click();
  await expect(page.getByText('This phone will now ring for new orders')).toBeVisible();
  expect(await page.evaluate(() => window.__key)).toBe(65);   // a real alert key
  expect(await signedUp(c)).toBe(1);
});

test('notifications allowed earlier: Orders signs the phone up; off stays off', async ({ page }) => {
  const c = await seedCafe();
  await page.addInitScript(fakePhone, 'granted');
  await signIn(page, c.cafe.email);
  await page.goto('/owner/orders');
  await expect.poll(() => signedUp(c)).toBe(1);

  await page.goto('/owner/profile');
  await page.getByRole('button', { name: 'Appearance', exact: true }).or(page.getByRole('tab', { name: 'Appearance' })).first().click();
  const sw = page.getByRole('switch', { name: 'Phone alerts for new orders' });
  await expect(sw).toHaveAttribute('aria-checked', 'true');
  await sw.click();
  await expect(sw).toHaveAttribute('aria-checked', 'false');
  await page.reload();
  await page.getByRole('button', { name: 'Appearance', exact: true }).or(page.getByRole('tab', { name: 'Appearance' })).first().click();
  await expect(sw).toHaveAttribute('aria-checked', 'false');
});

test('the switch is not on when the server did not sign the phone up', async ({ page }) => {
  const c = await seedCafe();
  await page.addInitScript(fakePhone, 'granted');
  await page.route('**/push/subscribe', (r) => r.fulfill({ status: 500, contentType: 'application/json', body: '{"success":false}' }));
  await signIn(page, c.cafe.email);
  await page.goto('/owner/profile');
  await page.getByRole('button', { name: 'Appearance', exact: true }).or(page.getByRole('tab', { name: 'Appearance' })).first().click();
  await expect(page.getByRole('switch', { name: 'Phone alerts for new orders' })).toHaveAttribute('aria-checked', 'false');
});
