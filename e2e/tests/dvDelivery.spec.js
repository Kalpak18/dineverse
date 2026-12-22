// DineVerse delivery on screen: the café picks own riders or DineVerse riders
// (two switches, never both), the customer sees delivery + handling + platform
// and pays in full first, a DineVerse rider sees what they earn and takes the
// job, the café sees "finding a rider", and the admin sees what riders are owed.
const { test, expect } = require('../fixtures');
const { seedCafe, signIn, api, q, adminToken, openMenu } = require('../support');

const CAFE = { lat: 18.5308, lng: 73.8475 };   // seedCafe's location (Pune)

async function dvCafe({ rider = true } = {}) {
  const c = await seedCafe({ delivery: true, staff: ['kitchen'] });
  await q(`UPDATE cafes SET delivery_mode = 'self', upi_id = 'spiceroute@okaxis', phone = '9800000000', address = 'FC Road, Pune' WHERE id = $1`, [c.cafe.id]);
  let r = null;
  if (rider) {
    const email = `dvr-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@t.com`;
    [r] = await q(
      `INSERT INTO cafe_riders (name, phone, email, is_self_registered, registration_status, base_lat, base_lng, service_radius_km, is_online)
       VALUES ('Sameer', '9876500001', $1, true, 'active', $2, $3, 8, true) RETURNING id, email`,
      [email, CAFE.lat + 0.005, CAFE.lng]);
  }
  return { c, rider: r };
}
const dvOn = (c) => q(`UPDATE cafes SET delivery_mode = 'dineverse' WHERE id = $1`, [c.cafe.id]);
async function paidDvOrder(c) {
  const r = await api('POST', `/orders/cafe/${c.slug}/orders`, { body: {
    customer_name: 'Priya', customer_phone: '+91 9822222222', order_type: 'delivery', advance_pct: 100,
    delivery_address: '12 Shivaji Nagar', delivery_city: 'Pune', delivery_phone: '9822222222',
    delivery_lat: 18.535, delivery_lng: 73.85,
    items: [{ menu_item_id: c.item['Chicken Biryani'].id, quantity: 1 }] } });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  // As when the cashier confirms the customer's UPI payment
  await q(`UPDATE orders SET advance_status = 'paid', advance_paid_at = NOW(), status = 'confirmed', amount_paid = final_amount,
                             payment_mode = 'upi' WHERE id = $1`, [r.body.order.id]);
  return r.body.order;
}

test('café: own riders or DineVerse riders, one switch on at a time', async ({ page }) => {
  const { c } = await dvCafe({ rider: false });
  // A spot of its own, so riders from other tests aren't "nearby"
  const spot = { lat: 21 + Math.random() * 3, lng: 75 + Math.random() * 3 };
  await q('UPDATE cafes SET latitude = $2, longitude = $3 WHERE id = $1', [c.cafe.id, spot.lat, spot.lng]);
  await signIn(page, c.cafe.email);
  await page.goto('/owner/profile');
  await page.getByRole('button', { name: 'Delivery', exact: true }).click();

  const own = page.getByRole('switch', { name: 'My own riders' });
  const dv = page.getByRole('switch', { name: 'DineVerse riders' });
  await expect(own).toHaveAttribute('aria-checked', 'true');
  await expect(dv).toHaveAttribute('aria-checked', 'false');
  await expect(page.getByTestId('dv-riders-nearby')).toHaveText('No DineVerse riders near you yet');

  // No riders nearby: refused, own riders stay on
  const yes = (name) => page.getByRole('alertdialog').getByRole('button', { name }).click();
  await dv.click();
  await yes('Switch');
  await expect(page.getByText('No DineVerse riders near you yet').last()).toBeVisible();
  await expect(dv).toHaveAttribute('aria-checked', 'false');

  // A DineVerse rider joins the area
  await q(`INSERT INTO cafe_riders (name, email, is_self_registered, registration_status, base_lat, base_lng)
           VALUES ('Sameer', $1, true, 'active', $2, $3)`, [`dvr-${Date.now()}@t.com`, spot.lat, spot.lng]);
  await page.reload();
  await page.getByRole('button', { name: 'Delivery', exact: true }).click();
  await expect(page.getByTestId('dv-riders-nearby')).toHaveText('1 DineVerse rider near you');
  await expect(page.getByText('Customer pays: delivery ₹15 up to 2 km, then ₹5/km · handling ₹3 · platform ₹6. Up to 5 km from you.')).toBeVisible();
  await dv.click();
  await yes('Switch');
  await expect(dv).toHaveAttribute('aria-checked', 'true');
  await expect(own).toHaveAttribute('aria-checked', 'false');      // never both
  await expect(page.getByText('Base Fee (₹)')).toHaveCount(0);     // DineVerse sets the price
  const [row] = await q('SELECT delivery_mode, delivery_enabled FROM cafes WHERE id = $1', [c.cafe.id]);
  expect(row).toEqual({ delivery_mode: 'dineverse', delivery_enabled: true });

  // Both off = no delivery
  await dv.click();
  await yes('Turn off');
  await expect(dv).toHaveAttribute('aria-checked', 'false');
  await expect(own).toHaveAttribute('aria-checked', 'false');
  expect((await q('SELECT delivery_enabled FROM cafes WHERE id = $1', [c.cafe.id]))[0].delivery_enabled).toBe(false);
});

test('customer: delivery + handling + platform on the bill, paid in full before cooking', async ({ page }, info) => {
  test.skip(info.project.name !== 'phone', 'phone flow');
  await page.context().grantPermissions(['geolocation']);
  await page.context().setGeolocation({ latitude: 18.5350, longitude: 73.8500 });
  const { c } = await dvCafe();
  await dvOn(c);
  // The café's old own-rider price must not show while DineVerse delivers
  await q('UPDATE cafes SET delivery_fee_base = 20 WHERE id = $1', [c.cafe.id]);

  await page.goto(`/cafe/${c.slug}`);
  await page.getByRole('button', { name: /Delivery/ }).first().click();
  await expect(page.getByText('Delivery fee: ₹15 up to 2 km, then ₹5/km')).toBeVisible();
  await openMenu(page, { name: 'Priya', phone: '9822222222' });
  await page.getByRole('textbox', { name: /Search dishes/ }).fill('Biryani');
  await page.getByRole('button', { name: 'ADD Chicken Biryani' }).click();
  await page.getByRole('button', { name: /View Cart/ }).click();
  await expect(page.getByRole('button', { name: /Continue to pay/ })).toContainText('₹304'); // before any address
  await page.getByLabel('Street address').fill('12 Shivaji Nagar');
  await page.getByLabel('City').fill('Pune');
  await page.getByRole('button', { name: /current location/i }).click();
  await expect(page.getByText(/0\.\d+ km/)).toBeVisible();

  await expect(page.getByTestId('handling-fee')).toContainText('₹3');
  await expect(page.getByText('Platform fee').first()).toBeVisible();
  await expect(page.getByTestId('dv-note')).toBeVisible();
  // ₹280 + ₹15 delivery + ₹3 handling + ₹6 platform; full payment only
  const choice = page.getByTestId('advance-choice');
  await expect(choice).toContainText('Full · ₹304');
  await expect(choice).not.toContainText('Half');
  await expect(page.getByRole('button', { name: /Continue to pay/ })).toContainText('₹304');
  await page.screenshot({ path: test.info().outputPath('cart.png'), fullPage: true });

  // Not paid yet: no rider is being looked for
  await page.getByRole('button', { name: /Continue to pay/ }).click();
  await page.getByRole('button', { name: 'Yes, Place Order' }).click();
  await page.waitForURL(/\/confirmation/);
  await expect(page.getByText('We find a rider once your payment is confirmed')).toBeVisible();
  await expect(page.getByText('Finding a rider…')).toHaveCount(0);

  // The café's card says delivery, not takeaway
  await page.getByRole('button', { name: /I've paid/ }).click();
  await page.getByRole('textbox', { name: /UPI reference/ }).fill('700000000002');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByText(/The café is checking your/)).toBeVisible();
  await signIn(page, c.cafe.email);
  await page.goto('/owner/orders');
  const requests = page.getByRole('region', { name: 'Table requests' });
  await expect(requests).toContainText('Delivery payment');
  await expect(requests).not.toContainText('Takeaway');
});

test('DineVerse rider sees what they earn and takes the job; the café sees it being found', async ({ page }, info) => {
  test.skip(info.project.name !== 'phone', 'phone flow');
  const { c, rider } = await dvCafe();
  await dvOn(c);
  const o = await paidDvOrder(c);
  const [row] = await q('SELECT rider_pay::float AS pay, dv_delivery FROM orders WHERE id = $1', [o.id]);
  expect(row).toEqual({ pay: 18, dv_delivery: true });

  // The café: waiting for a DineVerse rider (no assign button yet)
  await signIn(page, c.cafe.email);
  await page.goto('/owner/orders');
  await expect(page.getByTestId('dv-waiting').first()).toContainText('Finding a DineVerse rider');
  await expect(page.getByRole('button', { name: 'Assign Rider' })).toHaveCount(0);

  // The rider
  await page.evaluate(() => localStorage.clear());
  await page.goto('/rider/login');
  await page.getByRole('textbox').first().fill(rider.email);
  await page.getByRole('button', { name: /code|OTP|Continue|Send/i }).first().click();
  await expect.poll(async () => (await q('SELECT otp FROM otp_codes WHERE key = $1', [`rider_login:${rider.email}`])).length).toBe(1);
  const [{ otp }] = await q('SELECT otp FROM otp_codes WHERE key = $1', [`rider_login:${rider.email}`]);
  await expect(page.getByRole('button', { name: 'Verify & log in' })).toBeVisible(); // the code box is up
  await page.locator('input').last().fill(otp);
  await page.getByRole('button', { name: 'Verify & log in' }).click();
  await page.waitForURL(/\/rider\/jobs/);
  await page.getByRole('button', { name: 'Browse Nearby Orders' }).click();
  await expect(page.getByTestId('job-earn').first()).toHaveText('You earn ₹18');
  // Paid by UPI already: the rider must never ask for the money again
  await expect(page.getByText('Already paid').first()).toBeVisible();
  await expect(page.getByText('Pay on delivery')).toHaveCount(0);
  await page.getByRole('button', { name: 'Accept Order' }).first().click();
  await expect.poll(async () => (await q('SELECT rider_id FROM orders WHERE id = $1', [o.id]))[0].rider_id).toBe(rider.id);
  await expect(page.getByText("Already paid. Don't collect money.")).toBeVisible();
});

test('café: no DineVerse rider after 8 minutes, it may deliver itself', async ({ page }) => {
  const { c } = await dvCafe();
  await dvOn(c);
  const o = await paidDvOrder(c);
  await q(`UPDATE orders SET advance_paid_at = NOW() - INTERVAL '9 minutes' WHERE id = $1`, [o.id]);
  await signIn(page, c.cafe.email);
  await page.goto('/owner/orders');
  await expect(page.getByTestId('dv-waiting').first()).toContainText('No DineVerse rider has taken this yet');
  await expect(page.getByRole('button', { name: 'Assign Rider' }).first()).toBeVisible();
});

test('admin: what riders are owed, mark paid, and the delivery rates', async ({ page }) => {
  const { c, rider } = await dvCafe();
  await q(`INSERT INTO rider_earnings (rider_id, order_id, cafe_id, cafe_name, delivery_fee, tip_amount, total_earned, dv)
           VALUES ($1, $2, $3, 'Spice Route', 18, 10, 28, true)`, [rider.id, (await paidDvOrder(c)).id, c.cafe.id]);
  const [dev] = await q(
    `INSERT INTO developers (name, email, password_hash) VALUES ('E2E Admin', $1, 'x') RETURNING id`,
    [`admin-${Date.now()}-${Math.random()}@t.com`]);
  await page.goto('/admin/login');
  await page.evaluate((t) => localStorage.setItem('dineverse_admin_token', t), adminToken(dev.id));
  await page.goto('/admin/riders');
  await page.getByRole('button', { name: /^Approved/ }).click();
  const card = page.getByTestId('admin-rider').filter({ hasText: rider.email });
  await expect(card).toContainText('Owed ₹28 for 1 delivery');
  await expect(page.getByTestId('dv-rates')).toContainText('Customer pays: 2 km ₹24');
  page.once('dialog', (d) => d.accept('UTR123'));
  await card.getByTestId('mark-paid').click();
  await expect(card.getByTestId('mark-paid')).toHaveCount(0);
  const [e] = await q('SELECT status FROM rider_earnings WHERE rider_id = $1', [rider.id]);
  expect(e.status).toBe('paid');
});
