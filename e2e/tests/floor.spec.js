// Floor tools: sold out (live on customers' menus), RUSH + allergy flags on
// the kitchen screen, DUPLICATE reprints + Google review QR, day summary on
// WhatsApp, demo mode, voice alerts, printable table cards.
const { test, expect } = require('../fixtures');
const { seedCafe, signIn, login, placeOrder, advance, q, watchPage } = require('../support');

test('sold out: one tap on the Orders screen takes the dish off an open customer menu, and back', async ({ page, browser }) => {
  const problems = watchPage(page);
  const c = await seedCafe();
  // Customer is looking at the menu
  await page.goto(`/cafe/${c.slug}?table=1&t=${c.tables['1'].qr_token}`);
  await page.getByRole('button', { name: 'View Menu →' }).click();
  await page.getByRole('textbox', { name: /Search dishes/ }).fill('Cold Coffee');
  const add = page.getByRole('button', { name: 'ADD Cold Coffee' });
  await expect(add).toBeVisible();

  const ownerCtx = await browser.newContext({ viewport: page.viewportSize() });
  const owner = await ownerCtx.newPage();
  await signIn(owner, c.cafe.email);
  await owner.goto('/owner/orders');
  await owner.getByRole('button', { name: '🚫 Sold out' }).click();
  const sheet = owner.getByRole('dialog', { name: /Sold out/ });
  await sheet.getByRole('searchbox', { name: 'Search menu items' }).fill('coffee');
  await sheet.getByRole('button', { name: 'Cold Coffee: mark sold out' }).click();
  await expect(owner.getByText('Cold Coffee marked sold out')).toBeVisible();
  await expect(add).toBeHidden();                 // live, no refresh
  expect((await q('SELECT is_available FROM menu_items WHERE id = $1', [c.item['Cold Coffee'].id]))[0].is_available).toBe(false);

  // Ordering it anyway (stale cart) names the dish
  const r = await placeOrder(c.slug, [c.item['Cold Coffee'].id]).catch((e) => e.message);
  expect(r).toMatch(/Sold out: Cold Coffee/);

  await sheet.getByRole('button', { name: 'Cold Coffee: back in stock' }).click();
  await expect(add).toBeVisible();
  await ownerCtx.close();
  expect(problems).toEqual([]);
});

test('RUSH from the Orders screen and allergy notes show in red on the kitchen screen', async ({ page }) => {
  const problems = watchPage(page);
  const c = await seedCafe();
  const { order } = await placeOrder(c.slug, [c.item['Paneer Tikka'].id], {
    table_token: c.tables['1'].qr_token, notes: 'Allergy: peanuts please',
  });
  const { token } = await login(c.cafe.email);
  await advance(token, order.id, 'confirmed');
  await signIn(page, c.cafe.email);
  await page.goto('/owner/orders');
  await page.getByRole('button', { name: 'Mark rush' }).click();
  await expect(page.getByRole('button', { name: 'Remove rush' })).toBeVisible();
  expect((await q('SELECT rush_at FROM orders WHERE id = $1', [order.id]))[0].rush_at).not.toBeNull();

  await page.goto('/owner/kitchen');
  const badges = page.getByTestId('kitchen-badges').first();
  await expect(badges).toContainText('⚡ RUSH');
  await expect(badges).toContainText('ALLERGY');
  await expect(page.getByText('⚠ Allergy: peanuts please').first()).toBeVisible();
  expect(problems).toEqual([]);
});

test('receipt: second print says DUPLICATE COPY; paid receipts carry the Google review QR', async ({ page }) => {
  const c = await seedCafe();
  await q(`UPDATE cafes SET google_review_url = 'https://g.page/r/spice/review' WHERE id = $1`, [c.cafe.id]);
  const { order } = await placeOrder(c.slug, [c.item['Cold Coffee'].id], { table_token: c.tables['1'].qr_token });
  const { token } = await login(c.cafe.email);
  await advance(token, order.id, 'ready');
  await signIn(page, c.cafe.email);
  await page.goto('/owner/orders');
  await page.getByRole('button', { name: '💵 Bill / Pay' }).click();
  await page.getByRole('button', { name: 'Mark Paid' }).click();
  await page.getByRole('button', { name: /Print Bill & Done/ }).click();
  const preview = page.getByRole('dialog', { name: 'Receipt preview' });
  const doc = preview.frameLocator('iframe');
  await expect(doc.locator('.stamp')).toHaveText('PAID');
  await expect(doc.locator('.review')).toContainText('Rate us on Google');
  await expect(doc.locator('.review svg')).toBeVisible();
  await expect(doc.locator('.dup')).toHaveCount(0);
  await preview.getByRole('button', { name: 'Close', exact: true }).click();

  // Reprint from History
  await page.getByRole('button', { name: /^History/ }).click();
  await page.getByRole('button', { name: '🖨️ Print' }).first().click();
  await expect(preview.frameLocator('iframe').locator('.dup')).toHaveText('DUPLICATE COPY · PRINT #2');
  expect((await q('SELECT receipt_prints FROM orders WHERE id = $1', [order.id]))[0].receipt_prints).toBe(2);
});

test("today's summary goes to WhatsApp; demo mode adds sample orders and clears them", async ({ page }) => {
  const problems = watchPage(page);
  const c = await seedCafe();
  const { order } = await placeOrder(c.slug, [c.item['Cold Coffee'].id], { table_token: c.tables['1'].qr_token });
  const { token } = await login(c.cafe.email);
  await advance(token, order.id, 'confirmed');
  await signIn(page, c.cafe.email);
  await page.goto('/owner/orders');

  await page.getByRole('button', { name: '📊 Today' }).click();
  const summary = page.getByTestId('day-summary');
  await expect(summary).toContainText('Orders');
  await expect(summary).toContainText('1');
  const wa = await page.getByRole('link', { name: 'Send on WhatsApp' }).getAttribute('href');
  expect(decodeURIComponent(wa)).toMatch(/Sales ₹122\.40 · 1 order/);
  expect(decodeURIComponent(wa)).toContain('Cold Coffee × 1');
  await page.getByRole('dialog', { name: "Today's summary" }).getByRole('button', { name: 'Close' }).click();

  await page.getByRole('button', { name: '🎬 Demo' }).click();
  // A sample order card shows up on the Orders screen
  const demoCards = page.getByRole("main").getByText(/\(demo\)/).filter({ visible: true });
  await expect(demoCards.first()).toBeVisible({ timeout: 10000 });
  await page.getByRole('button', { name: /Demo on · Stop/ }).click();
  await expect(page.getByText(/sample orders? removed/)).toBeVisible();
  await expect(page.getByRole("main").getByText(/\(demo\)/).filter({ visible: true })).toHaveCount(0);
  expect((await q(`SELECT COUNT(*)::int AS n FROM orders WHERE cafe_id = $1 AND source = 'demo'`, [c.cafe.id]))[0].n).toBe(0);
  expect(problems).toEqual([]);
});

test('voice alert speaks new orders and table requests once', async ({ page }) => {
  const c = await seedCafe();
  await page.addInitScript(() => {
    window.__spoken = [];
    window.SpeechSynthesisUtterance = function U(text) { this.text = text; };
    Object.defineProperty(window, 'speechSynthesis', {
      value: { speak: (u) => window.__spoken.push(u.text), getVoices: () => [] }, configurable: true,
    });
  });
  await signIn(page, c.cafe.email);
  await page.goto('/owner/orders');
  await page.getByRole('button', { name: /Voice off/ }).click();   // → Hindi (falls back to English with no Hindi voice)
  await expect(page.getByRole('button', { name: /Voice: हिंदी/ })).toBeVisible();
  await placeOrder(c.slug, [c.item['Cold Coffee'].id], { table_token: c.tables['2'].qr_token });
  await expect.poll(() => page.evaluate(() => window.__spoken)).toContain('New order from Table 2');
  const spoken = await page.evaluate(() => window.__spoken.filter((t) => t.startsWith('New order')));
  expect(spoken).toHaveLength(1);
});

test('table cards print with a QR per table and a short address', async ({ page }) => {
  const problems = watchPage(page);
  const c = await seedCafe();
  await page.addInitScript(() => { window.print = () => { window.__printed = (window.__printed || 0) + 1; }; });
  await signIn(page, c.cafe.email);
  await page.goto('/owner/tables');
  await page.getByRole('button', { name: '⚙️ Setup' }).click();
  await page.getByRole('button', { name: /Print table cards/ }).click();
  await expect.poll(() => page.evaluate(() => window.__printed || 0)).toBe(1);
  const root = page.locator('#dv-print-root');
  await expect(root.locator('.card')).toHaveCount(3);
  await expect(root.locator('.card').first()).toContainText('Table 1');
  await expect(root.locator('.card').first()).toContainText(`/cafe/${c.slug}`);
  const qrLabels = await root.locator('svg').evaluateAll((s) => s.map((x) => x.getAttribute('aria-label')));
  expect(qrLabels).toEqual(['QR code for 1', 'QR code for 2', 'QR code for 3']);
  expect(problems).toEqual([]);
});
