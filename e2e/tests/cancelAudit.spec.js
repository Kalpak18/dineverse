// Cancels can't hide sales quietly: the owner sees who cancelled what on the
// order, a cashier is stopped once food was served, and the admin sees a
// cancellations report per café.
const { test, expect } = require('../fixtures');
const { seedCafe, signIn, login, api, placeOrder, q, adminToken, advance } = require('../support');

test('the owner sees who took a dish off the bill, in the order\'s activity', async ({ page }) => {
  const c = await seedCafe({ staff: ['kitchen'] });
  const owner = await login(c.cafe.email);
  const ks = await login(c.staff.kitchen.email);
  const { order } = await placeOrder(c.slug, [c.item['Paneer Tikka'].id, c.item['Cold Coffee'].id], { table_token: c.tables['1'].qr_token });
  await advance(owner.token, order.id, 'preparing');
  const [line] = await q(`SELECT oi.id FROM order_items oi WHERE oi.order_id = $1 AND oi.item_name = 'Cold Coffee'`, [order.id]);
  const r = await api('PATCH', `/orders/${order.id}/items/${line.id}/cancel`, { token: ks.token, body: { reason: 'Machine down', food_made: false } });
  expect(r.status).toBe(200);

  await signIn(page, c.cafe.email);
  await page.goto('/owner/orders');
  await page.getByText('View details').first().click();
  await page.locator('summary', { hasText: 'Who did what' }).click();
  const log = page.getByTestId('order-activity');
  await expect(log).toContainText('Accepted');
  await expect(log).toContainText('Dish cancelled');
  await expect(log).toContainText('1 x Cold Coffee: Machine down');
  await expect(log).toContainText(/kitchen/i);
});

test('a cashier cannot cancel an order whose food was served; the manager can, and the fee stays', async () => {
  const c = await seedCafe({ staff: ['cashier', 'manager'] });
  const owner = await login(c.cafe.email);
  const cashier = await login(c.staff.cashier.email);
  const manager = await login(c.staff.manager.email);
  const { order } = await placeOrder(c.slug, [c.item['Paneer Tikka'].id], { table_token: c.tables['1'].qr_token });
  await advance(owner.token, order.id, 'served');
  await q('UPDATE orders SET platform_fee = 8 WHERE id = $1', [order.id]);
  for (const st of ['ready', 'preparing']) {
    expect((await api('PATCH', `/orders/${order.id}/status`, { token: owner.token, body: { status: st } })).status).toBe(200);
  }
  const no = await api('PATCH', `/orders/${order.id}/status`, { token: cashier.token, body: { status: 'cancelled', cancellation_reason: 'Wrong order' } });
  expect(no.status).toBe(403);
  const yes = await api('PATCH', `/orders/${order.id}/status`, { token: manager.token, body: { status: 'cancelled', cancellation_reason: 'Complaint' } });
  expect(yes.status).toBe(200);
  const [o] = await q('SELECT commission_amount::float AS fee, commission_status, cancel_after_served FROM orders WHERE id = $1', [order.id]);
  expect(o).toEqual({ fee: 8, commission_status: 'cash_due', cancel_after_served: true });
});

test('admin: the cancellations page lists the café and flags a cancel after serving', async ({ page }) => {
  const c = await seedCafe({ staff: ['manager'] });
  const owner = await login(c.cafe.email);
  const manager = await login(c.staff.manager.email);
  const { order } = await placeOrder(c.slug, [c.item['Paneer Tikka'].id], { table_token: c.tables['1'].qr_token });
  await advance(owner.token, order.id, 'served');
  for (const st of ['ready', 'preparing']) await api('PATCH', `/orders/${order.id}/status`, { token: owner.token, body: { status: st } });
  await api('PATCH', `/orders/${order.id}/status`, { token: manager.token, body: { status: 'cancelled', cancellation_reason: 'Complaint' } });

  const [dev] = await q(
    `INSERT INTO developers (name, email, password_hash) VALUES ('E2E Admin', $1, 'x') RETURNING id`,
    [`admin-${Date.now()}-${Math.random()}@t.com`]);
  await page.goto('/admin/login');
  await page.evaluate((t) => localStorage.setItem('dineverse_admin_token', t), adminToken(dev.id));
  await page.goto('/admin/cancellations');
  await expect(page.getByRole('heading', { name: 'Cancellations' })).toBeVisible();
  const card = page.locator(`details[data-cafe="${c.slug}"]`);
  await expect(card).toContainText('1 cancelled after the food was served');
  await expect(card.getByLabel('Flagged')).toBeVisible();
  await card.locator('summary').click();
  await expect(card).toContainText(/manager \(manager\) · 1/);
});
