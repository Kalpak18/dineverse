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

  const serveAll = page.getByRole('button', { name: 'Mark All Served' });
  expect((await serveAll.boundingBox()).height).toBeGreaterThanOrEqual(44);
  await expect(page.getByRole('button', { name: 'Handed over' })).toBeVisible();
  await serveAll.click();
  await expect.poll(async () => (await q('SELECT status FROM orders WHERE id = $1', [ids[2]]))[0].status).toBe('served');
  // Served tables leave the note; it goes once nothing is left at the pass
  await expect(page.getByText(/^TK.* is ready to serve$/)).toBeVisible();
  await expect(page.getByText(/Table 3/)).toHaveCount(0);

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

test('waiter takes an order at the table on the phone, then adds more — no till buttons', async ({ page }, info) => {
  const c = await seedCafe({ staff: ['waiter'] });
  await signIn(page, c.staff.waiter.email);
  await page.goto('/owner/waiter');
  await page.getByRole('button', { name: '＋ Take an order' }).click();
  const pad = page.getByRole('dialog', { name: 'New order' });
  await expect(pad.getByRole('button', { name: 'Dine-in' })).toHaveAttribute('aria-pressed', 'true');
  await pad.getByRole('group', { name: 'Table' }).getByRole('button', { name: 'Table 2' }).click();
  await pad.getByRole('textbox', { name: 'Search menu' }).fill('Paneer');
  await pad.getByRole('button', { name: 'Add Paneer Tikka' }).click();
  await pad.getByRole('button', { name: 'One more Paneer Tikka' }).click();
  await pad.getByRole('textbox', { name: 'Kitchen note' }).fill('Less spicy');
  await expect(pad.getByRole('button', { name: /take payment/ })).toHaveCount(0);
  // readable on the dark waiter screen (it used to inherit white text)
  expect(await pad.getByRole('textbox', { name: 'Search menu' }).evaluate((el) => getComputedStyle(el).color)).not.toBe('rgb(255, 255, 255)');
  if (info.project.name === 'phone') await page.screenshot({ path: test.info().outputPath('pad.png') });
  await pad.getByRole('button', { name: 'Send to kitchen' }).click();
  await expect(pad).toBeHidden();

  const [o] = await q(`SELECT id, table_number, table_verified, source, notes, status FROM orders WHERE cafe_id = $1`, [c.cafe.id]);
  expect(o).toMatchObject({ table_number: 'Table 2', table_verified: true, source: 'staff', notes: 'Less spicy' });
  expect((await q('SELECT quantity FROM order_items WHERE order_id = $1', [o.id]))[0].quantity).toBe(2);
  await expect(page.getByText('TABLE 2')).toBeVisible();
  await expect(page.getByText(/new orders? sent to the kitchen/)).toHaveCount(0); // no echo of my own order

  // The table asks for a drink
  await page.getByRole('button', { name: 'Add items to Table 2' }).click();
  const more = page.getByRole('dialog', { name: 'Add items' });
  await more.getByRole('textbox', { name: 'Search menu' }).fill('Cold Coffee');
  await more.getByRole('button', { name: 'Add Cold Coffee' }).click();
  await more.getByRole('button', { name: 'Send to kitchen' }).click();
  await expect.poll(async () => (await q('SELECT count(*)::int AS n FROM orders WHERE added_to_order_id = $1', [o.id]))[0].n).toBe(1);
  await expect(page.getByText('Added to Table 2 — sent to the kitchen')).toBeVisible();
  await expect(page.getByText(/＋ More items/)).toBeVisible();
  // One card for the table, both rounds inside it
  await expect(page.getByRole('button', { name: 'Add items to Table 2' })).toHaveCount(1);
  // Orders I placed myself raise no "new order" alert or saved notification
  await expect(page.getByText(/New order from/)).toHaveCount(0);
  expect((await q(`SELECT count(*)::int AS n FROM notifications WHERE cafe_id = $1 AND type = 'new_order'`, [c.cafe.id]))[0].n).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  if (info.project.name === 'phone') await page.screenshot({ path: test.info().outputPath('after.png') });
});

test('owner and manager can take an order from the waiter screen too', async ({ page }) => {
  const c = await seedCafe({ staff: ['manager'] });
  for (const who of [c.cafe.email, c.staff.manager.email]) {
    await signIn(page, who);
    await page.goto('/owner/waiter');
    await page.getByRole('button', { name: '＋ Take order' }).click();
    await expect(page.getByRole('dialog', { name: 'New order' })).toBeVisible();
    await page.getByRole('dialog', { name: 'New order' }).getByRole('button', { name: 'Close' }).click();
  }
});

test('waiter accepts a customer\'s waiting order; the customer can no longer cancel it', async ({ page }) => {
  const c = await seedCafe({ staff: ['waiter'] });
  const { order } = await placeOrder(c.slug, [c.item['Paneer Tikka'].id], { table_token: c.tables['2'].qr_token });
  await signIn(page, c.staff.waiter.email);
  await page.goto('/owner/waiter');
  await page.getByRole('button', { name: 'Accept order' }).click();
  await expect.poll(async () => (await q('SELECT status FROM orders WHERE id = $1', [order.id]))[0].status).toBe('confirmed');
  await expect(page.getByRole('button', { name: 'Accept order' })).toHaveCount(0);
  const ws = await login(c.staff.waiter.email);
  expect((await api('PATCH', `/orders/${order.id}/status`, { token: ws.token, body: { status: 'preparing' } })).status).toBe(403);
});

test('manager: no café settings to edit; tables show New order before anyone accepts', async ({ page }) => {
  const c = await seedCafe({ staff: ['manager'] });
  await placeOrder(c.slug, [c.item['Paneer Tikka'].id], { table_token: c.tables['3'].qr_token });
  await signIn(page, c.staff.manager.email);
  await page.goto('/owner/dashboard');
  await expect(page.getByRole('heading').first()).toBeVisible();
  await expect(page.getByRole('link', { name: 'Edit Profile' })).toHaveCount(0);
  await expect(page.getByTestId('setup-gaps')).toHaveCount(0);
  await page.goto('/owner/profile');
  await expect(page.getByTestId('profile-readonly')).toBeVisible();
  await expect(page.getByRole('button', { name: /save/i })).toHaveCount(0);
  await page.goto('/owner/orders');
  await page.getByRole('button', { name: /tables/i }).first().click();
  await expect(page.getByRole('button', { name: /^Table 3 — / })).toContainText('New order');
});
