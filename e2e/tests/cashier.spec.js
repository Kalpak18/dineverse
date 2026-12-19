// A cashier with their own login at the counter (tablet or phone): one shift
// from opening the drawer to closing it.
const { test, expect } = require('../fixtures');
const { seedCafe, signIn, login, api, placeOrder, advance, q } = require('../support');

test('cashier shift: pay-first cash counts in the drawer, UPI claim on Bills, close shows the result', async ({ page }, info) => {
  if (info.project.name === 'desktop') await page.setViewportSize({ width: 1180, height: 820 }); // counter tablet
  await page.addInitScript(() => { window.print = () => {}; });
  const c = await seedCafe({ staff: ['cashier', 'kitchen'] });
  const ks = await login(c.staff.kitchen.email);
  expect((await api('GET', '/orders/stats', { token: (await login(c.staff.cashier.email)).token })).status).toBe(403);

  await signIn(page, c.staff.cashier.email);
  await page.goto('/owner/shift');
  await page.getByLabel('Opening Cash Balance (₹)').fill('1000');
  await page.getByRole('button', { name: 'Open Shift' }).click();
  await expect(page.getByText('Shift Open', { exact: true })).toBeVisible();

  // Walk-in takeaway, paid up front with a ₹500 note, still cooking
  await page.goto('/owner/orders');
  await page.getByRole('button', { name: '＋ New order' }).click();
  const pad = page.getByRole('dialog', { name: 'New order' });
  await pad.getByRole('button', { name: 'Takeaway' }).click();   // the pad starts on dine-in
  await pad.getByRole('textbox', { name: 'Search menu' }).fill('Coffee');
  await pad.getByRole('button', { name: 'Add Cold Coffee' }).click();
  await pad.getByRole('button', { name: 'One more Cold Coffee' }).click();
  await pad.getByRole('textbox', { name: 'Customer name' }).fill('Ravi');
  await pad.getByRole('button', { name: 'Place & take payment' }).click();
  await page.getByRole('group', { name: 'Quick cash amounts' }).getByRole('button', { name: '₹500' }).click();
  await expect(page.getByLabel('Cash Received')).toHaveValue('500');
  // Change to hand back sits right above Mark Paid, on screen without scrolling
  await expect(page.getByTestId('change-pinned')).toHaveText('Return ₹260.00 to the customer');
  await expect(page.getByTestId('change-pinned')).toBeInViewport();
  await page.getByRole('button', { name: /Mark Paid/ }).click();
  await expect(page.getByRole('heading', { name: 'Payment Collected!' })).toBeVisible();
  await expect(page.getByText(/^New order TK/)).toHaveCount(0); // no echo of the order just placed here
  await page.getByRole('button', { name: 'Done (Skip Print)' }).click();
  const [walkIn] = await q(`SELECT status FROM orders WHERE cafe_id = $1 AND customer_name = 'Ravi'`, [c.cafe.id]);
  expect(walkIn.status).not.toBe('paid'); // still with the kitchen

  // A rush of QR orders is one note, not a stack
  const t = [];
  for (const tb of ['1', '2', '3']) t.push((await placeOrder(c.slug, [c.item['Cold Coffee'].id], { table_token: c.tables[tb].qr_token })).order);
  await expect(page.getByText('3 new orders')).toBeVisible();

  // Table 3 pays by UPI from their phone while the cashier is on Bills
  await advance(ks.token, t[2].id, 'served');
  await page.getByRole('button', { name: /^Bills/ }).click();
  expect((await api('POST', `/orders/cafe/${c.slug}/orders/${t[2].id}/paid-claim`, {
    body: { utr: '123456789012' }, headers: { 'x-order-token': t[2].customer_token } })).status).toBe(201);
  const claims = page.getByRole('region', { name: 'Table requests' });
  await expect(claims).toContainText('Says paid by UPI');
  const remind = page.getByRole('button', { name: /Remind|Collect Payment/ }).first();
  expect((await remind.boundingBox()).height).toBeGreaterThanOrEqual(40);
  await claims.getByRole('button', { name: 'Received', exact: true }).click();
  await expect.poll(async () => (await q('SELECT status FROM orders WHERE id = $1', [t[2].id]))[0].status).toBe('paid');

  // Drawer: 1000 float + 240 cash (the walk-in, though it's still cooking)
  await page.goto('/owner/shift');
  await expect(page.locator('p', { hasText: 'Expected in drawer' })).toContainText('1240.00');
  await page.getByLabel('Closing Cash (₹)').fill('1235');
  await page.getByRole('button', { name: /Close Shift & Generate Summary/ }).click();
  const done = page.getByRole('region', { name: 'Shift closed' });
  await expect(done).toContainText('Short by ₹5.00');
  await expect(done).toContainText('1240.00');
  const [s] = await q(`SELECT expected_cash::float, cash_sales::float, upi_sales::float, total_orders FROM shifts WHERE cafe_id = $1`, [c.cafe.id]);
  expect(s.expected_cash).toBeCloseTo(1240, 2);
  expect(s.cash_sales).toBeCloseTo(240, 2);
  expect(s.total_orders).toBe(2);
});
