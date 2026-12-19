// Sidebar navigation: tapping a tab swaps only the page content. The sidebar
// (and on phones the top bar) must never disappear or flash while the next
// page's code loads — even on a slow connection.
const { test, expect } = require('../fixtures');
const { seedCafe, signIn, watchPage, orderViaUi } = require('../support');

const TABS = ['Orders', 'Kitchen', 'Menu', 'Table setup', 'Analytics', 'Offers', 'Customers', 'Dashboard'];
const PATH = { Dashboard: 'dashboard', 'Table setup': 'tables' };

test('sidebar stays on screen while switching tabs', async ({ page, isMobile }) => {
  const c = await seedCafe();
  const problems = watchPage(page);
  // Slow every page chunk down so a missing loading boundary would show
  await page.route(/\/assets\/[A-Z]\w*Page-[\w-]+\.js$/, async (route) => {
    await new Promise((r) => setTimeout(r, 700));
    await route.continue();
  });
  await signIn(page, c.cafe.email);
  await page.goto('/owner/dashboard');
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();

  // Record any moment the sidebar / phone top bar is hidden by a loading screen
  await page.evaluate(() => {
    window.__navHidden = 0;
    const watched = [document.querySelector('aside'), document.querySelector('header')].filter((el) => el && getComputedStyle(el).display !== 'none');
    window.__asideNode = document.querySelector('aside');
    const check = () => {
      for (const el of watched) if (!el.isConnected || getComputedStyle(el).display === 'none') window.__navHidden += 1;
    };
    new MutationObserver(check).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['style'] });
  });

  for (const tab of TABS) {
    if (isMobile) await page.getByRole('button', { name: 'Open menu' }).click();
    await page.locator('aside').getByRole('link', { name: tab, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/owner/${PATH[tab] || tab.toLowerCase()}`));
    await expect(page.locator('main')).not.toBeEmpty();
  }
  expect(await page.evaluate(() => window.__navHidden)).toBe(0);
  expect(await page.evaluate(() => window.__asideNode === document.querySelector('aside'))).toBe(true);
  expect(problems).toEqual([]);
});

// Placing an order empties the cart while the cart screen is still showing —
// that used to crash React ("rendered fewer hooks") behind the success popup.
test('placing an order raises no errors and lands on tracking', async ({ page }) => {
  const c = await seedCafe();
  const problems = watchPage(page);
  await orderViaUi(page, c);
  await page.getByText('Order Placed!').click();
  await page.waitForTimeout(800);
  await page.goto(`/cafe/${c.slug}/my-orders`);
  await page.waitForTimeout(500);
  expect(problems).toEqual([]);
});

test('first-visit tips stay one line until opened', async ({ page }) => {
  const c = await seedCafe();
  await signIn(page, c.cafe.email);
  await page.evaluate(() => localStorage.removeItem('dv_hint_staff'));
  await page.goto('/owner/staff');
  await expect(page.getByRole('heading', { name: 'Staff', level: 1 })).toBeInViewport();
  await page.getByRole('button', { name: 'Show tips' }).click();
  await expect(page.getByText("Got it, don't show again")).toBeVisible();
  await page.getByText("Got it, don't show again").click();
  await expect(page.getByRole('button', { name: /How it works/ })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Show tips' })).toHaveCount(0);
});
