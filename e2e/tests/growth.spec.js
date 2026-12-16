// DineVerse offers on a phone, dine-in: a guest sees the first-visit offer,
// signs up from the cart, gets it on the bill; paying earns credits; the next
// visit spends them. Menu prices never change; dine-in has no app fee.
const { test, expect } = require('../fixtures');
const { seedCafe, login, q, api, advance } = require('../support');

// Dine-in the real way: scan the table's QR code
async function toCart(page, c, dish) {
  await page.goto(`/cafe/${c.slug}?table=1&t=${c.tables['1'].qr_token}`);
  await page.getByRole('button', { name: 'View Menu →' }).click();
  await page.getByRole('textbox', { name: /Search dishes/ }).fill(dish);
  await page.getByRole('button', { name: `ADD ${dish}` }).click();
  await page.getByRole('button', { name: /View Cart/ }).click();
  const confirm = page.getByRole('button', { name: 'Confirm & Continue' });
  if (await confirm.waitFor({ timeout: 2000 }).then(() => true, () => false)) await confirm.click();
}

test('first-visit offer and credits on a dine-in order', async ({ page }, info) => {
  test.skip(info.project.name !== 'phone', 'phone flow');
  test.setTimeout(120000);
  const c = await seedCafe();
  const owner = await login(c.cafe.email);
  const email = `diner-${Date.now()}@t.com`;

  // The entry screen advertises it to guests
  await page.goto(`/cafe/${c.slug}`);
  await expect(page.getByText('15% off your first visit')).toBeVisible();

  await toCart(page, c, 'Chicken Biryani');
  await expect(page.getByText('Get 15% off your first visit here')).toBeVisible();
  await expect(page.getByText('App fee')).toHaveCount(0);          // dine-in: no fee
  await page.getByRole('textbox', { name: 'Your name *' }).fill('Neha');
  await page.getByText('Get 15% off your first visit here').click();

  // Name typed in the cart carries over to sign-up
  await expect(page.getByRole('heading', { name: 'Create your account' })).toBeVisible();
  await expect(page.getByLabel('Your name')).toHaveValue('Neha');
  await page.getByLabel('Email').fill(email);
  await page.getByRole('textbox', { name: 'Mobile number' }).fill('9877700007');
  await page.getByLabel('Password').fill('secret123');
  await page.getByRole('button', { name: 'Create account' }).click();

  // Back in the cart with the offer on the bill: ₹280 − 15% (₹42) = ₹238
  await page.waitForURL(/\/cart/);
  await expect(page.getByText('First visit 15% off')).toBeVisible();
  await expect(page.getByText('-₹42.00')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Place Order/ })).toContainText('₹238.00');
  await page.getByRole('button', { name: /^Place Order/ }).click();
  await page.getByRole('button', { name: 'Yes, Place Order' }).click();
  await page.waitForURL(/\/confirmation/);
  await expect(page.getByText('First visit offer · DineVerse')).toBeVisible();

  const [o] = await q('SELECT id, final_amount::float AS f, first_visit_discount::float AS fv, growth_fee::float AS gf, platform_fee::float AS fee FROM orders WHERE cafe_id = $1', [c.cafe.id]);
  expect(o).toMatchObject({ f: 238, fv: 42, gf: 11.2, fee: 0 });

  // Café takes cash at the counter → 5% back (₹11 on ₹238 of food)
  await advance(owner.token, o.id, 'served');
  const paid = await api('PATCH', `/orders/${o.id}/status`, { token: owner.token, body: { status: 'paid', payment_mode: 'cash' } });
  expect(paid.status).toBe(200);
  // Credits are added just after the payment is recorded
  await expect.poll(async () => (await q('SELECT credits_earned::float AS e FROM orders WHERE id = $1', [o.id]))[0].e).toBe(11);
  await page.reload();
  await expect(page.getByText(/You earned ₹11\.00 DineVerse credits/)).toBeVisible({ timeout: 15000 });

  // Next visit: no first-visit offer, credits switch on by default
  await toCart(page, c, 'Cold Coffee');
  await expect(page.getByText('Use my DineVerse credits')).toBeVisible();
  await expect(page.getByText('First visit 15% off')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Place Order/ })).toContainText('₹109.00');   // ₹120 − ₹11
  await page.getByRole('button', { name: /^Place Order/ }).click();
  await page.getByRole('button', { name: 'Yes, Place Order' }).click();
  await page.waitForURL(/\/confirmation/);
  await expect(page.getByText('DineVerse credits').first()).toBeVisible();
});
