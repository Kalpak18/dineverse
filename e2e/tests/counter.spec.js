// Counter-only payments (the default): no online pay button for customers,
// the café collects at the counter, then remits DineVerse's platform fee by
// UPI/bank and reports it; the admin confirms it.
const { test, expect } = require('../fixtures');
const { seedCafe, signIn, login, orderViaUi, advance, api, adminToken, q } = require('../support');

test('customer is asked to pay at the counter, never online', async ({ page }) => {
  const c = await seedCafe({ route: true }); // even with an active payout account
  const order = await orderViaUi(page, c, { items: ['Paneer Tikka'] });
  const { token } = await login(c.cafe.email);
  await advance(token, order.id, 'served');
  await expect(page.getByText(/Please pay ₹220\.00 at the counter/)).toBeVisible(); // dine-in: no app fee
  await expect(page.getByRole('button', { name: /via UPI/ })).toHaveCount(0);
});

test('café remits the platform fee by UPI and the admin confirms it', async ({ page }) => {
  const c = await seedCafe();
  const { token } = await login(c.cafe.email);
  const order = await orderViaUi(page, c, { items: ['Chicken Biryani'], type: 'takeaway' }); // app takeaway: ₹280 + ₹8 app fee (under ₹299)
  await advance(token, order.id, 'served');
  expect((await api('PATCH', `/orders/${order.id}/status`, { token, body: { status: 'paid', payment_mode: 'upi' } })).status).toBe(200);
  expect((await q('SELECT commission_status FROM orders WHERE id = $1', [order.id]))[0].commission_status).toBe('cash_due');

  await api('PUT', '/admin/settings/remittance', {
    token: adminToken(), body: { value: { upi_id: 'dineverse@okaxis', payee_name: 'DineVerse', note: 'Remit by the 5th' } },
  });

  await signIn(page, c.cafe.email);
  await page.goto('/owner/billing');
  await expect(page.getByText('₹8.00 platform fee to remit')).toBeVisible();
  // Small amounts wait for month-end; paying early is still possible
  await expect(page.getByTestId('small-balance')).toBeVisible();
  await page.getByRole('button', { name: 'Pay now anyway' }).click();
  // Phone: tap to open the UPI app. Laptop: a QR to scan with the phone.
  const phone = (page.viewportSize()?.width || 0) < 640;
  const upi = phone
    ? page.getByRole('link', { name: /Pay ₹8\.00 with any UPI app/ })
    : page.getByTestId('upi-qr').locator('a[href^="upi:"]'); // hidden button on laptops, same link
  if (!phone) await expect(page.getByRole('img', { name: 'UPI QR to pay ₹8.00 to dineverse@okaxis' })).toBeVisible();
  const href = await upi.getAttribute('href');
  expect(href).toMatch(/^upi:\/\/pay\?/);
  expect(new URLSearchParams(href.split('?')[1]).get('am')).toBe('8.00');
  expect(new URLSearchParams(href.split('?')[1]).get('pa')).toBe('dineverse@okaxis');
  // Razorpay is configured in the test API, so card/netbanking is offered as a second option
  await expect(page.getByRole('button', { name: /by card \/ netbanking/ })).toBeVisible();

  await page.getByRole('button', { name: /I've paid/ }).click();
  await page.getByRole('textbox', { name: /reference number/ }).fill('UTR998877');
  // Optional screenshot from the device (storage faked: presign + upload)
  const proofKey = `payment-proofs/${c.cafe.id}/${require('crypto').randomUUID()}.png`;
  await page.route('**/payments/commission/proof-upload', (r) => r.fulfill({ json: {
    success: true, uploadUrl: 'https://cafestation2026.s3.ap-south-1.amazonaws.com/e2e-put', key: proofKey } }));
  await page.route('https://cafestation2026.s3.ap-south-1.amazonaws.com/e2e-put', (r) => r.fulfill({ status: 200, body: '' }));
  await page.getByLabel('Payment screenshot').setInputFiles({
    name: 'paid.png', mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64') });
  await expect(page.getByText('Screenshot added')).toBeVisible();
  await page.getByRole('button', { name: 'Send to DineVerse' }).click();
  await expect(page.getByText('Thanks! We will confirm your payment shortly.')).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('claim-waiting')).toContainText('Waiting for DineVerse to confirm');
  expect((await q('SELECT proof_key FROM balance_claims WHERE cafe_id = $1', [c.cafe.id]))[0].proof_key).toBe(proofKey);
  const [ticket] = await q('SELECT subject, message FROM support_tickets WHERE cafe_id = $1', [c.cafe.id]);
  expect(ticket.subject).toContain('₹8.00');
  expect(ticket.message).toContain('UTR998877');

  const collect = await api('POST', '/admin/commission/collect', { token: adminToken(), body: { cafe_id: c.cafe.id, payment_reference: 'UTR998877' } });
  expect(collect.body.amount_collected).toBe(8);
  await page.reload();
  await expect(page.getByText('All platform fees remitted')).toBeVisible();
  await page.getByTestId('balance-history').locator('summary').click();
  await expect(page.getByTestId('balance-history')).toContainText('You paid ₹8.00');
});

test('payout (Razorpay) onboarding is hidden from owners in counter mode', async ({ page }) => {
  const c = await seedCafe();
  await signIn(page, c.cafe.email);
  await page.goto('/owner/profile');
  await page.getByRole('button', { name: /Account/ }).first().click();
  await expect(page.getByText('Payout Account')).toHaveCount(0);
});
