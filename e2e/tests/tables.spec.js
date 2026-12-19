// Dine-in, table first (the counter's main job): tap a free table → order;
// tap a busy table → add items or settle the whole table's bill.
const { test, expect } = require('../fixtures');
const { seedCafe, signIn, login, advance, q } = require('../support');

test('counter bills dine-in table first: start, add a round, settle the whole table', async ({ page }, info) => {
  if (info.project.name === 'desktop') await page.setViewportSize({ width: 1180, height: 820 }); // counter tablet
  await page.addInitScript(() => { window.print = () => {}; });
  const c = await seedCafe();
  const { token } = await login(c.cafe.email);
  await signIn(page, c.cafe.email);
  await page.goto('/owner/orders');
  await page.getByRole('button', { name: /^Tables/ }).click();

  // Free table → its order, no type or table to choose
  await page.getByRole('button', { name: 'Table 2 — free' }).click();
  const pad = page.getByRole('dialog', { name: 'New order' });
  await expect(pad.getByRole('heading', { name: 'New order · Table 2' })).toBeVisible();
  await expect(pad.getByRole('button', { name: 'Takeaway' })).toHaveCount(0);
  await pad.getByRole('button', { name: 'Add Paneer Tikka' }).click();   // a tile: one tap adds
  await pad.getByRole('button', { name: 'Add Paneer Tikka' }).click();
  await expect(pad.getByRole('list', { name: 'Order lines' })).toContainText('Paneer Tikka');
  await pad.getByRole('button', { name: 'Place order' }).click();
  await expect(pad).toHaveCount(0);
  const [first] = await q(`SELECT id, table_number, order_type, status FROM orders WHERE cafe_id = $1`, [c.cafe.id]);
  expect(first).toMatchObject({ table_number: 'Table 2', order_type: 'dine-in', status: 'confirmed' });
  await expect(page.getByRole('button', { name: 'Table 2 — ₹440.00 due' })).toBeVisible();

  // Busy table → Add items (a new KOT on the same table)
  await page.getByRole('button', { name: /^Table 2 — / }).click();
  let sheet = page.getByRole('dialog', { name: 'Table 2' });
  await expect(sheet.getByRole('list', { name: 'Table items' })).toContainText('2× Paneer Tikka');
  await sheet.getByRole('button', { name: 'Add items' }).click();
  const more = page.getByRole('dialog', { name: 'Add items' });
  await more.getByRole('button', { name: 'Add Cold Coffee' }).click();
  await more.getByRole('button', { name: 'Send to kitchen' }).click();
  await expect(more).toHaveCount(0);
  await expect.poll(async () => (await q('SELECT count(*)::int AS n FROM orders WHERE added_to_order_id = $1', [first.id]))[0].n).toBe(1);
  await expect(page.getByRole('button', { name: 'Table 2 — ₹560.00 due' })).toBeVisible();

  // Food served → settle the whole table in one go
  for (const { id } of await q('SELECT id FROM orders WHERE cafe_id = $1', [c.cafe.id])) await advance(token, id, 'served');
  await page.getByRole('button', { name: /^Table 2 — / }).click();
  sheet = page.getByRole('dialog', { name: 'Table 2' });
  await expect(sheet.getByRole('list', { name: 'Table items' })).toContainText('1× Cold Coffee');
  await sheet.getByRole('button', { name: 'Settle bill' }).click();
  await expect(page.getByText('Collect Payment').first()).toBeVisible();
  await page.getByRole('button', { name: 'Exact ₹560.00' }).click();
  await page.getByRole('button', { name: /Mark Paid/ }).click();
  await expect(page.getByRole('heading', { name: 'Payment Collected!' })).toBeVisible();
  await expect.poll(async () => (await q(`SELECT array_agg(status ORDER BY created_at) AS s FROM orders WHERE cafe_id = $1`, [c.cafe.id]))[0].s)
    .toEqual(['paid', 'paid']);
  await page.getByRole('button', { name: 'Done (Skip Print)' }).click();
  await expect(page.getByRole('button', { name: 'Table 2 — free' })).toBeVisible();

  // The counter keeps the Tables tab after a reload
  await page.reload();
  await expect(page.getByRole('button', { name: 'Table 2 — free' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('new order pad starts on dine-in with one-tap tables, and remembers takeaway', async ({ page }) => {
  const c = await seedCafe();
  await signIn(page, c.cafe.email);
  await page.goto('/owner/orders');
  await page.getByRole('button', { name: '＋ New order' }).click();
  let pad = page.getByRole('dialog', { name: 'New order' });
  await expect(pad.getByRole('button', { name: 'Dine-in' })).toHaveAttribute('aria-pressed', 'true');
  const tables = pad.getByRole('group', { name: 'Table' });
  await tables.getByRole('button', { name: 'Table 3' }).click();
  await expect(tables.getByRole('button', { name: 'Table 3' })).toHaveAttribute('aria-pressed', 'true');
  await pad.getByRole('button', { name: 'Takeaway' }).click();
  await expect(pad.getByRole('group', { name: 'Table' })).toHaveCount(0);
  await pad.getByRole('button', { name: 'Close' }).click();

  await page.getByRole('button', { name: '＋ New order' }).click();
  pad = page.getByRole('dialog', { name: 'New order' });
  await expect(pad.getByRole('button', { name: 'Takeaway' })).toHaveAttribute('aria-pressed', 'true');
});

test('quick cash notes fit on one row on a counter tablet', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'tablet size');
  await page.setViewportSize({ width: 1180, height: 820 });
  const c = await seedCafe();
  const { token } = await login(c.cafe.email);
  const { body } = await require('../support').api('POST', '/orders/staff', { token, body: { order_type: 'dine-in', table_id: c.tables['1'].id,
    items: [{ menu_item_id: c.item['Chicken Biryani'].id, quantity: 2 }, { menu_item_id: c.item['Cold Coffee'].id, quantity: 1 }] } });
  await advance(token, body.order.id, 'served');
  await signIn(page, c.cafe.email);
  await page.goto('/owner/orders');
  await page.getByRole('button', { name: /^Bills/ }).click();
  await page.getByRole('button', { name: 'Collect Payment' }).first().click();
  const notes = page.getByRole('group', { name: 'Quick cash amounts' }).getByRole('button');
  const boxes = await notes.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().top));
  expect(new Set(boxes.map((t) => Math.round(t))).size).toBe(1);   // one row
  await expect(notes.last()).toBeInViewport();
});
