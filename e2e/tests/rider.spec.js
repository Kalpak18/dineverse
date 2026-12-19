// The café's own delivery rider, on a phone: email-code login, a job from
// assignment to cash-on-delivery, and a failed drop that the café can reassign.
const { test, expect } = require('../fixtures');
const { seedCafe, login, api, advance, q, signIn, state } = require('../support');

async function setup() {
  const c = await seedCafe({ delivery: true, staff: ['kitchen'] });
  await q(`UPDATE cafes SET delivery_mode = 'self', phone = '9800000000', address = 'FC Road, Pune' WHERE id = $1`, [c.cafe.id]);
  const owner = await login(c.cafe.email);
  const ks = await login(c.staff.kitchen.email);
  const email = `rider-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@t.com`;
  const { body } = await api('POST', '/delivery/riders', { token: owner.token, body: { name: 'Ramesh', phone: '9811111111', email } });
  const order = async (name) => (await api('POST', `/orders/cafe/${c.slug}/orders`, { body: {
    customer_name: name, customer_phone: '+91 9822222222', order_type: 'delivery',
    delivery_address: '12 Shivaji Nagar', delivery_city: 'Pune', delivery_zipcode: '411005', delivery_phone: '9822222222',
    delivery_lat: 18.535, delivery_lng: 73.85,
    items: [{ menu_item_id: c.item['Chicken Biryani'].id, quantity: 1 }] } })).body.order;
  return { c, owner, ks, email, riderId: body.rider.id, order };
}

async function riderLogin(page, email) {
  await page.goto('/rider/login');
  await page.getByRole('textbox').first().fill(email);
  await page.getByRole('button', { name: /code|OTP|Continue|Send/i }).first().click();
  await expect.poll(async () => (await q('SELECT otp FROM otp_codes WHERE key = $1', [`rider_login:${email}`])).length).toBe(1);
  const [{ otp }] = await q('SELECT otp FROM otp_codes WHERE key = $1', [`rider_login:${email}`]);
  await expect(page.getByText(/We sent a 6-digit code to/)).toBeVisible(); // the code screen, not the email box
  await page.locator('input').last().fill(otp);
  await page.getByRole('button', { name: 'Verify & log in' }).click();
  await page.waitForURL(/\/rider\/jobs/);
}

test('rider: job arrives quickly, waits for the kitchen, cash on delivery closes the order', async ({ page }) => {
  const { owner, ks, email, riderId, order } = await setup();
  await page.context().grantPermissions(['geolocation']);
  await page.context().setGeolocation({ latitude: 18.531, longitude: 73.848 });
  await riderLogin(page, email);

  // A café rider gets jobs from the café — no online switch, no "nearby" marketplace
  await expect(page.getByText(/gives you a delivery it shows up here/)).toBeVisible();
  await expect(page.getByRole('button', { name: /Go Online/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Nearby/ })).toHaveCount(0);

  const o = await order('Priya');
  await api('POST', `/delivery/orders/${o.id}/assign`, { token: owner.token, body: { rider_id: riderId } });
  await expect(page.getByText(/New delivery: order D \d+/)).toBeVisible({ timeout: 15000 });
  await expect(page.getByText(/Order D \d+/).first()).toBeVisible();      // same token style as the café and customer

  // Food not ready yet: can't pick up (screen and server agree)
  await expect(page.getByText('Kitchen is still preparing — wait at the café')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Waiting for the kitchen…' })).toBeDisabled();

  await advance(ks.token, o.id, 'ready');
  await expect(page.getByText('Food is ready — collect it at the counter')).toBeVisible({ timeout: 15000 });

  // The main button is above the bottom menu, not under it
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  const btn = page.getByRole('button', { name: 'Mark Picked Up' });
  const nav = await page.locator('nav').last().boundingBox();
  const b = await btn.boundingBox();
  expect(b.y + b.height).toBeLessThanOrEqual(nav.y);
  await btn.click();

  await page.getByRole('button', { name: 'Start' }).click(); // share location
  await expect.poll(async () => (await q('SELECT driver_lat::float AS lat FROM orders WHERE id = $1', [o.id]))[0].lat).toBeCloseTo(18.531, 3);
  await page.getByRole('button', { name: 'Out for Delivery' }).click();
  await expect(page.getByText('On the way').first()).toBeVisible();

  await page.getByRole('button', { name: 'Mark Delivered' }).click();
  const sheet = page.getByRole('dialog', { name: 'Mark delivered' });
  await expect(sheet).toContainText(`₹${Number(o.final_amount).toFixed(2)}`);
  const [{ delivery_code: code }] = await q('SELECT delivery_code FROM orders WHERE id = $1', [o.id]);
  const done = sheet.getByRole('button', { name: 'Delivered' });
  await expect(done).toBeDisabled();                            // needs the code and how they paid
  await sheet.getByLabel('Delivery code').fill(code === '0000' ? '1111' : '0000');
  await sheet.getByRole('button', { name: 'Cash' }).click();
  await done.click();
  await expect(page.getByText(/That code is wrong/)).toBeVisible();
  await sheet.getByLabel('Delivery code').fill(code);
  await done.click();
  await expect(page.getByText('No active deliveries')).toBeVisible();

  const [row] = await q('SELECT status, delivery_status, payment_mode, amount_paid::float, final_amount::float FROM orders WHERE id = $1', [o.id]);
  expect(row).toMatchObject({ status: 'paid', delivery_status: 'delivered', payment_mode: 'cash' });
  expect(row.amount_paid).toBeCloseTo(row.final_amount, 2);
});

test('rider: pick-up before the food is ready is refused by the server; a failed drop can be reassigned', async ({ page }) => {
  const { c, owner, ks, email, riderId, order } = await setup();
  const o = await order('Kunal');
  await api('POST', `/delivery/orders/${o.id}/assign`, { token: owner.token, body: { rider_id: riderId } });

  await riderLogin(page, email);
  // The page keeps only a placeholder; the real login is an httpOnly cookie
  const token = await page.evaluate(() => localStorage.getItem('dineverse_rider_token'));
  expect(token).toMatch(/^cookie\./);
  expect((await api('GET', '/rider/auth/me', { token })).status).toBe(401);   // useless without the cookie
  const early = await page.evaluate(async ({ base, id, t }) => {
    const r = await fetch(`${base}/api/rider/jobs/${id}/status`, { method: 'PATCH', credentials: 'include',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${t}` }, body: JSON.stringify({ status: 'picked_up' }) });
    return { status: r.status, body: await r.json() };
  }, { base: state().apiOrigin, id: o.id, t: token });
  expect(early.status).toBe(409);
  expect(early.body.message).toMatch(/still preparing/);

  await advance(ks.token, o.id, 'ready');
  await page.reload();
  await page.getByRole('button', { name: 'Failed' }).click();
  await page.getByRole('button', { name: 'Confirm Failed' }).click();
  await expect.poll(async () => (await q('SELECT delivery_status FROM orders WHERE id = $1', [o.id]))[0].delivery_status).toBe('failed');

  // The café sees the failed delivery and can send a rider again
  const ctx = await page.context().browser().newContext({ viewport: { width: 412, height: 915 } });
  const op = await ctx.newPage();
  await signIn(op, c.cafe.email);
  await op.goto('/owner/orders');
  await expect(op.getByRole('button', { name: 'Assign Rider' })).toBeVisible();
  await ctx.close();
});
