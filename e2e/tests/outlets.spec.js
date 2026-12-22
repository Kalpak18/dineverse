// Owner adds a branch, finds the menu already there, and moves between the two.
const { test, expect } = require('../fixtures');
const { seedCafe, signIn, q } = require('../support');

test('owner adds an outlet and switches to it', async ({ page }) => {
  const c = await seedCafe();
  const name = `Bandra ${test.info().project.name} ${Date.now()}`;
  await signIn(page, c.cafe.email);
  await page.goto('/owner/profile');
  await page.getByRole('button', { name: 'Account', exact: true }).click();
  await page.getByRole('button', { name: '+ Add Outlet' }).click();
  await page.getByPlaceholder('e.g. The Coffee House — Bandra').fill(name);
  await page.screenshot({ path: test.info().outputPath('form.png') });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('button', { name: 'Create Outlet' }).click();
  await expect(page.getByText(/added with 3 menu items/)).toBeVisible();

  await page.getByRole('button', { name: 'Switch', exact: true }).click();
  await expect(page).toHaveURL(/\/owner\/dashboard/);
  await page.goto('/owner/menu');
  await expect(page.locator('[data-testid="menu-item-row"][data-item="Cold Coffee"]')).toBeVisible();
  const [o] = await q('SELECT id FROM cafes WHERE parent_cafe_id = $1 AND name = $2', [c.cafe.id, name]);
  await page.getByRole('switch', { name: 'Cold Coffee available' }).click();
  await expect.poll(async () => (await q(`SELECT is_available FROM menu_items WHERE cafe_id = $1 AND name = 'Cold Coffee'`, [o.id]))[0].is_available).toBe(false);
  expect((await q(`SELECT is_available FROM menu_items WHERE cafe_id = $1 AND name = 'Cold Coffee'`, [c.cafe.id]))[0].is_available).toBe(true);

  await page.goto('/owner/profile');
  await page.getByRole('button', { name: 'Account', exact: true }).click();
  await expect(page.getByText(/All outlets use the main café/)).toBeVisible();
});
