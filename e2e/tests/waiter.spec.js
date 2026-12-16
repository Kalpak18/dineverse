// A waiter with their own login, on a phone during service.
const { test, expect } = require('../fixtures');
const { seedCafe, signIn, login, api, placeOrder, advance, q } = require('../support');

test('waiter account: floor actions only — no whole-order cancel, no payments, no other pages', async ({ page }) => {
  const c = await seedCafe({ staff: ['waiter'] });
  const ws = await login(c.staff.waiter.email);
  const { order } = await placeOrder(c.slug, [c.item['Paneer Tikka'].id], { table_token: c.tables['1'].qr_token });
  expect((await api('PATCH', `/orders/${order.id}/status`, { token: ws.token, body: { status: 'cancelled' } })).status).toBe(403);
  expect((await api('PATCH', `/orders/${order.id}/status`, { token: ws.token, body: { status: 'paid' } })).status).toBe(403);
  expect((await api('POST', `/orders/${order.id}/payment`, { token: ws.token, body: { mode: 'cash' } })).status).toBe(403);
  expect((await api('GET', '/orders/stats', { token: ws.token })).status).toBe(403);
  expect((await q('SELECT status FROM orders WHERE id = $1', [order.id]))[0].status).toBe('pending');

  await signIn(page, c.staff.waiter.email);
  for (const p of ['/owner/orders', '/owner/dashboard', '/owner/kitchen', '/owner/shift']) {
    await page.goto(p);
    await expect(page).toHaveURL(/\/owner\/waiter/);
  }
});

test('phone: a rush is one quiet note, food reaching the pass alerts the waiter, buttons are thumb-sized', async ({ page }) => {
  const c = await seedCafe({ staff: ['waiter', 'kitchen'], tables: ['1', '2', '3', '4', '5'] });
  const ks = await login(c.staff.kitchen.email);
  await signIn(page, c.staff.waiter.email);
  await page.goto('/owner/waiter');
  await expect(page.getByText('All clear — no active orders')).toBeVisible();

  const ids = [];
  for (const t of ['1', '2', '3', '4']) {
    ids.push((await placeOrder(c.slug, [c.item['Paneer Tikka'].id, c.item['Cold Coffee'].id], { table_token: c.tables[t].qr_token })).order.id);
  }
  const { order: tk } = await placeOrder(c.slug, [c.item['Cold Coffee'].id], { order_type: 'takeaway', customer_name: 'Ravi' });
  await expect(page.getByText('5 new orders sent to the kitchen')).toBeVisible();
  await expect(page.getByText(/^New order!$/)).toHaveCount(0);

  // The kitchen finishes table 3 while the waiter is looking at the phone
  await advance(ks.token, ids[2], 'ready');
  await expect(page.getByText('Table 3 is ready to serve')).toBeVisible();
  await advance(ks.token, tk.id, 'ready');
  await expect(page.getByText(/Ready to serve: Table 3, TK/)).toBeVisible();

  // Header chips stay on one line each
  for (const chip of [/^\d+ ready$/, /^\d+ in kitchen$/]) {
    expect((await page.getByText(chip).boundingBox()).height).toBeLessThan(30);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  const serveAll = page.getByRole('button', { name: '✅ Mark All Served' });
  expect((await serveAll.boundingBox()).height).toBeGreaterThanOrEqual(44);
  await expect(page.getByRole('button', { name: '✅ Handed over' })).toBeVisible();
  await serveAll.click();
  await expect.poll(async () => (await q('SELECT status FROM orders WHERE id = $1', [ids[2]]))[0].status).toBe('served');

  // Per-dish serving: one dish at the pass
  const [{ id: coffee }] = await q(`SELECT id FROM order_items WHERE order_id = $1 AND item_name = 'Cold Coffee'`, [ids[3]]);
  await advance(ks.token, ids[3], 'confirmed');
  await api('PATCH', `/orders/${ids[3]}/kitchen-mode`, { token: (await login(c.cafe.email)).token, body: { mode: 'individual' } });
  for (const st of ['preparing', 'ready']) await api('PATCH', `/orders/${ids[3]}/items/${coffee}/status`, { token: ks.token, body: { status: st } });
  await expect(page.getByText(/Ready to serve: .*Table 4$|^Table 4 is ready to serve$/)).toBeVisible(); // merges with alerts from the last few seconds
  const serveDish = page.getByRole('button', { name: 'Serve', exact: true });
  expect((await serveDish.boundingBox()).height).toBeGreaterThanOrEqual(40);
  await serveDish.click();
  await expect.poll(async () => (await q('SELECT item_status FROM order_items WHERE id = $1', [coffee]))[0].item_status).toBe('served');
});
