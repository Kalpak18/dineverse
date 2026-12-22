// Important actions ask first, and notifications come in from the right.
const { test, expect } = require('../fixtures');
const { seedCafe, signIn, placeOrder, q } = require('../support');

const ask = (page) => page.getByRole('alertdialog');
const isPhone = (page) => page.viewportSize().width < 768;
// Gap to the right edge; 999 while any of it is still off the screen
const gapRight = async (page, loc) => {
  const box = await loc.boundingBox(); const { width } = page.viewportSize();
  const gap = box ? width - (box.x + box.width) : -999;
  return gap < -1 || box.x < 0 ? 999 : gap;
};

test('log out asks first: Cancel and Esc stay, Log out leaves', async ({ page }) => {
  const c = await seedCafe();
  await signIn(page, c.cafe.email);
  await page.goto('/owner/orders');
  const start = async () => {
    if (isPhone(page)) await page.getByRole('button', { name: 'Open menu' }).click();
    await page.getByRole('button', { name: 'Log out' }).locator('visible=true').first().click();
  };
  await start();
  await expect(ask(page)).toContainText('Log out?');
  await expect(ask(page).getByRole('button', { name: 'Cancel' })).toBeFocused();   // Enter never logs out by accident
  await page.screenshot({ path: `test-results/confirm-${page.viewportSize().width}.png` });
  await page.keyboard.press('Escape');
  await expect(ask(page)).toHaveCount(0);
  expect(await page.evaluate(() => !!localStorage.getItem('dineverse_token'))).toBe(true);
  await page.goto('/owner/orders');
  await start();
  await ask(page).getByRole('button', { name: 'Log out' }).click();
  await page.waitForURL(/\/owner\/login/);
});

test('closing the café asks first; opening does not', async ({ page }) => {
  const c = await seedCafe();
  await signIn(page, c.cafe.email);
  await page.goto('/owner/orders');
  const sw = page.getByRole('switch', { name: 'Café open for orders' }).locator('visible=true').first();
  const isOpen = async () => (await q('SELECT is_open FROM cafes WHERE id = $1', [c.cafe.id]))[0].is_open;
  await sw.click();
  await ask(page).getByRole('button', { name: 'Cancel' }).click();
  expect(await isOpen()).toBe(true);
  await sw.click();
  await ask(page).getByRole('button', { name: 'Close café' }).click();
  await expect.poll(isOpen).toBe(false);
  await sw.click();
  await expect.poll(isOpen).toBe(true);
  await expect(ask(page)).toHaveCount(0);
});

test('changing the UPI ID shows both IDs and asks first', async ({ page }) => {
  const c = await seedCafe();
  await q("UPDATE cafes SET upi_id = 'old@upi', phone = '9876543210' WHERE id = $1", [c.cafe.id]);
  await signIn(page, c.cafe.email);
  await page.goto('/owner/profile');
  const upi = async () => (await q('SELECT upi_id FROM cafes WHERE id = $1', [c.cafe.id]))[0].upi_id;
  const field = page.getByPlaceholder('yourcafe@upi');
  await expect(page.getByRole('heading', { name: 'Café Profile' })).toBeVisible();
  for (const tab of await page.locator('main button').allTextContents()) {
    if (await field.count()) break;
    if (/contact|payment|billing|tax|gst|business/i.test(tab)) await page.locator('main button', { hasText: tab }).first().click();
  }
  await expect(field).toHaveValue('old@upi');
  await field.fill('new@upi');
  const save = page.locator('main').getByRole('button', { name: /^Save/ }).locator('visible=true').first();
  await save.click();
  await expect(ask(page)).toContainText('new@upi');
  await expect(ask(page)).toContainText('old@upi');
  await ask(page).getByRole('button', { name: 'Cancel' }).click();
  expect(await upi()).toBe('old@upi');
  await save.click();
  await ask(page).getByRole('button', { name: 'Change' }).click();
  await expect.poll(upi).toBe('new@upi');
});

test('a new order pops up on the right, on the Orders screen and on others; the panel opens from the right', async ({ page }) => {
  const c = await seedCafe();
  await signIn(page, c.cafe.email);
  const order = () => placeOrder(c.slug, [c.item['Cold Coffee'].id], { table_token: c.tables['1'].qr_token });

  await page.goto('/owner/orders');
  await page.waitForLoadState('networkidle');
  await order();
  const card = page.getByRole('status').filter({ hasText: 'from Asha' });
  await expect(card).toHaveCount(1);
  await expect(card).toBeVisible();
  await expect.poll(() => gapRight(page, card)).toBeLessThan(40);
  await page.screenshot({ path: `test-results/notice-orders-${page.viewportSize().width}.png` });

  await page.goto('/owner/menu');
  await page.waitForLoadState('networkidle');
  await order();
  await expect(card).toHaveCount(1);                 // one, though the phone and desktop bells are both mounted
  await expect.poll(() => gapRight(page, card)).toBeLessThan(40);
  await page.screenshot({ path: `test-results/notice-menu-${page.viewportSize().width}.png` });

  await page.getByRole('button', { name: 'Notifications', exact: true }).locator('visible=true').first().click();
  const panel = page.getByRole('dialog', { name: 'Notifications' });
  await expect(panel).toContainText('from Asha');
  await expect(panel).not.toContainText('NaN');
  await expect(card).toHaveCount(0);                 // the pop-up never covers the open panel
  await expect.poll(() => gapRight(page, panel)).toBeLessThan(2);
  expect((await panel.boundingBox()).height).toBeGreaterThan(page.viewportSize().height - 2);
  await page.waitForTimeout(350);
  await page.screenshot({ path: `test-results/panel-${page.viewportSize().width}.png` });
  await panel.getByRole('button', { name: 'View' }).first().click();
  await page.waitForURL(/\/owner\/orders/);
  await expect(panel).toHaveCount(0);
});
