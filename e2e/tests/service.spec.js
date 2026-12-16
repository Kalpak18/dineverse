// Found running a lunch service on phones: the counter must stay usable
// while orders pour in, and the cook's first tap must count.
const { test, expect } = require('../fixtures');
const { seedCafe, signIn, login, placeOrder, advance, q } = require('../support');

test("kitchen: the cook's very first tap counts (sound reminder doesn't shift the screen)", async ({ page }) => {
  const c = await seedCafe({ staff: ['kitchen'] });
  const { order } = await placeOrder(c.slug, [c.item['Paneer Tikka'].id], { table_token: c.tables['1'].qr_token, customer_name: 'Asha' });
  const { token } = await login(c.cafe.email);
  await advance(token, order.id, 'confirmed');
  await signIn(page, c.staff.kitchen.email);
  await page.goto('/owner/kitchen');
  await page.getByRole('button', { name: /Start Preparing/ }).first().click(); // first interaction on the page
  await expect.poll(async () => (await q('SELECT status FROM orders WHERE id = $1', [order.id]))[0].status).toBe('preparing');
  // single dishes are real buttons
  await page.getByRole('button', { name: /Paneer Tikka: mark/ }).first().click();
  await expect.poll(async () => (await q('SELECT item_status FROM order_items WHERE order_id = $1', [order.id]))[0].item_status).not.toBe('pending');
});

test('counter: one pop-up per new order, it clears itself, none on the Orders screen', async ({ page }) => {
  const c = await seedCafe();
  await signIn(page, c.cafe.email);
  await page.goto('/owner/dashboard');
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
  await page.waitForTimeout(1500); // live connection up
  await placeOrder(c.slug, [c.item['Paneer Tikka'].id], { table_token: c.tables['1'].qr_token, customer_name: 'Asha' });
  await placeOrder(c.slug, [c.item['Cold Coffee'].id], { table_token: c.tables['2'].qr_token, customer_name: 'Ravi' });
  const popups = page.getByText(/^New order from (Asha|Ravi)$/).filter({ visible: true });
  await expect(popups).toHaveCount(2);                       // not 4 (each order used to pop up twice)
  await expect(page.getByText('Table Table').filter({ visible: true })).toHaveCount(0);
  await expect(popups).toHaveCount(0, { timeout: 16000 });   // gone after ~12s, still in the bell
  await page.getByRole('button', { name: 'Notifications' }).first().click();
  await expect(page.getByText('New order from Asha').first()).toBeVisible();

  await page.goto('/owner/orders');
  await page.waitForTimeout(1500);
  await placeOrder(c.slug, [c.item['Cold Coffee'].id], { table_token: c.tables['3'].qr_token, customer_name: 'Meera' });
  await expect(page.getByText(/Meera/).first()).toBeVisible();   // the order card shows up…
  await page.waitForTimeout(1000);
  await expect(page.getByText(/^New order from Meera$/).filter({ visible: true })).toHaveCount(0); // …without a pop-up on top
});

test('payment receipt lists tax so the lines add up to the total', async ({ page }) => {
  const c = await seedCafe();
  const { token } = await login(c.cafe.email);
  const { order } = await placeOrder(c.slug, [c.item['Cold Coffee'].id], { order_type: 'takeaway', table_number: undefined });
  await advance(token, order.id, 'ready');
  await page.addInitScript(() => { window.print = () => {}; });
  await signIn(page, c.cafe.email);
  await page.goto('/owner/orders');
  await page.getByRole('button', { name: /^Bills/ }).click();
  await page.getByRole('button', { name: '💵 Collect Payment' }).click();
  await page.getByRole('button', { name: 'Mark Paid' }).click();
  await expect(page.getByRole('heading', { name: 'Payment Collected!' })).toBeVisible();
  await expect(page.getByText(/^Tax/).last()).toBeVisible();
});
