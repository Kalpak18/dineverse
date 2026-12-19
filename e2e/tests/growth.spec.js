// DineVerse rewards on a phone, dine-in: a guest sees "₹15 off your first
// order", signs up from the cart, gets it off the bill; the next visit shows
// the ladder progress instead. Cafés pay nothing; menu prices never change;
// dine-in has no app fee.
const { test, expect } = require('../fixtures');
const { seedCafe, login, q, api, advance, openMenu, finishSignup } = require('../support');

// Dine-in the real way: scan the table's QR code
async function toCart(page, c, dish, name) {
  await page.goto(`/cafe/${c.slug}?table=1&t=${c.tables['1'].qr_token}`);
  await openMenu(page, name ? { name } : {});
  await page.getByRole('textbox', { name: /Search dishes/ }).fill(dish);
  await page.getByRole('button', { name: `ADD ${dish}` }).click();
  await page.getByRole('button', { name: /View Cart/ }).click();
  const confirm = page.getByRole('button', { name: 'Confirm & Continue' });
  if (await confirm.waitFor({ timeout: 2000 }).then(() => true, () => false)) await confirm.click();
}

test('reward ladder on a dine-in order: ₹15 off visit 1, then progress', async ({ page }, info) => {
  test.skip(info.project.name !== 'phone', 'phone flow');
  test.setTimeout(120000);
  const c = await seedCafe();
  const owner = await login(c.cafe.email);
  const email = `diner-${Date.now()}@t.com`;

  // The entry screen advertises it to guests
  await page.goto(`/cafe/${c.slug}`);
  await expect(page.getByText('₹15.00 off your first order')).toBeVisible();
  await expect(page.getByText(/of ₹199\.00 or more/).first()).toBeVisible();   // the minimum is said up front

  await toCart(page, c, 'Chicken Biryani', 'Neha');
  await expect(page.getByText('₹15.00 off your first order')).toBeVisible();
  await expect(page.getByText('App fee')).toHaveCount(0);          // dine-in: no fee
  await page.getByText('₹15.00 off your first order').click();

  // Name given on the entry screen carries over to sign-up
  await expect(page.getByRole('heading', { name: 'Create your account' })).toBeVisible();
  await expect(page.getByLabel('Your name')).toHaveValue('Neha');
  await page.getByLabel('Email').fill(email);
  await page.getByRole('textbox', { name: 'Mobile number' }).fill('9877700007');
  await page.getByLabel('Password').fill('secret123');
  await finishSignup(page, email);

  // Back in the cart with the reward on the bill: ₹280 − ₹15 = ₹265
  await page.waitForURL(/\/cart/);
  await expect(page.getByTestId('reward-line')).toContainText('DineVerse reward');
  await expect(page.getByText('-₹15.00')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Place Order/ })).toContainText('₹265.00');
  await page.getByRole('button', { name: /^Place Order/ }).click();
  await page.getByRole('button', { name: 'Yes, Place Order' }).click();
  await page.waitForURL(/\/confirmation/);
  await expect(page.getByText('DineVerse reward', { exact: true })).toBeVisible();

  const [o] = await q(`SELECT id, final_amount::float AS f, instant_discount::float AS r, ladder_key AS k,
                              growth_fee::float AS gf, platform_fee::float AS fee, platform_discount_amount::float AS dv
                         FROM orders WHERE cafe_id = $1`, [c.cafe.id]);
  expect(o).toMatchObject({ f: 265, r: 15, k: 'first', gf: 0, fee: 0, dv: 15 });   // DineVerse pays the café back

  // Café takes cash at the counter: ₹265
  await advance(owner.token, o.id, 'served');
  const paid = await api('PATCH', `/orders/${o.id}/status`, { token: owner.token, body: { status: 'paid', payment_mode: 'cash' } });
  expect(paid.status).toBe(200);

  // Next order: nothing off, the cart says what's coming
  await toCart(page, c, 'Chicken Biryani');
  await expect(page.getByTestId('reward-line')).toHaveCount(0);
  await expect(page.getByTestId('reward-progress')).toContainText('unlocks a reward');
  await expect(page.getByRole('button', { name: /^Place Order/ })).toContainText('₹280.00');
});
