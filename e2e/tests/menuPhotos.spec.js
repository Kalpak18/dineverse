// Bulk dish photos: named after the dish, matched, checked, uploaded.
const { test, expect } = require('../fixtures');
const { seedCafe, signIn, q } = require('../support');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

test('owner uploads many dish photos at once', async ({ page }) => {
  const c = await seedCafe();
  await q(`INSERT INTO menu_items (cafe_id, name, price) VALUES ($1, 'Margherita (8 inch)', 199), ($1, 'Margherita (10 inch)', 249), ($1, 'Secret Special', 99)`, [c.cafe.id]);
  let puts = 0;
  await page.route('https://cafestation2026.s3.ap-south-1.amazonaws.com/**', (r) => {
    if (r.request().method() === 'PUT') puts += 1;
    return r.fulfill({ status: 200, contentType: 'image/png', headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'PUT, GET' }, body: r.request().method() === 'GET' ? PNG : '' });
  });

  await signIn(page, c.cafe.email);
  await page.goto('/owner/menu');
  await page.getByRole('button', { name: 'More options' }).click();
  await page.getByRole('menuitem', { name: 'Upload photos' }).click();
  await page.getByTestId('photo-files').setInputFiles([
    { name: 'cold coffee.png', mimeType: 'image/png', buffer: PNG },
    { name: 'Margherita.png', mimeType: 'image/png', buffer: PNG },
    { name: 'IMG_2041.png', mimeType: 'image/png', buffer: PNG },
    { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('x') },
  ]);
  await expect(page.getByTestId('photo-summary')).toHaveText('2 of 3 photos matched');
  await page.getByLabel('Dish for IMG_2041.png').selectOption({ label: 'Secret Special' });
  await expect(page.getByTestId('photo-summary')).toHaveText('3 of 3 photos matched');
  await page.screenshot({ path: test.info().outputPath('photos.png') });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  await page.getByRole('button', { name: 'Add photos to 4 dishes' }).click();
  await expect(page.getByText('Photos added to 4 dishes').first()).toBeVisible();
  expect(puts).toBe(3);
  const rows = await q(`SELECT name, image_url FROM menu_items WHERE cafe_id = $1 AND image_url LIKE '%/menu-items/%' ORDER BY name`, [c.cafe.id]);
  expect(rows.map((r) => r.name)).toEqual(['Cold Coffee', 'Margherita (10 inch)', 'Margherita (8 inch)', 'Secret Special']);
  expect(rows[1].image_url).toBe(rows[2].image_url);

  // Again: dishes that have a photo keep it unless told to replace
  await page.getByRole('button', { name: 'Done' }).click();
  await page.getByRole('button', { name: 'More options' }).click();
  await page.getByRole('menuitem', { name: 'Upload photos' }).click();
  await page.getByTestId('photo-files').setInputFiles([{ name: 'Cold Coffee.png', mimeType: 'image/png', buffer: PNG }]);
  await expect(page.getByRole('button', { name: 'Add photos', exact: true })).toBeDisabled();
  await page.getByLabel(/Replace the photo on 1 dish/).check();
  await expect(page.getByRole('button', { name: 'Add photos to 1 dish' })).toBeEnabled();
});
