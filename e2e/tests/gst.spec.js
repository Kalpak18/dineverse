// GST & Tally: an owner sees this period's paid bills laid out for returns
// and downloads the invoice list and the Tally file.
const fs = require('fs');
const { test, expect } = require('../fixtures');
const { seedCafe, signIn, login, api } = require('../support');

test('owner sees GST totals and downloads the invoice list and Tally file', async ({ page }) => {
  const c = await seedCafe();
  const { token } = await login(c.cafe.email);
  // Two paid bills: ₹280 + ₹120 (5% GST included) → taxable 380.95, GST 19.05
  for (const [name, mode] of [['Chicken Biryani', 'cash'], ['Cold Coffee', 'upi']]) {
    const r = await api('POST', '/orders/staff', { token, body: { order_type: 'takeaway', items: [{ menu_item_id: c.item[name].id, quantity: 1 }] } });
    expect(r.status).toBe(201);
    expect((await api('POST', `/orders/${r.body.order.id}/payment`, { token, body: { payment_mode: mode } })).status).toBe(200);
  }
  await signIn(page, c.cafe.email);
  await page.goto('/owner/gst');
  await expect(page.getByRole('heading', { name: 'GST & Tally' })).toBeVisible();
  await expect(page.getByLabel('Bills', { exact: true })).toHaveText('2');
  await expect(page.getByRole('table', { name: 'GSTR-3B' })).toContainText('₹380.96');
  await expect(page.getByRole('table', { name: 'Money received' })).toContainText('UPI');
  await expect(page.getByText('Your GSTIN is not set')).toBeVisible();

  const [csv] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /Invoice list/ }).click()]);
  expect(csv.suggestedFilename()).toMatch(/^gst-invoices-.*\.csv$/);
  expect(fs.readFileSync(await csv.path(), 'utf8')).toContain('TOTAL');

  await page.getByRole('button', { name: 'Tally settings' }).click();
  await page.getByLabel('UPI', { exact: true }).fill('HDFC Bank');
  const [xml] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /Tally file/ }).click()]);
  const doc = fs.readFileSync(await xml.path(), 'utf8');
  expect(doc).toContain('<LEDGERNAME>HDFC Bank</LEDGERNAME>');
  expect(doc).toContain('VCHTYPE="Sales"');
});

test('cashiers do not get the GST screen', async ({ page }) => {
  const c = await seedCafe({ staff: ['cashier'] });
  await signIn(page, c.staff.cashier.email);
  await page.goto('/owner/orders');
  await expect(page.getByRole('link', { name: 'GST & Tally' })).toHaveCount(0);
});
