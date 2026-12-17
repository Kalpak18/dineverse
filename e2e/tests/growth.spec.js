// DineVerse offers on a phone, dine-in: a guest sees the first-visit offer,
// signs up from the cart, gets it off the bill; the next visit gets the
// every-order saving off the bill. Cafés pay nothing; menu prices never
// change; dine-in has no app fee.
const { test, expect } = require('../fixtures');
const { seedCafe, login, q, api, advance, openMenu } = require('../support');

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

test('first-visit offer and credits on a dine-in order', async ({ page }, info) => {
  test.skip(info.project.name !== 'phone', 'phone flow');
  test.setTimeout(120000);
  const c = await seedCafe();
  const owner = await login(c.cafe.email);
  const email = `diner-${Date.now()}@t.com`;

  // The entry screen advertises it to guests
  await page.goto(`/cafe/${c.slug}`);
  await expect(page.getByText('15% off your first visit')).toBeVisible();

  await toCart(page, c, 'Chicken Biryani', 'Neha');
  await expect(page.getByText('Get 15% off your first visit here')).toBeVisible();
  await expect(page.getByText('App fee')).toHaveCount(0);          // dine-in: no fee
  await page.getByText('Get 15% off your first visit here').click();

  // Name given on the entry screen carries over to sign-up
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
  expect(o).toMatchObject({ f: 238, fv: 42, gf: 0, fee: 0 });   // the café pays nothing

  // Café takes cash at the counter: ₹238 — no credits to explain
  await advance(owner.token, o.id, 'served');
  const paid = await api('PATCH', `/orders/${o.id}/status`, { token: owner.token, body: { status: 'paid', payment_mode: 'cash' } });
  expect(paid.status).toBe(200);
  await page.waitForTimeout(500);
  expect((await q('SELECT credits_earned::float AS e FROM orders WHERE id = $1', [o.id]))[0].e).toBe(0);

  // Next visit: 5% off straight away (₹280 → ₹266), no first-visit offer
  await toCart(page, c, 'Chicken Biryani');
  await expect(page.getByText('First visit 15% off')).toHaveCount(0);
  await expect(page.getByText('Use my DineVerse credits')).toHaveCount(0);
  await expect(page.getByText('5% off', { exact: false }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: /^Place Order/ })).toContainText('₹266.00');
  await page.getByRole('button', { name: /^Place Order/ }).click();
  await page.getByRole('button', { name: 'Yes, Place Order' }).click();
  await page.waitForURL(/\/confirmation/);
  await expect(page.getByText('Saving · DineVerse').first()).toBeVisible();
  const [o2] = await q('SELECT final_amount::float AS f, instant_discount::float AS s, growth_fee::float AS gf FROM orders WHERE cafe_id = $1 ORDER BY created_at DESC LIMIT 1', [c.cafe.id]);
  expect(o2).toMatchObject({ f: 266, s: 14, gf: 0 });
});
