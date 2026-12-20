// Customer journeys through the real UI, with the owner watching live.
const { test, expect } = require('../fixtures');
const { seedCafe, signIn, login, orderViaUi, advance, api, q, watchPage, openMenu, placeOrder } = require('../support');

test('QR dine-in order reaches the owner live and status flows back to the customer', async ({ page, browser }) => {
  const problems = watchPage(page);
  const c = await seedCafe();

  // Owner has the orders screen open on another device
  const ownerCtx = await browser.newContext();
  const owner = await ownerCtx.newPage();
  await signIn(owner, c.cafe.email);
  await owner.goto('/owner/orders');
  await expect(owner.getByRole('heading', { name: 'Orders', level: 1 })).toBeVisible();

  const order = await orderViaUi(page, c, { items: ['Paneer Tikka', 'Cold Coffee'] });
  await expect(page.getByRole('heading', { name: 'Order Placed!' })).toBeVisible();
  await expect(page.getByText('#01').first()).toBeVisible();
  expect(order.table_number).toBe('Table 1');
  expect(order.table_verified).toBe(true);
  expect(Number(order.total_amount)).toBe(340);

  // Arrives on the owner's screen without a refresh
  await expect(owner.getByText('Asha').filter({ visible: true }).first()).toBeVisible();
  await owner.getByRole('button', { name: 'Accept Order' }).click();

  // …and the customer's status changes without a refresh
  await expect(page.getByText('Accepted').first()).toBeVisible();
  // the owner's tap may still be landing: wait until it's saved before moving on
  await expect.poll(async () => (await q('SELECT status FROM orders WHERE id = $1', [order.id]))[0].status).toBe('confirmed');
  const { token } = await login(c.cafe.email);
  await advance(token, order.id, 'ready');
  await expect(page.getByText('Ready!').first()).toBeVisible();

  expect(problems).toEqual([]);
  await ownerCtx.close();
});

test('takeaway order needs no table', async ({ page }) => {
  const c = await seedCafe();
  const order = await orderViaUi(page, c, { type: 'takeaway', items: ['Chicken Biryani'] });
  expect(order.order_type).toBe('takeaway');
  expect(order.table_number).toBe('Takeaway');
  await expect(page.getByRole('heading', { name: 'Order Placed!' })).toBeVisible();
});

test('menu switches to Hindi and the choice sticks', async ({ page }) => {
  const c = await seedCafe();
  await page.goto(`/cafe/${c.slug}?table=1&t=${c.tables['1'].qr_token}`);
  await page.getByRole('combobox', { name: 'Language' }).selectOption({ label: 'हिन्दी' });
  await expect(page.getByRole('button', { name: 'पहले से टेबल बुक करें' })).toBeVisible();
  await expect(page.getByRole('navigation').getByText('ऑर्डर')).toBeVisible();
  await page.locator('#entry-name').fill('Asha');
  await page.locator('#entry-phone').fill('9876543210');
  await page.getByRole('button', { name: 'मेन्यू देखें' }).click();
  await expect(page.getByRole('button', { name: /^शाकाहारी/ })).toBeVisible();
  await page.getByRole('textbox').first().fill('पनीर');
  await expect(page.getByText('पनीर टिक्का').first()).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: /मुख्य व्यंजन/ }).click();
  await expect(page.getByText('पनीर टिक्का').first()).toBeVisible();
});

test('item details sheet opens from an empty cart and adds to cart', async ({ page }) => {
  const c = await seedCafe();
  await page.goto(`/cafe/${c.slug}?table=1&t=${c.tables['1'].qr_token}`);
  await openMenu(page);
  await page.getByRole('textbox', { name: /Search dishes/ }).fill('Paneer');
  await page.getByRole('button', { name: /^Paneer Tikka ₹220/ }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet).toBeVisible();
  await expect(sheet).toContainText('Smoky cottage cheese from the tandoor');
  await sheet.getByRole('button', { name: /add/i }).first().click();
  await expect(page.getByRole('button', { name: /View Cart/ })).toContainText('₹220');
});

test('category list opens from the sticky bar and jumps to a section; nothing floats over dishes', async ({ page }) => {
  const c = await seedCafe();
  await page.goto(`/cafe/${c.slug}?table=1&t=${c.tables['1'].qr_token}`);
  await openMenu(page);
  await page.getByRole('button', { name: 'ADD Cold Coffee' }).click();
  await expect(page.getByRole('button', { name: /View Cart/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'MENU', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'All categories' }).click();
  const sheet = page.getByRole('dialog', { name: 'Categories' });
  await sheet.getByRole('button', { name: /^Drinks/ }).click();
  await expect(sheet).toBeHidden();
  await expect(page.locator('[data-section]').filter({ hasText: 'Cold Coffee' }).getByRole('heading').first()).toBeInViewport();
});

test('cart survives a reload and quantities/totals stay consistent', async ({ page }) => {
  const c = await seedCafe();
  await page.goto(`/cafe/${c.slug}?table=1&t=${c.tables['1'].qr_token}`);
  await openMenu(page);
  await page.getByRole('textbox', { name: /Search dishes/ }).fill('Cold');
  await page.getByRole('button', { name: 'ADD Cold Coffee' }).click();
  await page.getByRole('button', { name: 'Add one more' }).click();
  await page.getByRole('button', { name: 'Add one more' }).click();
  await expect(page.getByRole('button', { name: /View Cart/ })).toContainText('₹360');
  await page.reload();
  await expect(page.getByRole('button', { name: /View Cart/ })).toContainText('₹360');
  await page.getByRole('button', { name: /View Cart/ }).click();
  await page.getByRole('button', { name: 'Remove one' }).click();
  await expect(page.getByText(/Total amount due\s*₹240/)).toBeVisible(); // dine-in: menu price, no fee
});

test('call waiter and request bill reach floor staff live', async ({ page, browser }) => {
  const c = await seedCafe({ staff: ['waiter'] });
  await orderViaUi(page, c);

  const staffCtx = await browser.newContext();
  const waiter = await staffCtx.newPage();
  await signIn(waiter, c.staff.waiter.email);
  await waiter.goto('/owner/waiter');
  const panel = waiter.getByRole('region', { name: 'Table requests' });

  await page.getByRole('button', { name: 'Call waiter' }).click();
  await expect(panel).toContainText('Calling a waiter');
  await expect(panel).toContainText('Table 1');
  await page.getByRole('button', { name: 'Request bill' }).click();
  await expect(panel).toContainText('Wants the bill');

  await panel.getByRole('button', { name: 'On my way' }).first().click();
  await expect(panel.getByRole('button', { name: 'On my way' })).toHaveCount(1);
  await expect.poll(async () => (await q(
    `SELECT count(*)::int AS n FROM service_requests WHERE cafe_id = $1 AND acknowledged_at IS NULL`, [c.cafe.id]))[0].n).toBe(1);
  await staffCtx.close();
});

test('a link without the QR secret places an unverified order that staff must confirm', async ({ page, browser }) => {
  const c = await seedCafe();
  const order = await orderViaUi(page, c, { qr: false, table: '2' });
  expect(order.table_verified).toBe(false);

  const ownerCtx = await browser.newContext();
  const owner = await ownerCtx.newPage();
  await signIn(owner, c.cafe.email);
  await owner.goto('/owner/orders');
  await owner.getByRole('button', { name: 'Confirm table' }).click();
  await owner.getByRole('button', { name: /^(Table )?2$/ }).click();
  await expect.poll(async () => (await q('SELECT table_verified FROM orders WHERE id = $1', [order.id]))[0].table_verified).toBe(true);
  await ownerCtx.close();
});

// ── Found in a real-customer phone run-through ─────────────────────────────

async function toCart(page, c, items = ['Cold Coffee']) {
  await page.goto(`/cafe/${c.slug}?table=1&t=${c.tables['1'].qr_token}`);
  await openMenu(page);
  const search = page.getByRole('textbox', { name: /Search dishes/ });
  for (const it of items) { await search.fill(it); await page.getByRole('button', { name: `ADD ${it}` }).click(); }
  await page.getByRole('button', { name: /View Cart/ }).click();
  await expect(page.getByRole('button', { name: /^Place Order/ })).toBeVisible();
}

test('browse first: the menu opens with nothing typed; the cart asks for name, number and table', async ({ page }) => {
  const c = await seedCafe();
  await page.goto(`/cafe/${c.slug}`);                       // no table QR
  await expect(page.getByTestId('entry-optional-hint')).toBeVisible();
  await page.getByRole('button', { name: /View Menu/ }).click();
  await page.waitForURL(/\/menu/);
  // No tutorial popping up over the menu
  await expect(page.getByText('Browse the Menu')).toHaveCount(0);
  await page.getByRole('textbox', { name: /Search dishes/ }).fill('Cold Coffee');
  await page.getByRole('button', { name: 'ADD Cold Coffee' }).click();
  await page.getByRole('button', { name: /View Cart/ }).click();
  await expect(page.getByText('Table not chosen yet')).toBeVisible();

  const name = page.locator('#cart-name');
  const phone = page.locator('#cart-phone');
  await page.getByRole('button', { name: /^Place Order/ }).click();
  await expect(name).toHaveAttribute('aria-invalid', 'true');
  await name.fill('Sam');
  await phone.fill('+91 98765 43210');                      // a pasted +91 number is understood
  await expect(phone).toHaveValue('9876543210');
  await page.getByRole('button', { name: /^Place Order/ }).click();
  // Then the table, once
  await expect(page.getByRole('heading', { name: 'Where are you sitting?' })).toBeVisible();
  await page.getByPlaceholder('e.g. 5 or Table 5').fill('2');
  await page.getByRole('button', { name: '2', exact: true }).click();     // pick it from the list
  await page.getByRole('button', { name: 'Confirm & Continue' }).click();
  await page.getByRole('button', { name: /^Place Order/ }).click();
  await page.getByRole('button', { name: 'Yes, Place Order' }).click();
  await page.waitForURL(/\/confirmation/);
  const [o] = await q('SELECT customer_name, customer_phone, table_number FROM orders WHERE cafe_id = $1', [c.cafe.id]);
  expect(o.customer_name).toBe('Sam');
  expect(o.customer_phone.replace(/\D/g, '')).toMatch(/9876543210$/);
  expect(o.table_number).toMatch(/2$/);

  // A second round remembers the table: no asking again
  await page.goto(`/cafe/${c.slug}/menu`);
  await page.getByRole('textbox', { name: /Search dishes/ }).fill('Cold Coffee');
  await page.getByRole('button', { name: 'ADD Cold Coffee' }).click();
  await page.getByRole('button', { name: /View Cart/ }).click();
  await expect(page.getByText('Table not chosen yet')).toHaveCount(0);
  await page.getByRole('button', { name: /^Place Order/ }).click();
  await expect(page.getByRole('heading', { name: 'Where are you sitting?' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Yes, Place Order' }).click();
  await page.waitForURL(/\/confirmation/);
  await expect.poll(async () => (await q('SELECT table_number FROM orders WHERE cafe_id = $1 ORDER BY created_at', [c.cafe.id])).map((r) => r.table_number.replace(/\D/g, '')))
    .toEqual(['2', '2']);
});

test('after closing the waitlist pop-up the café page still shows the place in line', async ({ page }) => {
  const c = await seedCafe();
  await page.goto(`/cafe/${c.slug}`);
  await page.getByRole('button', { name: /Join Waitlist/i }).click();
  await page.locator('#ce-field-1126').fill('Riya');
  await page.getByRole('button', { name: /Join/ }).last().click();
  await expect(page.getByText(/You are #1 in line/).first()).toBeVisible();
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByTestId('my-waitlist')).toContainText('You are #1 in line');
  await page.reload();
  await expect(page.getByTestId('my-waitlist')).toContainText('You are #1 in line');
});

test('a wrong number on the entry screen is still pointed out', async ({ page }) => {
  const c = await seedCafe();
  await page.goto(`/cafe/${c.slug}?table=1&t=${c.tables['1'].qr_token}`);
  await page.locator('#entry-phone').fill('12345678');      // 8 digits: "+91 " must not count towards 10
  await page.getByRole('button', { name: /View Menu/ }).click();
  await expect(page).not.toHaveURL(/\/menu/);
  await expect(page.getByText('Please enter your mobile number')).toBeVisible();
});

test('cancel needs a second tap, says "Order cancelled", and Back never lands on an empty cart', async ({ page }) => {
  const c = await seedCafe();
  const order = await orderViaUi(page, c);
  await page.getByRole('heading', { name: 'Order Placed!' }).click();
  await page.getByRole('button', { name: 'Cancel Order' }).click();
  await page.waitForTimeout(500);
  expect((await q('SELECT status FROM orders WHERE id = $1', [order.id]))[0].status).toBe('pending');
  await page.getByRole('button', { name: 'Keep order' }).click();
  await page.getByRole('button', { name: 'Cancel Order' }).click();
  await page.getByRole('button', { name: 'Yes, cancel' }).click();
  await expect(page.getByRole('heading', { name: 'Order cancelled' })).toBeVisible();
  await expect(page.getByText('We hope you had a great experience')).toHaveCount(0);
  await expect.poll(async () => (await q('SELECT status FROM orders WHERE id = $1', [order.id]))[0].status).toBe('cancelled');
  await page.goBack();
  await expect(page).not.toHaveURL(/\/cart/);
  await expect(page.getByText('Your cart is empty')).toHaveCount(0);
});

test('a dish that sells out while in the cart is marked and removed in one tap', async ({ page }) => {
  const c = await seedCafe();
  const { token } = await login(c.cafe.email);
  await toCart(page, c, ['Paneer Tikka', 'Cold Coffee']);
  expect((await api('PATCH', `/menu/items/${c.item['Paneer Tikka'].id}/availability`, { token, body: { is_available: false } })).status).toBe(200);
  await expect(page.getByText('Sold out', { exact: true })).toBeVisible(); // live, before tapping Place Order
  await page.getByRole('button', { name: 'Remove sold-out item' }).click();
  await expect(page.getByText('Paneer Tikka')).toHaveCount(0);
  await page.getByRole('button', { name: /^Place Order/ }).click();
  await page.getByRole('button', { name: 'Yes, Place Order' }).click();
  await page.waitForURL(/\/confirmation/);
  const [o] = await q('SELECT total_amount FROM orders WHERE cafe_id = $1', [c.cafe.id]);
  expect(Number(o.total_amount)).toBe(120);
});

test('once food is served the tracking card no longer says it is being prepared', async ({ page }) => {
  const c = await seedCafe();
  const order = await orderViaUi(page, c);
  const { token } = await login(c.cafe.email);
  await advance(token, order.id, 'confirmed');
  await expect(page.getByText(/The café has accepted it, so it can no longer be cancelled/)).toBeVisible();
  await expect(page.getByTestId('track-headline')).toHaveText('Order accepted');
  await advance(token, order.id, 'served');
  await expect(page.getByText('Served').first()).toBeVisible();
  await expect(page.getByTestId('track-headline')).toHaveText('Enjoy your meal');
  await expect(page.getByText(/can no longer be cancelled/)).toHaveCount(0);
});

test('the customer\'s note is on the cashier\'s order card, not only inside the order', async ({ page }) => {
  const c = await seedCafe();
  await placeOrder(c.slug, [c.item['Paneer Tikka'].id], { table_token: c.tables['1'].qr_token, notes: 'Allergy: peanuts' });
  await signIn(page, c.cafe.email);
  await page.goto('/owner/orders');
  await expect(page.getByTestId('order-note')).toHaveText('Note: Allergy: peanuts');
});
