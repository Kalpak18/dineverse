// Menu design: the owner picks a look, customers get it on the entry screen
// and the menu, ordering still works, and the Google Fonts it loads pass CSP.
const { test, expect } = require('../fixtures');
const { seedCafe, signIn, q, watchPage } = require('../support');

test('owner saves Noir + Menu card; the customer menu follows and still orders', async ({ page, browser }) => {
  const c = await seedCafe({ extra: { name: 'Brew & Bloom' } });

  await signIn(page, c.cafe.email);
  await page.goto('/owner/menu-design');
  await page.getByRole('button', { name: /^Aa .*Noir/ }).click();
  await page.getByRole('radio', { name: /Menu card/ }).click();
  await page.getByRole('button', { name: 'Save design' }).first().click();
  await expect(page.getByText('Menu design saved')).toBeVisible();
  const [row] = await q('SELECT menu_style FROM cafes WHERE id = $1', [c.cafe.id]);
  expect(row.menu_style).toEqual({ preset: 'noir', layout: 'card' });
  await expect(page.getByRole('button', { name: 'Saved' }).first()).toBeDisabled();

  const ctx = await browser.newContext({ viewport: page.viewportSize() });
  const customer = await ctx.newPage();
  const problems = watchPage(customer);
  await customer.goto(`/cafe/${c.slug}?table=1&t=${c.tables['1'].qr_token}`);
  const bg = () => customer.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--m-bg').trim());
  await expect.poll(bg).toBe('#0f0f10');
  await customer.getByRole('button', { name: 'View Menu →' }).click();

  // Menu card layout: name ···· price, round "+" to add
  await expect(customer.locator('.m-leader').first()).toBeVisible();
  await customer.getByRole('button', { name: 'ADD Cold Coffee' }).click();
  await expect(customer.getByRole('button', { name: /1 item · ₹120/ })).toBeVisible();
  // Dish sheet follows the style too (it portals to <body>)
  await customer.getByRole('button', { name: 'Paneer Tikka' }).first().click();
  await expect(customer.getByRole('dialog', { name: 'Paneer Tikka' })).toBeVisible();
  await customer.keyboard.press('Escape');

  // Leaving the menu drops the café's colours (owner pages stay neutral)
  await customer.goto('/');
  expect(await bg()).toBe('');
  expect(problems).toEqual([]);
  await ctx.close();
});

test('a café that never chose a design gets the Classic look', async ({ page }) => {
  const c = await seedCafe();
  await page.goto(`/cafe/${c.slug}?table=1&t=${c.tables['1'].qr_token}`);
  await page.getByRole('button', { name: 'View Menu →' }).click();
  await expect(page.getByRole('button', { name: 'ADD Cold Coffee' })).toBeVisible();
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--m-accent').trim())).toBe('#ea580c');
  await expect(page.locator('.m-leader')).toHaveCount(0); // photo list, not menu card
});
