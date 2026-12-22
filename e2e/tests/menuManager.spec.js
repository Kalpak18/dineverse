// Owner menu manager: sold-out switch, inline price edit, add (with the
// section's category prefilled), validation, edit, delete, category reorder.
const { test, expect } = require('../fixtures');
const { seedCafe, signIn, q, watchPage } = require('../support');

test('owner runs the menu day-to-day without leaving the list', async ({ page }) => {
  const c = await seedCafe({ extra: { name: 'Brew & Bloom' } });
  const problems = watchPage(page);
  const item = async (name) => (await q('SELECT * FROM menu_items WHERE cafe_id = $1 AND name = $2', [c.cafe.id, name]))[0];

  await signIn(page, c.cafe.email);
  await page.goto('/owner/menu');
  const row = (name) => page.locator(`[data-testid="menu-item-row"][data-item="${name}"]`);
  await expect(row('Cold Coffee')).toBeVisible();

  // Sold out with one tap, and back again
  const sw = page.getByRole('switch', { name: 'Cold Coffee available' });
  await sw.click();
  await expect(sw).toHaveAttribute('aria-checked', 'false');
  await expect.poll(async () => (await item('Cold Coffee')).is_available).toBe(false);
  await expect(page.getByTestId('menu-summary')).toContainText('1 sold out');
  await page.getByRole('button', { name: /Sold out 1/ }).click();
  await expect(page.locator('[data-testid="menu-item-row"]')).toHaveCount(1);
  await page.getByRole('button', { name: 'Clear' }).click();
  await sw.click();
  await expect.poll(async () => (await item('Cold Coffee')).is_available).toBe(true);

  // Price straight from the list: Enter saves, Escape cancels
  await page.getByRole('button', { name: /Change price of Cold Coffee/ }).click();
  await page.getByLabel('Price for Cold Coffee').fill('135');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: /Change price of Cold Coffee, now ₹135/ })).toBeVisible();
  expect(Number((await item('Cold Coffee')).price)).toBe(135);
  await page.getByRole('button', { name: /Change price of Cold Coffee/ }).click();
  await page.getByLabel('Price for Cold Coffee').fill('999');
  await page.keyboard.press('Escape');
  expect(Number((await item('Cold Coffee')).price)).toBe(135);

  // Add from a section: its category is already chosen; missing fields are explained
  await page.getByRole('button', { name: 'Add item to Drinks' }).click();
  const sheet = page.getByRole('dialog', { name: 'New item' });
  await sheet.getByRole('button', { name: 'Add item' }).click();
  await expect(sheet.getByText('Add a name')).toBeVisible();
  await expect(sheet.getByText('Choose veg or non-veg')).toBeVisible();
  await sheet.getByLabel('Name', { exact: true }).fill('Masala Chai');
  await sheet.getByLabel('Price', { exact: true }).fill('60');
  await sheet.getByRole('radio', { name: /^Veg$/ }).click();
  await sheet.getByRole('button', { name: 'Sizes & variants' }).click();
  await sheet.getByRole('button', { name: 'Add a size' }).click();
  await sheet.getByLabel('Size 1 name').fill('Cutting');
  await sheet.getByLabel('Size 1 price').fill('40');
  await sheet.getByRole('button', { name: 'Add item' }).click();
  await expect(sheet).toBeHidden();
  await expect(row('Masala Chai')).toBeVisible();
  const chai = await item('Masala Chai');
  const [drinks] = await q("SELECT id FROM categories WHERE cafe_id = $1 AND name = 'Drinks'", [c.cafe.id]);
  expect(chai.category_id).toBe(drinks.id);
  expect(chai.is_veg).toBe(true);
  const variants = await q('SELECT name, price FROM item_variants WHERE item_id = $1', [chai.id]);
  expect(variants.map((v) => [v.name, Number(v.price)])).toEqual([['Cutting', 40]]);

  // Edit by tapping the row; the variant is still there
  await page.getByRole('button', { name: 'Edit Masala Chai' }).click();
  const edit = page.getByRole('dialog', { name: 'Masala Chai' });
  await expect(edit.getByLabel('Size 1 name')).toHaveValue('Cutting');
  await edit.getByLabel('Description').fill('Ginger, cardamom');
  await edit.getByRole('button', { name: 'Save changes' }).click();
  await expect(edit).toBeHidden();
  expect((await item('Masala Chai')).description).toBe('Ginger, cardamom');

  // Delete lives inside the editor
  await page.getByRole('button', { name: 'Edit Masala Chai' }).click();
  await page.getByRole('dialog', { name: 'Masala Chai' }).getByRole('button', { name: 'Delete item' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
  await expect(row('Masala Chai')).toHaveCount(0);
  expect(await item('Masala Chai')).toBeUndefined();

  // Categories: reorder with the arrows; customers get the new order
  await page.getByRole('tab', { name: /Categories/ }).click();
  await page.getByRole('button', { name: 'Move Mains up' }).click();
  await expect.poll(async () => (await q(
    'SELECT name FROM categories WHERE cafe_id = $1 AND parent_id IS NULL ORDER BY display_order, name', [c.cafe.id]
  )).map((r) => r.name)).toEqual(['Mains', 'Drinks']);

  expect(problems).toEqual([]);
});
