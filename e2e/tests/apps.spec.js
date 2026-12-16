// Three apps, three addresses (www / business. / rider.), like production:
// each has its own installable app, its own logins, and links between them
// land in the right app — printed table QR codes must always open the
// customer app.
const { test, expect, ORIGIN } = require('../fixtures');
const { seedCafe, signIn } = require('../support');

const CUSTOMER = `http://localhost:${Number(process.env.E2E_WEB_PORT || 4610)}`;
const host = (page) => new URL(page.url()).host;
const manifestOf = (page) => page.locator('link[rel="manifest"]').getAttribute('href');

test('each app is its own installable app on its own address', async ({ page }, info) => {
  test.skip(info.project.name !== 'phone', 'addresses are the same on every screen size');

  await page.goto(`${CUSTOMER}/`);
  expect(await manifestOf(page)).toBe('/site.webmanifest');

  await page.goto(`${ORIGIN.business}/`);            // opening the app goes to work / sign-in
  await expect(page).toHaveURL(`${ORIGIN.business}/owner/login`);
  expect(await manifestOf(page)).toBe('/business.webmanifest');
  await expect(page).toHaveTitle(/DineVerse Business/);

  await page.goto(`${ORIGIN.rider}/`);
  await expect(page).toHaveURL(/rider\.localhost:\d+\/rider\/(jobs|login)/);
  expect(await manifestOf(page)).toBe('/rider.webmanifest');
  await expect(page).toHaveTitle(/DineVerse Rider/);

  for (const [file, start] of [['site', '/explore'], ['business', '/owner'], ['rider', '/rider/jobs']]) {
    const m = await (await page.request.get(`${CUSTOMER}/${file}.webmanifest`)).json();
    expect(m.start_url).toBe(start);
    expect(m.icons.some((i) => i.purpose === 'maskable')).toBe(true);
  }
});

test('old links and links into another app land in the right app', async ({ page }, info) => {
  test.skip(info.project.name !== 'phone', 'addresses are the same on every screen size');
  const c = await seedCafe();

  // Bookmarks from the single-app days
  await page.goto(`${CUSTOMER}/owner/orders`);
  await expect(page).toHaveURL(`${ORIGIN.business}/owner/login`);
  await page.goto(`${CUSTOMER}/rider/login`);
  await expect(page).toHaveURL(`${ORIGIN.rider}/rider/login`);
  await page.goto(`${CUSTOMER}/admin/login`);
  await expect(page).toHaveURL(`${ORIGIN.business}/admin/login`);

  // A café link opened in the Business or Rider app goes to the customer app
  await page.goto(`${ORIGIN.business}/cafe/${c.slug}`);
  await expect(page).toHaveURL(`${CUSTOMER}/cafe/${c.slug}`);
  await expect(page.getByText('Spice Route').first()).toBeVisible();
  await page.goto(`${ORIGIN.rider}/cafe/${c.slug}?table=1`);
  await expect(page).toHaveURL(`${CUSTOMER}/cafe/${c.slug}?table=1`);

  // Landing page: café owners start on the Business app
  await page.goto(`${CUSTOMER}/`);
  await page.getByRole('button', { name: 'Start 30-Day Free Trial' }).click();
  await expect(page).toHaveURL(`${ORIGIN.business}/owner/register`);
});

test('logins stay in their own app; QR codes and links point to the right app', async ({ page, context }, info) => {
  test.skip(info.project.name !== 'desktop', 'owner screens');
  const c = await seedCafe();
  await signIn(page, c.cafe.email);
  expect(host(page)).toBe(new URL(ORIGIN.business).host);

  // The staff login lives only on the Business address
  const shop = await context.newPage();
  await shop.goto(`${CUSTOMER}/cafe/${c.slug}`);
  expect(await shop.evaluate(() => localStorage.getItem('dineverse_token'))).toBeNull();
  await shop.close();

  // Menu link and QR on the dashboard open the customer app
  await page.goto('/owner/dashboard');
  await expect(page.getByText(`${CUSTOMER}/cafe/${c.slug}`).first()).toBeVisible();

  // A table's printed QR code opens the customer app, with the table's secret
  await page.goto('/owner/tables');
  await page.getByRole('button', { name: 'Setup' }).click();
  await page.getByRole('button', { name: 'Show QR code for 1' }).first().click();
  await expect(page.getByText(`${CUSTOMER}/cafe/${c.slug}?table=1&t=${c.tables['1'].qr_token}`)).toBeVisible();
});
