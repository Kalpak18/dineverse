// Customer orders delivery on a phone and follows it to the door.
const { test, expect } = require('../fixtures');
const { seedCafe, login, api, advance, q, openMenu } = require('../support');

test.describe('customer delivery', () => {
  test('order, track the rider, address remembered, out of range refused', async ({ page }, info) => {
    test.skip(info.project.name !== 'phone', 'phone flow');
    test.setTimeout(120000);
    await page.context().grantPermissions(['geolocation']);
    await page.context().setGeolocation({ latitude: 18.5350, longitude: 73.8500 });

    const c = await seedCafe({ delivery: true, staff: ['kitchen'] });
    await q(`UPDATE cafes SET delivery_mode = 'self', delivery_min_order = 150, delivery_est_mins = 35 WHERE id = $1`, [c.cafe.id]);
    const owner = await login(c.cafe.email);
    const ks = await login(c.staff.kitchen.email);
    const rider = await api('POST', '/delivery/riders', { token: owner.token, body: { name: 'Ramesh', phone: '9811111111', email: `r-${Date.now()}@t.com` } });

    // The café offers delivery on the entry screen
    await page.goto(`/cafe/${c.slug}`);
    await page.getByRole('button', { name: /Delivery/ }).first().click();
    await openMenu(page, { name: 'Priya', phone: '9822222222' });

    // Below the minimum: Place Order stays off
    await page.getByRole('textbox', { name: /Search dishes/ }).fill('Cold Coffee');
    await page.getByRole('button', { name: 'ADD Cold Coffee' }).click();
    await page.getByRole('button', { name: /View Cart/ }).click();
    await expect(page.getByRole('button', { name: /^Place Order/ })).toBeDisabled();

    // Going back for more food keeps what was typed
    await page.goBack();
    await page.getByRole('textbox', { name: /Search dishes/ }).fill('Biryani');
    await page.getByRole('button', { name: 'ADD Chicken Biryani' }).click();
    await page.getByRole('button', { name: /View Cart/ }).click();
    await expect(page.getByText('Priya').first()).toBeVisible();

    // Empty address: pointed at the field, not just a toast
    await page.getByRole('button', { name: /^Place Order/ }).click();
    await expect(page.getByLabel('Street address')).toBeFocused();
    await expect(page.getByText('The rider needs your house number and street')).toBeVisible();

    await page.getByLabel('Street address').fill('12 Shivaji Nagar');
    await page.getByLabel('City').fill('Pune');
    await page.getByRole('button', { name: /current location/i }).click();
    await expect(page.getByText(/0\.\d+ km/)).toBeVisible();   // fee priced by distance, whole rupees
    await expect(page.getByText('₹24.00').first()).toBeVisible();

    await page.getByRole('button', { name: /^Place Order/ }).click();
    // The confirm sheet: no "table" wording on a delivery, and the app fee is listed
    await expect(page.getByText("your table's final bill")).toHaveCount(0);
    await expect(page.getByTestId('confirm-app-fee')).toBeVisible();
    await page.getByRole('button', { name: 'Yes, Place Order' }).click();
    await page.waitForURL(/\/confirmation/);
    await expect(page.getByText('Deliver to')).toBeVisible();
    await expect(page.getByText('Finding a rider…')).toBeVisible();

    const [o] = await q('SELECT id, delivery_fee::float AS fee, delivery_phone FROM orders WHERE cafe_id = $1', [c.cafe.id]);
    expect(o.fee).toBe(24);
    expect(o.delivery_phone).toContain('9822222222');   // rider phone falls back to the mobile number

    // Café accepts, assigns a rider, packs
    await advance(ks.token, o.id, 'confirmed');
    await api('POST', `/delivery/orders/${o.id}/assign`, { token: owner.token, body: { rider_id: rider.body.rider.id } });
    await advance(ks.token, o.id, 'ready');
    await page.reload();
    await expect(page.getByText('Packed · rider coming')).toBeVisible();
    // The code the rider needs to finish the delivery
    const [{ delivery_code: code }] = await q('SELECT delivery_code FROM orders WHERE id = $1', [o.id]);
    await expect(page.getByTestId('delivery-code')).toContainText(code);
    await expect(page.getByRole('link', { name: /Call/ })).toHaveAttribute('href', /tel:/);
    await expect(page.getByText(/to the rider on delivery/)).toBeVisible();

    // Rider on the way: the badge follows the rider, not the kitchen
    await q(`UPDATE orders SET delivery_status = 'out_for_delivery' WHERE id = $1`, [o.id]);
    await page.reload();
    await expect(page.locator('.badge', { hasText: 'On the way' })).toBeVisible();

    // Next order: the address is already filled; far away is refused with the distance
    await q(`UPDATE orders SET delivery_status = 'delivered', delivered_at = NOW(), status = 'paid', paid_at = NOW(), amount_paid = final_amount, payment_mode = 'cash' WHERE id = $1`, [o.id]);
    await page.context().setGeolocation({ latitude: 19.07, longitude: 72.87 });
    await page.goto(`/cafe/${c.slug}`);
    await page.getByRole('button', { name: /Delivery/ }).first().click();
    await openMenu(page);
    await page.getByRole('textbox', { name: /Search dishes/ }).fill('Biryani');
    await page.getByRole('button', { name: 'ADD Chicken Biryani' }).click();
    await page.getByRole('button', { name: /View Cart/ }).click();
    const cc = page.getByRole('button', { name: 'Confirm & Continue' });
    if (await cc.waitFor({ timeout: 3000 }).then(() => true, () => false)) await cc.click();
    await expect(page.getByLabel('Street address')).toHaveValue('12 Shivaji Nagar');
    await page.getByRole('button', { name: /current location/i }).click();
    await expect(page.getByText(/only available within 5 km/).first()).toBeVisible();
  });
});
