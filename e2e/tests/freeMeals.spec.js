// Counter speed + free food: type a dish's short code and press Enter;
// a staff meal goes to the kitchen free and is marked so everywhere.
const { test, expect } = require('../fixtures');
const { seedCafe, signIn, login, api, q } = require('../support');

async function openPad(page) {
  await page.goto('/owner/orders');
  await page.getByRole('button', { name: '＋ New order' }).click();
  return page.getByRole('dialog', { name: 'New order' });
}

test('short codes add dishes from the keyboard; a staff meal is free', async ({ page }, info) => {
  if (info.project.name === 'desktop') await page.setViewportSize({ width: 1180, height: 820 });
  const c = await seedCafe();
  const { token } = await login(c.cafe.email);
  for (const [name, code] of [['Cold Coffee', 'CC'], ['Paneer Tikka', '12']]) {
    const r = await api('PATCH', `/menu/items/${c.item[name].id}`, { token, body: { short_code: code } });
    expect(r.status).toBe(200);
  }
  await signIn(page, c.cafe.email);
  await page.evaluate(() => localStorage.setItem('dv_pad_type', 'takeaway'));
  const pad = await openPad(page);
  await expect(pad.getByRole('button', { name: 'Add Cold Coffee' })).toContainText('CC');
  const search = pad.getByLabel('Search menu');
  await search.fill('cc');
  await search.press('Enter');
  await search.fill('3*12');
  await search.press('Enter');
  await expect(search).toHaveValue('');
  const lines = pad.getByRole('list', { name: 'Order lines' });
  await expect(lines).toContainText('Cold Coffee');
  await expect(lines.getByRole('listitem').filter({ hasText: 'Paneer Tikka' })).toContainText('3');

  await pad.getByRole('group', { name: 'Charge' }).getByRole('button', { name: 'Staff meal' }).click();
  await pad.getByLabel('Free order note').fill('Ravi lunch');
  await expect(pad).toContainText('Staff meal · no charge');
  await expect(pad.getByRole('button', { name: /take payment/ })).toHaveCount(0);
  await pad.getByRole('button', { name: 'Place free order' }).click();
  await expect(pad).toHaveCount(0);

  const [o] = await q('SELECT final_amount::float AS f, total_amount::float AS t, comp_type, comp_note FROM orders WHERE cafe_id = $1', [c.cafe.id]);
  expect(o).toEqual({ f: 0, t: 780, comp_type: 'staff', comp_note: 'Ravi lunch' });
  await expect(page.getByText('Staff meal · free').first()).toBeVisible();
});

test('a cashier cannot give food free', async ({ page }) => {
  const c = await seedCafe({ staff: ['cashier'] });
  await signIn(page, c.staff.cashier.email);
  const pad = await openPad(page);
  await expect(pad.getByLabel('Search menu')).toBeVisible();
  await expect(pad.getByRole('group', { name: 'Charge' })).toHaveCount(0);
});
