// Takeaway advance on a phone: the customer picks half or full, pays the
// café's own UPI, sends the reference; the kitchen sees nothing until the
// cashier taps Received. Then the order card says who paid what.
const { test, expect } = require('../fixtures');
const { seedCafe, signIn, login, q, api, openMenu } = require('../support');

const VPA = 'spiceroute@okaxis';

test('takeaway: half paid to the café UPI first, then the order reaches the kitchen', async ({ page, browser }, info) => {
  test.skip(info.project.name !== 'phone', 'phone flow');
  test.setTimeout(120000);
  const c = await seedCafe();
  await q('UPDATE cafes SET upi_id = $2 WHERE id = $1', [c.cafe.id, VPA]);
  const { token } = await login(c.cafe.email);

  await page.goto(`/cafe/${c.slug}`);
  await page.getByRole('button', { name: /Takeaway/ }).click();
  await openMenu(page);
  await page.getByRole('textbox', { name: /Search dishes/ }).fill('Cold Coffee');
  await page.getByRole('button', { name: 'ADD Cold Coffee' }).click();
  await page.getByRole('button', { name: /View Cart/ }).click();

  // ₹120 + ₹8 app fee = ₹128: half now (₹64) or all of it
  const choice = page.getByTestId('advance-choice');
  await expect(choice).toContainText('Half · ₹64.00');
  await expect(choice).toContainText('₹64.00 at pickup');
  await expect(choice).toContainText('Full · ₹128.00');
  const go = page.getByRole('button', { name: /^Continue to pay/ });
  await expect(go).toContainText('₹64.00');
  await go.click();
  await page.getByRole('button', { name: 'Yes, Place Order' }).click();
  await page.waitForURL(/\/confirmation/);

  const due = page.getByTestId('advance-due');
  await expect(due).toContainText(/Pay ₹64\.00 to .+ to send your order/);
  await expect(page.getByText('Waiting for your payment')).toBeVisible();
  const [o] = await q('SELECT id, advance_status, advance_amount::float AS a FROM orders WHERE cafe_id = $1', [c.cafe.id]);
  expect(o).toMatchObject({ advance_status: 'due', a: 64 });
  // The café doesn't see it yet
  const open = await api('GET', '/orders?scope=open', { token });
  expect(open.body.orders.map((x) => x.id)).not.toContain(o.id);

  // The UPI link pays the café's own UPI ID the exact advance
  const href = await due.getByRole('link', { name: /Pay ₹64\.00 by UPI/ }).getAttribute('href');
  const link = new URL(href.replace('upi://pay', 'https://x/pay'));
  expect(link.searchParams.get('pa')).toBe(VPA);
  expect(link.searchParams.get('am')).toBe('64.00');

  const ownerCtx = await browser.newContext();
  const owner = await ownerCtx.newPage();
  await signIn(owner, c.cafe.email);
  await owner.goto('/owner/orders');
  await expect(owner.getByRole('heading', { name: 'Orders', level: 1 })).toBeVisible();

  await due.getByRole('button', { name: /I've paid/ }).click();
  await page.getByRole('textbox', { name: /UPI reference/ }).fill('4123 5678 9012');
  await page.getByRole('button', { name: 'Send', exact: true }).click();

  // Cashier: the advance with its reference; Received sends it to the kitchen
  const requests = owner.getByRole('region', { name: 'Table requests' });
  await expect(requests).toContainText('Advance by UPI');
  await expect(requests).toContainText('₹64.00');
  await expect(requests).toContainText('UTR 412356789012');
  await requests.getByRole('button', { name: 'Received', exact: true }).click();

  const flags = owner.getByTestId('money-flags').first();
  await expect(flags).toContainText('Advance ₹64.00 · UPI');
  await expect(flags).toContainText('Due ₹64.00');
  await expect(flags).toContainText('App fee ₹8.00');

  const [after] = await q('SELECT advance_status, amount_paid::float AS paid FROM orders WHERE id = $1', [o.id]);
  expect(after).toMatchObject({ advance_status: 'paid', paid: 64 });

  // The customer's phone: paid part, what's left at pickup
  await expect(page.getByTestId('advance-paid')).toContainText('Paid ₹64.00');
  await expect(page.getByTestId('advance-paid')).toContainText('Due ₹64.00 at pickup');
  await ownerCtx.close();
});
