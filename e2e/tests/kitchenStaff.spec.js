// Kitchen staff with their own login, on a tablet and a bar phone.
const { test, expect } = require('../fixtures');
const { seedCafe, signIn, login, api, placeOrder, q } = require('../support');

test('kitchen account: only the kitchen, no whole-order cancel, dish cancel with a reason', async ({ page }) => {
  const c = await seedCafe({ staff: ['kitchen'] });
  const ks = await login(c.staff.kitchen.email);
  const { order } = await placeOrder(c.slug, [c.item['Paneer Tikka'].id, c.item['Cold Coffee'].id], { table_token: c.tables['1'].qr_token });

  const r = await api('PATCH', `/orders/${order.id}/status`, { token: ks.token, body: { status: 'cancelled' } });
  expect(r.status).toBe(403);
  expect((await q('SELECT status FROM orders WHERE id = $1', [order.id]))[0].status).toBe('pending');
  expect((await api('PATCH', `/orders/${order.id}/status`, { token: ks.token, body: { status: 'confirmed' } })).status).toBe(200);

  await signIn(page, c.staff.kitchen.email);
  for (const p of ['/owner/orders', '/owner/dashboard', '/owner/staff']) {
    await page.goto(p);
    await expect(page).toHaveURL(/\/owner\/kitchen/);
  }
  await page.getByRole('group', { name: 'Kitchen view' }).getByText('Orders', { exact: true }).click();
  const x = page.getByRole('button', { name: 'Cancel Cold Coffee' });
  const box = await x.boundingBox();
  expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(36); // finger-sized on a tablet
  await x.click();
  await page.getByRole('textbox').last().fill('Machine down');
  await expect(page.getByRole('button', { name: 'Cancel Item' })).toBeDisabled();   // must answer first
  await page.getByRole('button', { name: 'No, not made' }).click();
  await page.getByRole('button', { name: 'Cancel Item' }).click();
  await expect.poll(async () => (await q(`SELECT item_status, cancel_food_made FROM order_items WHERE order_id = $1 AND item_name = 'Cold Coffee'`, [order.id]))[0])
    .toEqual({ item_status: 'cancelled', cancel_food_made: false });
});

test('a rush shows one "new orders" note, not a stack over the toolbar; tablet sidebar stays slim', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'tablet layout');
  await page.setViewportSize({ width: 1180, height: 820 });
  const c = await seedCafe({ staff: ['kitchen'], tables: ['1', '2', '3', '4', '5'] });
  await signIn(page, c.staff.kitchen.email);
  await page.evaluate(() => localStorage.removeItem('dv_sidebar_collapsed'));
  await page.goto('/owner/kitchen');
  await expect(page.getByRole('heading', { name: 'Kitchen', level: 1 })).toBeVisible();
  // icons-only rail (it animates in, so wait for it to settle)
  await expect.poll(async () => (await page.locator('aside').first().boundingBox()).width).toBeLessThan(140);
  await expect(page.locator('aside').getByText('Kitchen', { exact: true })).toHaveCount(0);
  for (const t of ['1', '2', '3', '4', '5']) await placeOrder(c.slug, [c.item['Cold Coffee'].id], { table_token: c.tables[t].qr_token });
  await expect(page.getByText('5 new orders')).toBeVisible();
  await expect(page.getByText(/^New order!$/)).toHaveCount(0);
  await expect(page.getByRole('group', { name: 'Kitchen view' })).toBeInViewport();
});

test('bar phone: Bar station shows only drinks and a tap ticks the drink', async ({ page }) => {
  const c = await seedCafe({ staff: ['kitchen'] });
  const { order } = await placeOrder(c.slug, [c.item['Chicken Biryani'].id, c.item['Cold Coffee'].id], { table_token: c.tables['2'].qr_token });
  await signIn(page, c.staff.kitchen.email);
  await page.goto('/owner/kitchen');
  await page.getByRole('combobox', { name: 'Kitchen station' }).selectOption({ label: 'Bar' });
  await page.getByRole('group', { name: 'Kitchen view' }).getByText('Lanes', { exact: true }).click();
  // ticket rows are list buttons with a tick box; the summary chips at the top are not
  await expect(page.locator('li > button').filter({ hasText: 'Chicken Biryani' }).filter({ visible: true }).first()).toBeDisabled();
  const coffee = page.locator('li > button[aria-pressed]').filter({ hasText: 'Cold Coffee' }).filter({ visible: true }).first();
  await expect(coffee).toHaveAttribute('aria-pressed', 'false');
  await coffee.click();
  await expect.poll(async () => (await q(`SELECT item_status FROM order_items WHERE order_id = $1 AND item_name = 'Cold Coffee'`, [order.id]))[0].item_status)
    .not.toBe('pending');
  expect((await q(`SELECT item_status FROM order_items WHERE order_id = $1 AND item_name = 'Chicken Biryani'`, [order.id]))[0].item_status).toBe('pending');
});
