// Three apps, three addresses (www / business. / rider.), like production:
// each has its own installable app, its own logins, and links between them
// land in the right app — printed table QR codes must always open the
// customer app.
const { test, expect, ORIGIN } = require('../fixtures');
const { seedCafe, signIn } = require('../support');

const CUSTOMER = `http://localhost:${Number(process.env.E2E_WEB_PORT || 4610)}`;
const host = (page) => new URL(page.url()).host;
// Plain requests (not the browser) can't resolve *.localhost on every machine
// (Linux CI): send them to localhost and name the address in the Host header.
const fetchAt = (request, origin, pathname) => {
  const u = new URL(origin);
  return request.get(`${CUSTOMER}${pathname}`, { headers: { host: u.host } });
};
const manifestOf = (page) => page.locator('link[rel="manifest"]').getAttribute('href');

test('each app is its own installable app on its own address', async ({ page }, info) => {
  test.skip(info.project.name !== 'phone', 'addresses are the same on every screen size');

  // Each address has its own home page for the people it serves
  await page.goto(`${CUSTOMER}/`);
  expect(await manifestOf(page)).toBe('/site.webmanifest');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Order from your table');
  await expect(page).toHaveTitle(/Scan, Order/);

  await page.goto(`${ORIGIN.business}/`);
  await expect(page).toHaveURL(`${ORIGIN.business}/`);
  expect(await manifestOf(page)).toBe('/business.webmanifest');
  await expect(page).toHaveTitle(/DineVerse Business/);
  await expect(page.getByRole('button', { name: 'Start Free', exact: true }).last()).toBeVisible();

  await page.goto(`${ORIGIN.rider}/`);
  await expect(page).toHaveURL(`${ORIGIN.rider}/`);
  expect(await manifestOf(page)).toBe('/rider.webmanifest');
  await expect(page).toHaveTitle(/DineVerse Rider/);
  await page.getByRole('link', { name: 'Join as a rider' }).first().click();
  await expect(page).toHaveURL(`${ORIGIN.rider}/rider/register`);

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

  // Customer home → DineVerse Business home → sign up
  await page.goto(`${CUSTOMER}/`);
  await page.getByRole('link', { name: /Own a café or restaurant/ }).click();
  await expect(page).toHaveURL(`${ORIGIN.business}/`);
  await page.getByRole('button', { name: 'Start Free', exact: true }).last().click();
  await expect(page).toHaveURL(`${ORIGIN.business}/owner/register`);
});

test('Google sees each address on its own: robots, sitemap, page addresses', async ({ page, request }, info) => {
  test.skip(info.project.name !== 'phone', 'addresses are the same on every screen size');
  const robots = async (origin) => (await (await fetchAt(request, origin, '/robots.txt')).text());
  expect(await robots(CUSTOMER)).toContain('Sitemap: https://www.dine-verse.com/sitemap.xml');
  expect(await robots(ORIGIN.business)).toContain('Sitemap: https://business.dine-verse.com/sitemap.xml');
  expect(await robots(ORIGIN.business)).toContain('Disallow: /owner/');
  expect(await robots(ORIGIN.rider)).toContain('Sitemap: https://rider.dine-verse.com/sitemap.xml');
  for (const [origin, home] of [[CUSTOMER, 'https://www.dine-verse.com/'], [ORIGIN.business, 'https://business.dine-verse.com/'], [ORIGIN.rider, 'https://rider.dine-verse.com/']]) {
    const res = await fetchAt(request, origin, '/sitemap.xml');
    expect(res.headers()['content-type']).toMatch(/xml/);
    expect(await res.text()).toContain(`<loc>${home}</loc>`);
  }

  // One canonical per page, and it is that page (not the homepage)
  const canonical = page.locator('link[rel="canonical"]');
  await page.goto(`${CUSTOMER}/explore`);
  await expect(canonical).toHaveCount(1);
  await expect(canonical).toHaveAttribute('href', `${CUSTOMER}/explore`);
  await page.goto(`${ORIGIN.business}/`);
  await expect(canonical).toHaveCount(1);
  await expect(canonical).toHaveAttribute('href', 'https://business.dine-verse.com/');
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /^index/);
  await page.goto(`${ORIGIN.rider}/privacy`);           // shared pages point at the www copy
  await expect(canonical).toHaveAttribute('href', `${CUSTOMER}/privacy`);
});

test('logins stay in their own app; QR codes and links point to the right app', async ({ page, context }, info) => {
  test.skip(info.project.name !== 'desktop', 'owner screens');
  const c = await seedCafe();
  await signIn(page, c.cafe.email);
  expect(host(page)).toBe(new URL(ORIGIN.business).host);

  // Signed in, the Business home goes straight to work
  await page.goto(`${ORIGIN.business}/`);
  await expect(page).toHaveURL(/\/owner\/(dashboard|orders)/);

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

test('business home: price compared plainly, FAQ opens, plans with their monthly maximum, no online-payment promise', async ({ page }) => {
  await page.goto(`${ORIGIN.business}/`);
  await expect(page.getByTestId('pricing-compare')).toContainText('No base plan');
  await expect(page.getByTestId('pricing-tiers')).toContainText('Never more than ₹1,499 a month');
  await expect(page.getByRole('heading', { name: 'Starter' })).toBeVisible();
  await expect(page.getByText(/Secured by Razorpay/)).toHaveCount(0);
  await page.getByText('What hardware do I need?').click();
  await expect(page.getByText(/Any phone, tablet or laptop/)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
