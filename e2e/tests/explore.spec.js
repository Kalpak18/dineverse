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

// A customer in Vasind: a café 0.3 km away must come before one 69 km away
// near Mumbai, even when the phone is slow to give its location.
const VASIND = { latitude: 19.4085, longitude: 73.2645 };
async function twoTowns() {
  const tag = `${Date.now()}${Math.random().toString(36).slice(2, 5)}`;
  const { q } = require('../support');
  const near = await seedCafe({ extra: { name: `Vasind Chai ${tag}` } });
  const far = await seedCafe({ extra: { name: `Loveland Cafe ${tag}` } });
  await q('UPDATE cafes SET latitude = 19.4088, longitude = 73.2614 WHERE id = $1', [near.cafe.id]);
  await q('UPDATE cafes SET latitude = 18.9385, longitude = 72.8363 WHERE id = $1', [far.cafe.id]);
  return { near: `Vasind Chai ${tag}`, far: `Loveland Cafe ${tag}` };
}
const order = async (page, a, b) => {
  const names = await page.getByTestId('cafe-card').allInnerTexts();
  return [names.findIndex((t) => t.includes(a)), names.findIndex((t) => t.includes(b))];
};

test('slow GPS: its late answer still puts the nearest café first', async ({ page }, info) => {
  test.skip(info.project.name !== 'phone', 'phone flow');
  test.setTimeout(40000);
  const t = await twoTowns();
  // The quick fix never comes; the precise fix arrives after 9 s (prompt tapped late)
  await page.addInitScript(({ lat, lng }) => {
    try { localStorage.removeItem('dv_explore_loc'); sessionStorage.removeItem('dv_explore_list'); } catch { /* */ }
    navigator.geolocation.getCurrentPosition = (ok, _err, opts) => {
      if (opts && opts.enableHighAccuracy) setTimeout(() => ok({ coords: { latitude: lat, longitude: lng, accuracy: 15 } }), 9000);
    };
  }, { lat: VASIND.latitude, lng: VASIND.longitude });
  await page.goto('/explore');
  await expect(page.getByTestId('location-note')).toContainText('Location is off', { timeout: 12000 });
  await expect(page.getByTestId('location-note')).toHaveCount(0, { timeout: 8000 });   // GPS answered
  await expect.poll(async () => { const [a, b] = await order(page, t.near, t.far); return a >= 0 && b >= 0 && a < b; }).toBe(true);
  await expect(page.getByTestId('cafe-card').filter({ hasText: t.near })).toContainText(/\d+ m|0\.\d km/);
});

test('phone stays silent: the last known spot is used, not a fixed city', async ({ page }, info) => {
  test.skip(info.project.name !== 'phone', 'phone flow');
  test.setTimeout(30000);
  const t = await twoTowns();
  await page.addInitScript(({ lat, lng }) => {
    try {
      sessionStorage.removeItem('dv_explore_list');
      localStorage.setItem('dv_explore_loc', JSON.stringify({ lat, lng, at: Date.now() - 3 * 60 * 60 * 1000 }));  // 3 h old
    } catch { /* */ }
    navigator.geolocation.getCurrentPosition = () => {};
  }, { lat: VASIND.latitude, lng: VASIND.longitude });
  await page.goto('/explore');
  await expect(page.getByTestId('location-note')).toContainText('last location', { timeout: 12000 });
  await expect.poll(async () => { const [a, b] = await order(page, t.near, t.far); return a >= 0 && b >= 0 && a < b; }).toBe(true);
});

test('signed-in customers open on Explore; filters are a dropdown', async ({ page }) => {
  await seedCafe();
  await page.addInitScript(() => {
    localStorage.setItem('dineverse_customer_token', 'cookie.e2e');
    localStorage.setItem('dineverse_customer', JSON.stringify({ id: 'c1', name: 'Asha', phone: '9876543210' }));
  });
  await page.goto('/');
  await expect(page).toHaveURL(/\/explore$/);
  await expect(page.getByTestId('cafe-card').first()).toBeVisible({ timeout: 15000 });
  await expect(page.getByTestId('sort-select')).toHaveValue('near');
  await expect(page.getByTestId('filter-menu')).toHaveCount(0);
  await page.getByTestId('filter-button').click();
  const menu = page.getByTestId('filter-menu');
  await expect(menu).toContainText('Open now');
  await expect(menu).toContainText('Delivery');
  // The dropdown fits on a phone screen
  const box = await menu.boundingBox();
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize().width);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByTestId('filter-open').click();
  await page.screenshot({ path: test.info().outputPath('dropdown.png') });
  // With a filter on, the row still fits: nothing sticks out sideways
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByTestId('filter-open').click();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
});

test('visitors who are not signed in still see the homepage', async ({ page }) => {
  await page.goto('/');
  await expect(page).not.toHaveURL(/\/explore/);
});
