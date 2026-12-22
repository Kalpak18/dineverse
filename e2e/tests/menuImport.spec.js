// Menu import: the screen shows the sheet format, and the template it hands
// out imports exactly as shown.
const fs = require('fs');
const { test, expect } = require('../fixtures');
const { seedCafe, signIn, q } = require('../support');

test('owner sees the sheet format, downloads it and imports it', async ({ page }) => {
  const c = await seedCafe();
  await signIn(page, c.cafe.email);
  await page.goto('/owner/menu');
  await page.getByRole('button', { name: 'More options' }).click();
  await page.getByRole('menuitem', { name: 'Import from CSV' }).click();

  const format = page.getByTestId('sheet-format');
  await expect(format.getByRole('columnheader', { name: 'name', exact: true })).toBeVisible();
  await expect(format).toContainText('Write veg or non-veg');
  await page.screenshot({ path: test.info().outputPath('format.png') });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  // A sheet with the wrong heading: says what is missing and keeps the format in view
  const input = page.locator('#csv-file');
  await input.setInputFiles({ name: 'bad.csv', mimeType: 'text/csv', buffer: Buffer.from('food,price\nTea,20\n') });
  await expect(page.getByRole('alert')).toHaveText('Missing required column: name');
  await expect(format).toBeVisible();

  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download template' }).click()]);
  await input.setInputFiles({ name: 'menu.csv', mimeType: 'text/csv', buffer: fs.readFileSync(await dl.path()) });
  await expect(format).toBeHidden();
  await page.getByRole('button', { name: 'Import 4 items' }).click();
  await expect(page.getByText(/4 added, 0 updated/)).toBeVisible();
  const rows = await q(
    `SELECT m.name, m.price::float, m.is_veg, m.tags, k.name AS category FROM menu_items m JOIN categories k ON k.id = m.category_id
     WHERE m.cafe_id = $1 AND k.name IN ('South Indian', 'Starters', 'Pizzas') ORDER BY m.price`, [c.cafe.id]);
  expect(rows).toEqual([
    { name: 'Masala Dosa', price: 140, is_veg: true, tags: ['spicy', 'bestseller'], category: 'South Indian' },
    { name: 'Margherita Pizza (8 inch)', price: 199, is_veg: true, tags: [], category: 'Pizzas' },
    { name: 'Margherita Pizza (10 inch)', price: 249, is_veg: true, tags: [], category: 'Pizzas' },
    { name: 'Chicken 65', price: 260, is_veg: false, tags: ['spicy'], category: 'Starters' },
  ]);
});
