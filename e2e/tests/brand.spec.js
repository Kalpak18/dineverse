// The DineVerse logo is visible inside the café dashboard: side menu on
// laptops, top bar on phones.
const { test, expect } = require('../fixtures');
const { seedCafe, signIn } = require('../support');

test('dashboard shows the DineVerse logo', async ({ page }, info) => {
  const c = await seedCafe();
  await signIn(page, c.cafe.email);
  await page.goto('/owner/orders');
  if (info.project.name === 'phone') {
    await expect(page.getByTestId('topbar-brand')).toBeVisible();
  } else {
    await expect(page.getByTestId('dashboard-brand').getByAltText('DineVerse')).toBeVisible();
  }
});
