// A manager's day on a laptop: found in a real run-through of the owner side.
const { test, expect } = require('../fixtures');
const { seedCafe, signIn, login, advance, api, placeOrder, q, PASSWORD } = require('../support');

test('dashboard checklist and Open/Closed badge reflect the real café', async ({ page }) => {
  const c = await seedCafe();
  const { token } = await login(c.cafe.email);
  const stats = (await api('GET', '/orders/stats', { token })).body;
  expect(stats).toMatchObject({ total_items: 3, total_tables: 3, cafe_is_open: true });

  expect((await api('POST', '/cafes/toggle-open', { token })).body.is_open).toBe(false);
  await signIn(page, c.cafe.email);
  await page.evaluate((id) => localStorage.removeItem(`dv_ob_done_${id}`), c.cafe.id);
  await page.goto('/owner/dashboard');
  // One open/closed control: the top bar on phones, the sidebar on laptops
  await expect(page.getByRole('switch', { name: 'Café open for orders' }).locator('visible=true').first()).toHaveAttribute('aria-checked', 'false');
  await expect(page.getByText(/^2 of \d done$/)).toBeVisible(); // menu + tables done; logo, open and bill details left
});

test('tables labelled "2" show as occupied while that table has an open order', async ({ page }) => {
  const c = await seedCafe();
  const { token } = await login(c.cafe.email);
  const { order } = await placeOrder(c.slug, [c.item['Cold Coffee'].id], { table_token: c.tables['2'].qr_token });
  expect(order.table_number).toBe('Table 2');
  await placeOrder(c.slug, [c.item['Cold Coffee'].id], { table_number: 'Table 3' }); // typed, no QR

  const live = (await api('GET', '/tables/live', { token })).body;
  const byLabel = Object.fromEntries(live.unassigned.map((t) => [t.label, t.is_occupied]));
  expect(byLabel).toEqual({ 1: false, 2: true, 3: true });

  await signIn(page, c.cafe.email);
  await page.goto('/owner/tables');
  await page.getByRole('button', { name: 'Live View' }).click();
  await expect(page.getByText('2 Occupied')).toBeVisible();
  await expect(page.getByText('1 Available')).toBeVisible();
  await advance(token, order.id, 'served');
  expect((await api('PATCH', `/orders/${order.id}/status`, { token, body: { status: 'paid', payment_mode: 'cash' } })).status).toBe(200);
  await expect.poll(async () => (await api('GET', '/tables/live', { token })).body.occupied_count).toBe(1);
});

test('cash register expects the cash really handed over, including tables that ordered before the shift', async ({ page }) => {
  const c = await seedCafe();
  const { token } = await login(c.cafe.email);
  // Table 1 ordered before the shift opened, pays in cash during it
  const early = (await placeOrder(c.slug, [c.item['Paneer Tikka'].id], { table_token: c.tables['1'].qr_token })).order;
  await q(`UPDATE orders SET created_at = NOW() - INTERVAL '1 hour' WHERE id = $1`, [early.id]);
  expect((await api('POST', '/shifts/open', { token, body: { opening_balance: 500 } })).status).toBeLessThan(300);
  await advance(token, early.id, 'served');
  await api('POST', `/orders/${early.id}/payment`, { token, body: { payment_mode: 'cash', cash_received: 300 } });
  // A ₹120 coffee split ₹60 cash + ₹60 UPI; a UPI-only order adds nothing to the drawer
  const split = (await placeOrder(c.slug, [c.item['Cold Coffee'].id], { table_token: c.tables['2'].qr_token })).order;
  await advance(token, split.id, 'served');
  await api('POST', `/orders/${split.id}/payment`, { token, body: { payment_mode: 'split', payment_splits: [{ mode: 'cash', amount: 60 }, { mode: 'upi', amount: 60 }] } });
  const upi = (await placeOrder(c.slug, [c.item['Cold Coffee'].id], { table_token: c.tables['3'].qr_token })).order;
  await advance(token, upi.id, 'served');
  await api('POST', `/orders/${upi.id}/payment`, { token, body: { payment_mode: 'upi' } });

  // 220 (all in cash) + 60 cash share of the split — dine-in has no app fee
  const cur = (await api('GET', '/shifts/current', { token })).body.shift;
  expect(Number(cur.live_cash)).toBeCloseTo(280, 2);

  await signIn(page, c.cafe.email);
  await page.goto('/owner/shift');
  await expect(page.getByText('Expected in drawer')).toBeVisible();
  await expect(page.getByText('₹780')).toBeVisible();
  await page.getByLabel('Closing Cash (₹)').fill('780.00');
  await page.getByRole('button', { name: /Close Shift/ }).click();
  await expect.poll(async () => (await q(`SELECT status, expected_cash FROM shifts WHERE cafe_id = $1`, [c.cafe.id]))[0])
    .toMatchObject({ status: 'closed', expected_cash: '780.00' });
});

test('laptop sidebar says when more sections are below, and the login form is labelled', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'the phone uses a slide-out menu');
  await page.setViewportSize({ width: 1280, height: 720 });
  const c = await seedCafe();
  await page.goto('/owner/login');
  await page.getByLabel('Email or Phone').fill(c.cafe.email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.keyboard.press('Enter');
  await page.waitForURL(/\/owner\/(dashboard|orders)/);
  await page.goto('/owner/orders');
  const staff = page.locator('aside a[href="/owner/staff"]');
  await expect(staff).not.toBeInViewport();
  const more = page.getByRole('button', { name: 'Scroll to more pages' });
  for (let i = 0; i < 4 && await more.isVisible(); i++) { await more.click(); await page.waitForTimeout(500); }
  await expect(staff).toBeInViewport();
  await expect(more).toBeHidden(); // at the bottom the hint goes away
});
