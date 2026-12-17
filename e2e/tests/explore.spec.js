// Explore: a clear loader while finding the location; Back and refresh show
// the cafés at once (no second "finding your location"); a phone that never
// answers the location request still gets cafés.
const { test, expect } = require('../fixtures');
const { seedCafe } = require('../support');

test('explore loads with a loader; Back and refresh are instant, no location loop', async ({ page }, info) => {
  test.skip(info.project.name !== 'phone', 'phone flow');
  await seedCafe();
  await page.goto('/explore');
  const cards = page.getByTestId('cafe-card');
  await expect(cards.first()).toBeVisible();

  await cards.first().click();
  await expect(page).toHaveURL(/\/cafe\//);
  await page.goBack();
  await expect(cards.first()).toBeVisible({ timeout: 1500 });          // straight back, list kept
  await expect(page.getByTestId('explore-loading')).toHaveCount(0);

  await page.reload();
  await expect(cards.first()).toBeVisible({ timeout: 1500 });
  await expect(page.getByTestId('explore-loading')).toHaveCount(0);
});

test('location never answers: loader, then cafés anyway with a note', async ({ page }, info) => {
  test.skip(info.project.name !== 'phone', 'phone flow');
  test.setTimeout(30000);
  await seedCafe();
  // The phone's location prompt is left unanswered
  await page.addInitScript(() => {
    navigator.geolocation.getCurrentPosition = () => {};
    try { localStorage.removeItem('dv_explore_loc'); sessionStorage.removeItem('dv_explore_list'); } catch { /* */ }
  });
  await page.goto('/explore');
  await expect(page.getByTestId('explore-loading')).toContainText('Finding cafés near you');
  await expect(page.getByTestId('cafe-card').first()).toBeVisible({ timeout: 12000 });
  await expect(page.getByText(/Location is off/)).toBeVisible();
});
