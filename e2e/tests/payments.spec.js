// Online payment from the customer's phone. Razorpay's checkout.js is
// replaced by a stand-in that signs payments like Razorpay would; the API
// talks to the Razorpay stub. Everything between them is real.
const { test, expect } = require('../fixtures');
const { seedCafe, login, orderViaUi, advance, webhook, fakeRazorpay, rzpCalls, q, api, openMenu, setOnlinePayments } = require('../support');

test.beforeAll(() => setOnlinePayments(true)); // runs after the counter-only phase

async function servedOrder(page) {
  const c = await seedCafe({ route: true });
  const order = await orderViaUi(page, c, { items: ['Paneer Tikka', 'Cold Coffee'] });
  const { token } = await login(c.cafe.email);
  await advance(token, order.id, 'served');
  const pay = page.getByRole('button', { name: /Pay ₹340\.00 via UPI/ });
  await expect(pay).toBeVisible(); // appears live once served
  return { c, order, pay };
}
const row = async (id) => (await q('SELECT status, payment_verified, payment_id FROM orders WHERE id = $1', [id]))[0];

test('pays by UPI once served; the phone keeps showing it was paid', async ({ page }) => {
  await fakeRazorpay(page);
  const { order, pay } = await servedOrder(page);
  await pay.click();
  await expect(page.getByText('Payment successful!')).toBeVisible();
  await expect(page.getByText('Paid — nothing more to pay')).toBeVisible();
  await expect(pay).toBeHidden();
  const opened = await page.evaluate(() => window.__rzpOpened);
  await page.reload(); // still says so after the toast is gone
  await expect(page.getByText('Paid — nothing more to pay')).toBeVisible();

  expect(opened).toMatchObject({ amount: 34000, key: 'rzp_test_e2e', method: 'upi' });
  expect(await row(order.id)).toMatchObject({ status: 'served', payment_verified: true });
  const create = rzpCalls().find((x) => x.call === 'orders.create' && x.id === opened.order_id);
  expect(create.transfers).toBe(1); // the café's share is routed at creation
});

test('closing the checkout changes nothing and the customer can retry', async ({ page }) => {
  await fakeRazorpay(page, 'dismiss');
  const { order, pay } = await servedOrder(page);
  await pay.click();
  await expect(pay).toBeEnabled();
  expect(await row(order.id)).toMatchObject({ status: 'served', payment_verified: false });
});

test('signal lost after paying: the webhook settles it and the phone catches up', async ({ page }) => {
  await fakeRazorpay(page);
  const { order, pay } = await servedOrder(page);
  await page.route('**/pay/verify', (r) => r.abort('internetdisconnected'));
  await pay.click();
  await expect(page.getByText('Confirming your payment…')).toBeVisible();
  expect((await row(order.id)).payment_verified).toBe(false);

  const { order_id, amount } = await page.evaluate(() => window.__rzpOpened);
  const hook = await webhook({ event: 'payment.captured', payload: { payment: { entity: {
    id: order_id.replace('order_', 'pay_'), order_id, amount, notes: {} } } } });
  expect(hook.status).toBe(200);
  await expect(page.getByText('Payment successful!')).toBeVisible({ timeout: 15_000 });
  expect(await row(order.id)).toMatchObject({ payment_verified: true });
});

test('checkout script blocked (ad-blocker / bad network) is reported, not a crash', async ({ page }) => {
  await page.route('https://checkout.razorpay.com/**', (r) => r.abort('blockedbyclient'));
  const { order, pay } = await servedOrder(page);
  await pay.click();
  await expect(page.getByText('Payment service unavailable. Please try again.')).toBeVisible();
  expect((await row(order.id)).payment_verified).toBe(false);
});

test('a forged signature is rejected and nothing is marked paid', async ({ page }) => {
  await page.exposeFunction('__rzpSign', () => 'f'.repeat(64));
  await page.route('https://checkout.razorpay.com/v1/checkout.js', (route) => route.fulfill({
    contentType: 'text/javascript',
    body: `window.Razorpay = function (o) { this.on = function () {}; this.open = async function () {
      o.handler({ razorpay_order_id: o.order_id, razorpay_payment_id: 'pay_forged', razorpay_signature: await window.__rzpSign() }); }; };`,
  }));
  const { order, pay } = await servedOrder(page);
  await pay.click();
  await expect(page.getByText(/could not be verified|verification failed|invalid/i).first()).toBeVisible();
  expect(await row(order.id)).toMatchObject({ status: 'served', payment_verified: false });
});

test('takeaway with online payments: checkout opens at once, the order reaches the café only when paid', async ({ page }, info) => {
  test.skip(info.project.name !== 'online-phone', 'phone flow');
  await fakeRazorpay(page);
  const c = await seedCafe({ route: true });
  const { token } = await login(c.cafe.email);
  await page.goto(`/cafe/${c.slug}`);
  await page.getByRole('button', { name: /Takeaway/ }).click();
  await openMenu(page);
  await page.getByRole('textbox', { name: /Search dishes/ }).fill('Cold Coffee');
  await page.getByRole('button', { name: 'ADD Cold Coffee' }).click();
  await page.getByRole('button', { name: /View Cart/ }).click();
  // ₹120 + ₹8 app fee: pick Full
  await page.getByTestId('advance-choice').getByText(/Full · ₹128\.00/).click();
  await page.getByRole('button', { name: /^Continue to pay/ }).click();
  await page.getByRole('button', { name: 'Yes, Place Order' }).click();
  await page.waitForURL(/\/confirmation/);

  // Checkout opened by itself for the full amount; payment placed the order
  await expect(page.getByText('Payment successful!')).toBeVisible();
  const opened = await page.evaluate(() => window.__rzpOpened);
  expect(opened.amount).toBe(12800);
  await expect(page.getByTestId('advance-paid')).toContainText('Paid ₹128.00 · Online');
  const [o] = await q(`SELECT id, advance_status, advance_mode, payment_verified, fee_online::float AS fee_online,
                              commission_amount::float AS fee, commission_status FROM orders WHERE cafe_id = $1`, [c.cafe.id]);
  expect(o).toMatchObject({ advance_status: 'paid', advance_mode: 'online', payment_verified: true, fee_online: 8, fee: 0, commission_status: 'auto_deducted' });
  const open = await api('GET', '/orders?scope=open', { token });
  expect(open.body.orders.map((x) => x.id)).toContain(o.id);
  const create = rzpCalls().find((x) => x.call === 'orders.create' && x.id === opened.order_id);
  expect(create.transfers).toBe(1); // café gets ₹120, DineVerse keeps the ₹8 fee
});
