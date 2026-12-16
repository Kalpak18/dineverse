// Pay by UPI for the exact amount (QR on the bill, on the cashier's screen,
// and a pay button on the customer's phone) + "I've paid" confirmed by the
// cashier. Also checks the print preview is a compact sheet that fits the
// screen with nothing cut off.
const { test, expect } = require('../fixtures');
const { seedCafe, signIn, login, placeOrder, orderViaUi, advance, q, watchPage } = require('../support');

const VPA = 'spiceroute@okaxis';
const twoItems = (c) => [c.item['Paneer Tikka'].id, c.item['Cold Coffee'].id];

async function upiCafe() {
  const c = await seedCafe();
  await q('UPDATE cafes SET upi_id = $2 WHERE id = $1', [c.cafe.id, VPA]);
  return c;
}

test('bill: exact-amount UPI QR on screen and on the bill, in a compact preview that fits', async ({ page }) => {
  const problems = watchPage(page);
  const c = await upiCafe();
  await placeOrder(c.slug, twoItems(c), { table_token: c.tables['1'].qr_token, customer_phone: '9876543210' });
  await page.addInitScript(() => { window.print = () => { window.__printed = (window.__printed || 0) + 1; }; });
  await signIn(page, c.cafe.email);
  await page.goto('/owner/orders');

  // Billing sheet: UPI shows a QR for the exact amount
  await page.getByRole('button', { name: '💵 Bill / Pay' }).click();
  await page.getByRole('button', { name: '📱 UPI' }).click();
  const qr = page.getByTestId('upi-qr');
  await expect(qr).toContainText('Scan & pay ₹340.00');
  await expect(qr).toContainText(`UPI: ${VPA}`);
  await expect(qr.locator('svg')).toBeVisible();

  // Draft bill → preview
  await page.getByRole('button', { name: '🖨️ Print Draft Bill' }).click();
  const preview = page.getByRole('dialog', { name: 'Bill preview' });
  const doc = preview.frameLocator('iframe');
  await expect(doc.locator('.cafe-name')).toHaveText('Spice Route');
  await expect(doc.locator('body')).toContainText('Scan & pay ₹340.00');
  await expect(doc.locator('body')).toContainText(`UPI: ${VPA}`);
  await expect(doc.locator('.upi svg')).toBeVisible();
  await expect(doc.locator('body')).toContainText('TOTAL₹340.00');

  // Compact sheet: on a phone a bottom sheet under 90% of the screen; on a
  // big screen a small card (not the whole window). Print stays on screen.
  const vp = page.viewportSize();
  const sheet = await preview.locator('> div').first().boundingBox();
  if (vp.width < 640) {
    expect(sheet.height).toBeLessThanOrEqual(vp.height * 0.9);
    expect(Math.round(sheet.y + sheet.height)).toBeLessThanOrEqual(vp.height);
  } else {
    expect(sheet.width).toBeLessThanOrEqual(400);
    expect(sheet.height).toBeLessThanOrEqual(vp.height * 0.9);
  }
  const printBtn = await preview.getByRole('button', { name: '🖨️ Print' }).boundingBox();
  expect(printBtn.y + printBtn.height).toBeLessThanOrEqual(vp.height);

  // The paper is shown whole: the frame is as tall as the document (no inner scroll, nothing cut)
  const fit = await page.locator('iframe[title="Bill document"]').evaluate((f) => ({
    frame: f.getBoundingClientRect().height, doc: f.contentDocument.documentElement.scrollHeight,
  }));
  expect(fit.frame).toBeGreaterThanOrEqual(fit.doc);

  // WhatsApp bill carries the pay line
  const wa = await preview.getByRole('link', { name: /WhatsApp/ }).getAttribute('href');
  expect(decodeURIComponent(wa)).toContain(`Pay ₹340.00 by UPI to ${VPA}`);

  // Tapping outside or Close stays in the app; nothing printed
  await preview.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(preview).toBeHidden();
  expect(await page.evaluate(() => window.__printed || 0)).toBe(0);
  expect(problems).toEqual([]);
});

test('paid bill shows PAID and no QR', async ({ page }) => {
  const c = await upiCafe();
  const { order } = await placeOrder(c.slug, twoItems(c), { table_token: c.tables['1'].qr_token });
  const { token } = await login(c.cafe.email);
  await advance(token, order.id, 'ready');
  await signIn(page, c.cafe.email);
  await page.goto('/owner/orders');
  await page.getByRole('button', { name: '💵 Bill / Pay' }).click();
  await page.getByRole('button', { name: '📱 UPI' }).click();
  await page.getByRole('button', { name: 'Mark Paid' }).click();
  await expect(page.getByText('Payment Collected!')).toBeVisible();
  await page.getByRole('button', { name: /Print Bill & Done/ }).click();
  const doc = page.getByRole('dialog', { name: 'Receipt preview' }).frameLocator('iframe');
  await expect(doc.locator('.stamp')).toHaveText('PAID');
  await expect(doc.locator('body')).toContainText(/Paid by\s*UPI/);
  await expect(doc.locator('.upi')).toHaveCount(0);
});

test('customer pays by UPI from their phone, cashier confirms, both sides update live', async ({ page, browser }) => {
  const problems = watchPage(page);
  const c = await upiCafe();
  const order = await orderViaUi(page, c, { items: ['Cold Coffee'] });
  const { token } = await login(c.cafe.email);
  await advance(token, order.id, 'confirmed');

  // Exact balance in the UPI link (₹120 menu price, no fee on dine-in)
  const pay = page.getByRole('link', { name: /Pay ₹120\.00 by UPI/ });
  await expect(pay).toBeVisible();
  const href = await pay.getAttribute('href');
  const link = new URL(href.replace('upi://pay', 'https://x/pay'));
  expect(link.searchParams.get('pa')).toBe(VPA);
  expect(link.searchParams.get('am')).toBe('120.00');

  // The cashier has the Orders screen open on another device
  const ownerCtx = await browser.newContext();
  const owner = await ownerCtx.newPage();
  await signIn(owner, c.cafe.email);
  await owner.goto('/owner/orders');
  await expect(owner.getByRole('heading', { name: 'Orders', level: 1 })).toBeVisible();

  // "I've paid": bad reference is refused on the phone, good one is sent
  await page.getByRole('button', { name: /I've paid/ }).click();
  const utr = page.getByRole('textbox', { name: /UPI reference/ });
  await utr.fill('12345');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await utr.fill('4123 5678 9012');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByText(/The café is checking your payment of ₹120\.00/)).toBeVisible();
  // Nothing is paid on the customer's word alone
  expect(Number((await q('SELECT amount_paid FROM orders WHERE id = $1', [order.id]))[0].amount_paid)).toBe(0);

  // Cashier sees it live with the reference, and confirms
  const requests = owner.getByRole('region', { name: 'Table requests' });
  await expect(requests).toContainText('Says paid by UPI');
  await expect(requests).toContainText('₹120.00');
  await expect(requests).toContainText('UTR 412356789012');
  await requests.getByRole('button', { name: 'Received', exact: true }).click();
  await expect(owner.getByText('₹120.00 received by UPI')).toBeVisible();
  await expect(requests).toBeHidden();

  const [o] = await q('SELECT amount_paid, payment_mode FROM orders WHERE id = $1', [order.id]);
  expect(o.payment_mode).toBe('upi');
  expect(Number(o.amount_paid)).toBe(120);

  // …and the customer's phone shows it's paid, without a refresh
  await expect(page.getByText('Paid ✓ — nothing more to pay')).toBeVisible();
  await expect(page.getByTestId('upi-pay-box')).toHaveCount(0);

  expect(problems).toEqual([]);
  await ownerCtx.close();
});

test('cashier says "Not received": customer is told and can send again', async ({ page }) => {
  const c = await upiCafe();
  const order = await orderViaUi(page, c, { items: ['Cold Coffee'] });
  const { token } = await login(c.cafe.email);
  await advance(token, order.id, 'confirmed');
  await page.getByRole('button', { name: /I've paid/ }).click();
  await page.getByRole('textbox', { name: /UPI reference/ }).fill('111122223333');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByText(/checking your payment/)).toBeVisible();

  const [claim] = await q(`SELECT id FROM service_requests WHERE order_id = $1 AND type = 'paid'`, [order.id]);
  const r = await fetch(`${require('../support').state().apiOrigin}/api/orders/service-requests/${claim.id}/confirm-payment`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ received: false }),
  });
  expect(r.status).toBe(200);
  await expect(page.getByText(/couldn't find this payment/)).toBeVisible();
  await expect(page.getByRole('button', { name: /I've paid/ })).toBeVisible();
  expect(Number((await q('SELECT amount_paid FROM orders WHERE id = $1', [order.id]))[0].amount_paid)).toBe(0);
});
