// Café offers end to end: the owner creates one on the Offers screen, the
// customer sees it in the cart, and only ONE offer applies per order — the
// café's own (paid by the café) or the DineVerse reward. Apply switches.
const { test, expect } = require('../fixtures');
const { seedCafe, signIn, q, openMenu, finishSignup, placeOrder } = require('../support');

test('owner creates an offer; the customer picks one offer — café offer or DineVerse reward', async ({ page, browser }, info) => {
  test.skip(info.project.name !== 'phone', 'phone flow');
  test.setTimeout(120000);
  const c = await seedCafe();

  // Owner: Offers → New Offer → ₹20 off
  const ctx = await browser.newContext();
  const owner = await ctx.newPage();
  await signIn(owner, c.cafe.email);
  await owner.goto('/owner/offers');
  await owner.getByRole('button', { name: /New Offer|Create First Offer/ }).first().click();
  await owner.getByPlaceholder('e.g. Happy Hour, Weekend Deal').fill('Flat 20 off');
  await owner.locator('form select').first().selectOption('fixed');
  await owner.locator('form input[type=number]').first().fill('20');
  await owner.locator('form button[type=submit]').click();
  await expect(owner.getByText('Offer created!')).toBeVisible();
  await expect(owner.getByText('Flat 20 off')).toBeVisible();
  await ctx.close();

  // Customer signs up from the cart (first visit: ₹15 DineVerse reward available)
  const email = `offers-${Date.now()}@t.com`;
  await page.goto(`/cafe/${c.slug}?table=1&t=${c.tables['1'].qr_token}`);
  await openMenu(page, { name: 'Ravi', phone: '9877700099' });
  await page.getByRole('textbox', { name: /Search dishes/ }).fill('Chicken Biryani');
  await page.getByRole('button', { name: 'ADD Chicken Biryani' }).click();
  await page.getByRole('button', { name: /View Cart/ }).click();
  const confirm = page.getByRole('button', { name: 'Confirm & Continue' });
  if (await confirm.waitFor({ timeout: 2000 }).then(() => true, () => false)) await confirm.click();
  await page.getByText('₹15.00 off your first order').click();
  await page.getByLabel('Email').fill(email);
  await page.getByRole('textbox', { name: 'Mobile number' }).fill('9877700099');
  await page.getByLabel('Password').fill('secret123');
  await finishSignup(page, email);
  await page.waitForURL(/\/cart/);

  // Best one is applied: café's ₹20 beats the ₹15 reward; no stacking
  const placeBtn = page.getByRole('button', { name: /^Place Order/ });
  await expect(placeBtn).toContainText('₹260.00');             // ₹280 − ₹20
  await expect(page.getByTestId('reward-line')).toHaveCount(0);
  await expect(page.getByText('One offer per order')).toBeVisible();

  // Customer taps Apply on the DineVerse reward instead
  await page.getByTestId('apply-reward').click();
  await expect(page.getByTestId('reward-applied')).toBeVisible();
  await expect(placeBtn).toContainText('₹265.00');             // ₹280 − ₹15 only
  // ...and back to the café's offer
  await page.getByTestId('reward-applied').getByRole('button', { name: 'Remove' }).click();
  await expect(placeBtn).toContainText('₹260.00');

  await placeBtn.click();
  await page.getByRole('button', { name: 'Yes, Place Order' }).click();
  await page.waitForURL(/\/confirmation/);
  const [o] = await q(`SELECT final_amount::float AS f, discount_amount::float AS d, instant_discount::float AS r,
                              ladder_key AS k, platform_discount_amount::float AS dv, offer_id IS NOT NULL AS has_offer
                         FROM orders WHERE cafe_id = $1`, [c.cafe.id]);
  expect(o).toMatchObject({ f: 260, d: 20, r: 0, k: null, dv: 0, has_offer: true }); // café's own offer, café pays
});

test('reward used up after the cart opened: the cart shows the new total and the next tap places it', async ({ page }, info) => {
  test.skip(info.project.name !== 'phone', 'phone flow');
  test.setTimeout(120000);
  const c = await seedCafe();
  const other = await seedCafe();
  const phone = `98777${String(Date.now()).slice(-5)}`;
  const email = `race-${Date.now()}@t.com`;

  await page.goto(`/cafe/${c.slug}?table=1&t=${c.tables['1'].qr_token}`);
  await openMenu(page, { name: 'Ravi', phone });
  await page.getByRole('textbox', { name: /Search dishes/ }).fill('Chicken Biryani');
  await page.getByRole('button', { name: 'ADD Chicken Biryani' }).click();
  await page.getByRole('button', { name: /View Cart/ }).click();
  const confirm = page.getByRole('button', { name: 'Confirm & Continue' });
  if (await confirm.waitFor({ timeout: 2000 }).then(() => true, () => false)) await confirm.click();
  await page.getByText('₹15.00 off your first order').click();
  await page.getByLabel('Email').fill(email);
  await page.getByRole('textbox', { name: 'Mobile number' }).fill(phone);
  await page.getByLabel('Password').fill('secret123');
  await finishSignup(page, email);
  await page.waitForURL(/\/cart/);
  const placeBtn = page.getByRole('button', { name: /^Place Order/ });
  await expect(placeBtn).toContainText('₹265.00');             // ₹280 − ₹15 reward

  // Meanwhile the same phone number used its first-visit reward elsewhere
  const { order } = await placeOrder(other.slug, [other.item['Cold Coffee'].id], { customer_phone: phone, table_token: other.tables['1'].qr_token });
  await q(`UPDATE orders SET ladder_key = 'first' WHERE id = $1`, [order.id]);

  await placeBtn.click();
  await page.getByRole('button', { name: 'Yes, Place Order' }).click();
  await expect(page.getByText(/The total changed to ₹280.00/).first()).toBeVisible();
  await expect(placeBtn).toContainText('₹280.00');             // bill now shows the real total
  await placeBtn.click();
  await page.getByRole('button', { name: 'Yes, Place Order' }).click();
  await page.waitForURL(/\/confirmation/);
  const rows = await q('SELECT final_amount::float AS f, ladder_key AS k FROM orders WHERE cafe_id = $1', [c.cafe.id]);
  expect(rows).toEqual([{ f: 280, k: null }]);                // one order, no double
});
