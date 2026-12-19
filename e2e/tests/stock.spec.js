// Raw-material stock: add a material, give a dish its recipe, sell it at the
// counter — the stock goes down by itself; buying adds it back.
const { test, expect } = require('../fixtures');
const { seedCafe, signIn, login, api, q } = require('../support');

test('owner adds milk, gives Cold Coffee a recipe, a sale takes it out', async ({ page }) => {
  const c = await seedCafe();
  const { token } = await login(c.cafe.email);
  await signIn(page, c.cafe.email);
  await page.goto('/owner/inventory');
  await expect(page.getByRole('tab', { name: 'Raw materials' })).toHaveAttribute('aria-selected', 'true');

  // Add milk: 2 litres in stock, ₹60 a litre
  await page.getByRole('button', { name: 'Add your first material' }).click();
  let sheet = page.getByRole('dialog', { name: 'Add material' });
  await sheet.getByLabel('Name').fill('Milk');
  await sheet.getByRole('button', { name: 'Liquid (litre / ml)' }).click();
  await sheet.getByLabel('In stock now').fill('2');
  await sheet.getByLabel(/Cost per litre/).fill('60');
  await sheet.getByRole('button', { name: 'Add material' }).click();
  await expect(sheet).toHaveCount(0);
  const milk = page.getByRole('listitem', { name: 'Milk' });
  await expect(milk.getByLabel('In stock')).toHaveText('2 l');

  // Recipe: one Cold Coffee = 200 ml milk
  await page.getByRole('tab', { name: 'Recipes' }).click();
  await page.getByRole('button', { name: 'Recipe for Cold Coffee' }).click();
  sheet = page.getByRole('dialog', { name: 'Cold Coffee' });
  await sheet.getByRole('button', { name: 'Add a material' }).click();
  await sheet.getByLabel('Material').selectOption({ label: 'Milk' });
  await sheet.getByLabel('Amount').fill('200');
  await expect(sheet).toContainText('cost ₹12.00 (10% of price)');
  await expect(sheet).toContainText('can make 10');
  await sheet.getByRole('button', { name: 'Save recipe' }).click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Recipe for Cold Coffee' })).toContainText('can make 10');

  // Two Cold Coffees sold at the counter
  const r = await api('POST', '/orders/staff', { token, body: { order_type: 'takeaway', items: [{ menu_item_id: c.item['Cold Coffee'].id, quantity: 2 }] } });
  expect(r.status).toBe(201);
  const [row] = await q(`SELECT stock::float AS stock FROM ingredients WHERE cafe_id = $1`, [c.cafe.id]);
  expect(row.stock).toBe(1600);

  // Buy 1 litre more, then see it all in the history and the report
  await page.getByRole('tab', { name: 'Raw materials' }).click();
  await page.reload();
  await expect(milk.getByLabel('In stock')).toHaveText('1.6 l');
  await milk.getByRole('button', { name: 'Add stock of Milk' }).click();
  sheet = page.getByRole('dialog', { name: 'Add stock' });
  await sheet.getByLabel('Quantity bought').fill('1');
  await sheet.getByLabel(/Total paid/).fill('65');
  await sheet.getByRole('button', { name: 'Save' }).click();
  await expect(milk.getByLabel('In stock')).toHaveText('2.6 l');
  await milk.getByRole('button', { name: 'History of Milk' }).click();
  await expect(page.getByRole('list', { name: 'Stock history' })).toContainText('Sold · Cold Coffee');
  await page.getByRole('button', { name: 'Close' }).click();

  await page.getByRole('tab', { name: 'Stock report' }).click();
  await expect(page.getByLabel('Spent on stock')).toHaveText('₹65.00');
  await expect(page.getByRole('table', { name: 'Stock movement' })).toContainText('400 ml');
});

test('cancelling an accepted order asks if the food was made; "Yes" keeps the stock used', async ({ page }, info) => {
  if (info.project.name === 'desktop') await page.setViewportSize({ width: 1180, height: 820 });
  const c = await seedCafe();
  const { token } = await login(c.cafe.email);
  const m = await api('POST', '/stock/ingredients', { token, body: { name: 'Milk', unit: 'ml', opening: 1000 } });
  await api('PUT', '/stock/recipes', { token, body: { menu_item_id: c.item['Cold Coffee'].id, lines: [{ ingredient_id: m.body.ingredient.id, quantity: 200 }] } });
  const r = await api('POST', '/orders/staff', { token, body: { order_type: 'takeaway', items: [{ menu_item_id: c.item['Cold Coffee'].id, quantity: 1 }] } });
  expect(r.status).toBe(201);
  await signIn(page, c.cafe.email);
  await page.evaluate(() => localStorage.setItem('dv_orders_tab', 'orders'));
  await page.goto('/owner/orders');
  await page.getByRole('button', { name: 'Cancel order' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Cancel order' });
  await dialog.getByRole('button', { name: 'Customer requested cancellation' }).click();
  const confirm = dialog.getByRole('button', { name: 'Cancel Order', exact: true });
  await expect(confirm).toBeDisabled();
  await dialog.getByRole('button', { name: 'Yes, made' }).click();
  await confirm.click();
  await expect.poll(async () => (await q('SELECT status, cancel_food_made FROM orders WHERE id = $1', [r.body.order.id]))[0])
    .toEqual({ status: 'cancelled', cancel_food_made: true });
  const [row] = await q('SELECT stock::float AS stock FROM ingredients WHERE cafe_id = $1', [c.cafe.id]);
  expect(row.stock).toBe(800);
});
