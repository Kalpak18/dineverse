// Offline billing: the internet drops mid-service. The counter keeps taking
// orders, adding rounds and settling tables; everything lands on the server
// once the connection is back — once, at the price on the printed bill.
const { test, expect } = require('../fixtures');
const { seedCafe, signIn, login, api, q } = require('../support');

test('counter keeps billing with no internet, then syncs everything exactly once', async ({ page, context }, info) => {
  if (info.project.name === 'desktop') await page.setViewportSize({ width: 1180, height: 820 }); // counter tablet
  await page.addInitScript(() => { window.print = () => {}; });
  const c = await seedCafe();
  const { token } = await login(c.cafe.email);
  // Table 1 was already eating before the outage
  const before = (await api('POST', '/orders/staff', { token, body: { order_type: 'dine-in', table_id: c.tables['1'].id,
    items: [{ menu_item_id: c.item['Chicken Biryani'].id, quantity: 1 }] } })).body.order;

  await signIn(page, c.cafe.email);
  await page.goto('/owner/orders');
  await page.getByRole('button', { name: /^Tables/ }).click();
  await expect(page.getByRole('button', { name: /^Table 1 — / })).toBeVisible();
  await page.waitForTimeout(500); // menu + tables copies saved

  // ── Internet down
  await context.setOffline(true);

  // New table: order saved on this device, KOT comes up to print
  await page.getByRole('button', { name: 'Table 2 — free' }).click();
  const pad = page.getByRole('dialog', { name: 'New order' });
  await pad.getByRole('button', { name: 'Add Paneer Tikka' }).click();
  await pad.getByRole('button', { name: 'Add Paneer Tikka' }).click();
  await pad.getByRole('button', { name: 'Place order' }).click();
  await expect(page.getByText(/order saved on this device/)).toBeVisible({ timeout: 10000 });
  const kot = page.getByRole('dialog', { name: 'KOT preview' });
  await expect(kot).toBeVisible();
  await expect(kot.frameLocator('iframe').locator('body')).toContainText('Paneer Tikka');
  await kot.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByRole('button', { name: 'Table 2 — ₹440.00 due' })).toBeVisible();
  await expect(page.getByRole('status', { name: 'Offline sync' })).toContainText('1 change saved on this device');

  // Table 1 asks for a coffee: a round on the server order, kept offline
  await page.getByRole('button', { name: /^Table 1 — / }).click();
  await page.getByRole('dialog', { name: 'Table 1' }).getByRole('button', { name: 'Add items' }).click();
  const more = page.getByRole('dialog', { name: 'Add items' });
  await more.getByRole('button', { name: 'Add Cold Coffee' }).click();
  await more.getByRole('button', { name: 'Send to kitchen' }).click();
  await expect(page.getByText(/round saved on this device/)).toBeVisible({ timeout: 10000 });
  await page.getByRole('dialog', { name: 'KOT preview' }).getByRole('button', { name: 'Close' }).click();
  await expect(page.getByRole('button', { name: 'Table 1 — ₹400.00 due' })).toBeVisible();

  // Both tables settle and leave
  for (const [t, amount] of [['Table 2', '₹440.00'], ['Table 1', '₹400.00']]) {
    await page.getByRole('button', { name: `${t} — ${amount} due` }).click();
    await page.getByRole('dialog', { name: t }).getByRole('button', { name: 'Settle bill' }).click();
    await page.getByRole('button', { name: /Mark Paid/ }).click();
    await expect(page.getByRole('heading', { name: 'Payment Collected!' })).toBeVisible();
    await page.getByRole('button', { name: 'Done (Skip Print)' }).click();
  }
  await expect(page.getByRole('button', { name: 'Table 2 — free' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Table 1 — free' })).toBeVisible();
  // Nothing reached the server yet
  expect((await q('SELECT count(*)::int AS n FROM orders WHERE cafe_id = $1', [c.cafe.id]))[0].n).toBe(1);

  // ── Internet back: everything syncs, in order, once
  await context.setOffline(false);
  await expect(page.getByText(/offline changes? synced/)).toBeVisible({ timeout: 30000 });
  await expect(page.getByRole('status', { name: 'Offline sync' })).toHaveCount(0);
  const rows = await q(`SELECT table_number, status, final_amount::float AS total, amount_paid::float AS paid, added_to_order_id, discount_amount::float AS disc
                          FROM orders WHERE cafe_id = $1 ORDER BY created_at`, [c.cafe.id]);
  expect(rows).toHaveLength(3);
  expect(rows[0]).toMatchObject({ table_number: 'Table 1', status: 'paid', total: 280, paid: 280 });
  const t2 = rows.find((r) => r.table_number === 'Table 2');
  expect(t2).toMatchObject({ status: 'paid', total: 440, paid: 440, disc: 0 });   // the printed price
  const round = rows.find((r) => r.added_to_order_id === before.id);
  expect(round).toMatchObject({ table_number: 'Table 1', status: 'paid', total: 120, paid: 120 });
  await expect(page.getByRole('button', { name: 'Table 2 — free' })).toBeVisible();

  // A second sync (another tab, a retry) never makes duplicates
  await page.reload();
  await page.waitForTimeout(1500);
  expect((await q('SELECT count(*)::int AS n FROM orders WHERE cafe_id = $1', [c.cafe.id]))[0].n).toBe(3);
});

test('a waiter orders with no internet; it syncs from the waiter screen', async ({ page, context }) => {
  await page.addInitScript(() => { window.print = () => {}; });
  const c = await seedCafe({ staff: ['waiter'] });
  await signIn(page, c.staff.waiter.email);
  await page.goto('/owner/waiter');
  await expect(page.getByRole('button', { name: /Take (an )?order/ }).first()).toBeVisible();
  await page.waitForTimeout(500);

  await context.setOffline(true);
  await page.getByRole('button', { name: /Take (an )?order/ }).first().click();
  const pad = page.getByRole('dialog', { name: 'New order' });
  await expect(pad.getByRole('group', { name: 'Table' }).getByRole('button', { name: 'Table 3' })).toBeVisible();
  await pad.getByRole('group', { name: 'Table' }).getByRole('button', { name: 'Table 3' }).click();
  await pad.getByRole('button', { name: 'Add Cold Coffee' }).click();
  await pad.getByRole('button', { name: 'Send to kitchen' }).click();
  const kot = page.getByRole('dialog', { name: 'KOT preview' });
  await expect(kot).toBeVisible({ timeout: 10000 });
  await kot.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByText('TABLE 3')).toBeVisible();
  expect((await q('SELECT count(*)::int AS n FROM orders WHERE cafe_id = $1', [c.cafe.id]))[0].n).toBe(0);

  await context.setOffline(false);
  await expect.poll(async () => (await q(`SELECT table_number, status FROM orders WHERE cafe_id = $1`, [c.cafe.id])), { timeout: 30000 })
    .toEqual([{ table_number: 'Table 3', status: 'confirmed' }]);
  await expect(page.getByRole('button', { name: 'Add items to Table 3' })).toHaveCount(1); // no leftover copy
});
