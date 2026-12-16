// Accessories: catalog of hardware that works with DineVerse, "My devices"
// detection, printer connect & test, cash drawer kick. Printers are
// simulated in the page (we check the exact bytes sent).
const { test, expect } = require('../fixtures');
const { seedCafe, signIn, q, api, adminToken, watchPage } = require('../support');

const SHOTS = '/private/tmp/claude-501/s/492923230866/scratchpad/shots';
const KICK = [0x1b, 0x70, 0x00, 0x19, 0xfa];

// Fake Web Serial / Web Bluetooth printers recording what they receive
async function fakePrinters(page, { printer, noApis = false } = {}) {
  await page.addInitScript(({ printer, noApis }) => {
    window.__bytes = [];
    window.__requested = 0;
    if (printer) localStorage.setItem('dv_printer', JSON.stringify(printer));
    if (noApis) {
      for (const k of ['serial', 'bluetooth', 'usb']) Object.defineProperty(navigator, k, { configurable: true, value: undefined });
      return;
    }
    const sink = (chunk) => { window.__bytes.push(...chunk); };
    const port = {
      writable: null,
      async open() { this.writable = new WritableStream({ write: sink }); },
    };
    Object.defineProperty(navigator, 'serial', { configurable: true, value: {
      getPorts: async () => [],
      requestPort: async () => { window.__requested += 1; return port; },
    } });
    const ch = { properties: { writeWithoutResponse: true }, writeValueWithoutResponse: async (c) => sink(c) };
    Object.defineProperty(navigator, 'bluetooth', { configurable: true, value: {
      getDevices: async () => [],
      requestDevice: async () => { window.__requested += 1; return { name: 'BT-58 Printer', gatt: { connected: true, connect: async () => ({
        getPrimaryServices: async () => [{ getCharacteristics: async () => [ch] }],
      }), disconnect() {} } }; },
    } });
    Object.defineProperty(navigator, 'usb', { configurable: true, value: undefined });
  }, { printer, noApis });
}
const bytes = (page) => page.evaluate(() => window.__bytes);
const containsSeq = (arr, seq) => arr.some((_, i) => seq.every((b, j) => arr[i + j] === b));

test('owner sees the catalog, filters it, buy links open safely in a new tab', async ({ page }, info) => {
  const problems = watchPage(page);
  const c = await seedCafe();
  await q(`UPDATE cafes SET upi_id = 'spiceroute@okaxis' WHERE id = $1`, [c.cafe.id]);
  await fakePrinters(page);
  await signIn(page, c.cafe.email);
  await page.goto('/owner/accessories');

  await expect(page.getByRole('heading', { name: 'Accessories', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'My devices' })).toBeVisible();
  await expect(page.getByTestId('upi-id')).toHaveText('spiceroute@okaxis');
  const cards = page.getByRole('article');
  await expect(cards.first()).toBeVisible();
  const all = await cards.count();
  expect(all).toBeGreaterThanOrEqual(8);
  await page.screenshot({ path: `${SHOTS}/accessories-${info.project.name}.png` });
  // Featured first
  await expect(cards.first().getByText('Recommended')).toBeVisible();

  const links = page.getByRole('link', { name: /Buy \/ Enquire/ });
  for (let i = 0; i < await links.count(); i++) {
    const a = links.nth(i);
    expect(await a.getAttribute('href')).toMatch(/^https:\/\//);
    await expect(a).toHaveAttribute('target', '_blank');
    expect(await a.getAttribute('rel')).toContain('noopener');
  }

  await page.getByRole('group', { name: 'Filter by category' }).getByRole('button', { name: 'UPI soundbox' }).click();
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText('Works with DineVerse via your UPI ID');
  await page.getByRole('button', { name: 'All', exact: true }).click();
  await expect.poll(() => cards.count()).toBeGreaterThanOrEqual(8); // other tests may add/remove one meanwhile

  // Tap targets and no sideways scrolling
  const small = await page.locator('main button:visible, main a:visible, article button, article a').evaluateAll((els) =>
    els.filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height < 43.5; }).map((e) => e.textContent.trim()));
  expect(small).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);

  expect(problems).toEqual([]);
});

test('Connect & test on a printer card prints on a serial printer and saves it', async ({ page }) => {
  const problems = watchPage(page);
  const c = await seedCafe();
  await fakePrinters(page);
  await signIn(page, c.cafe.email);
  await page.goto('/owner/accessories');

  // The Android POS card is a serial device → setup opens with serial preselected
  const card = page.getByRole('article', { name: /Android POS terminal/ });
  await card.getByRole('button', { name: 'Connect & test' }).click();
  const setup = page.getByRole('dialog', { name: 'Printer setup' });
  await expect(setup.getByRole('radio', { name: /Bluetooth \(classic\) \/ USB-serial/ })).toBeChecked();
  await setup.getByRole('button', { name: '58 mm' }).click();
  await setup.getByRole('button', { name: 'Connect & test print' }).click();
  await expect(page.getByText('Test print sent')).toBeVisible();
  const text = String.fromCharCode(...(await bytes(page)));
  expect(text).toContain('Test print');
  await setup.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByTestId('saved-printer')).toContainText('Bluetooth (classic) / USB-serial · 58 mm');
  expect(problems).toEqual([]);
});

test('find a nearby printer, turn on the cash drawer, open it', async ({ page }) => {
  const problems = watchPage(page);
  const c = await seedCafe();
  await fakePrinters(page);
  await signIn(page, c.cafe.email);
  await page.goto('/owner/accessories');

  await page.getByRole('button', { name: 'Find a nearby printer' }).click();
  await page.getByRole('group', { name: 'Printer connection' }).getByRole('button', { name: 'Bluetooth (BLE)' }).click();
  await expect(page.getByText('Connected: BT-58 Printer')).toBeVisible();
  await expect(page.getByTestId('saved-printer')).toContainText('Bluetooth printer (BLE)');
  await expect(page.getByTestId('saved-printer')).toContainText('BT-58 Printer');

  await page.getByRole('button', { name: 'Print a test page' }).click();
  await expect(page.getByText('Test print sent')).toBeVisible();
  expect(await page.evaluate(() => window.__requested)).toBe(1); // reused the chosen printer

  await page.getByRole('checkbox', { name: 'Cash drawer connected to printer' }).check();
  expect(JSON.parse(await page.evaluate(() => localStorage.getItem('dv_printer')))).toMatchObject({ method: 'bluetooth', drawer: true });
  await page.evaluate(() => { window.__bytes = []; });
  await page.getByRole('button', { name: /Open drawer/ }).click();
  await expect(page.getByText('Drawer signal sent').first()).toBeVisible();
  expect(await bytes(page)).toEqual([0x1b, 0x40, ...KICK]);

  // Drawer card test button uses the same signal
  await page.evaluate(() => { window.__bytes = []; });
  await page.getByRole('article', { name: /Cash drawer/ }).getByRole('button', { name: 'Test drawer' }).click();
  await expect.poll(() => bytes(page).then((b) => containsSeq(b, KICK))).toBe(true);
  expect(problems).toEqual([]);
});

test('printer setup saves the cash drawer option', async ({ page }) => {
  const c = await seedCafe();
  await fakePrinters(page, { printer: { method: 'serial', width: 80, cut: true } });
  await signIn(page, c.cafe.email);
  await page.goto('/owner/accessories');
  await page.getByRole('button', { name: 'Printer setup' }).click();
  const setup = page.getByRole('dialog', { name: 'Printer setup' });
  await setup.getByRole('checkbox', { name: /Cash drawer connected to printer/ }).check();
  await setup.getByRole('button', { name: 'Save' }).click();
  expect(JSON.parse(await page.evaluate(() => localStorage.getItem('dv_printer')))).toMatchObject({ method: 'serial', drawer: true });
  await expect(page.getByTestId('saved-printer')).toContainText('cash drawer');
});

test('browser without Bluetooth/USB: friendly message, UPI tip when no UPI ID', async ({ page }) => {
  const problems = watchPage(page);
  const c = await seedCafe();
  await fakePrinters(page, { noApis: true });
  await signIn(page, c.cafe.email);
  await page.goto('/owner/accessories');
  await expect(page.getByText(/This browser can.t reach Bluetooth\/USB printers/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Find a nearby printer' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Add your UPI ID in Profile' })).toBeVisible();
  expect(problems).toEqual([]);
});

test('admin adds an accessory and the owner sees it; kitchen staff cannot open the page', async ({ page }) => {
  const problems = watchPage(page);
  const [dev] = await q(
    `INSERT INTO developers (name, email, password_hash) VALUES ('E2E Admin', $1, 'x') RETURNING id`,
    [`admin-${Date.now()}-${Math.random()}@t.com`]
  );
  const name = `E2E Printer ${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  await page.goto('/admin/login');
  await page.evaluate((t) => localStorage.setItem('dineverse_admin_token', t), adminToken(dev.id));
  await page.goto('/admin/accessories');
  await page.getByRole('button', { name: '+ Add accessory' }).click();
  const dlg = page.getByRole('dialog', { name: 'Add accessory' });
  await dlg.getByLabel('Name *').fill(name);
  await dlg.getByLabel('Works with DineVerse via').selectOption('usb');
  await dlg.getByLabel('Price text').fill('₹2,000 approx.');
  await dlg.getByLabel(/Buy \/ enquire link/).fill('https://www.amazon.in/s?k=usb+receipt+printer');
  await dlg.getByRole('button', { name: 'Add accessory' }).click();
  await expect(page.getByText('Accessory added')).toBeVisible();
  await expect(page.getByText(name)).toBeVisible();

  const c = await seedCafe({ staff: ['kitchen'] });
  await signIn(page, c.cafe.email);
  await page.goto('/owner/accessories');
  const card = page.getByRole('article', { name });
  await expect(card).toBeVisible();
  await expect(card.getByRole('link', { name: /Buy \/ Enquire/ })).toHaveAttribute('href', 'https://www.amazon.in/s?k=usb+receipt+printer');
  await expect(card.getByRole('button', { name: 'Connect & test' })).toBeVisible();

  // Clean up so other tests' counts stay stable
  const [row] = await q('SELECT id FROM accessories WHERE name = $1', [name]);
  expect((await api('DELETE', `/accessories/admin/${row.id}`, { token: adminToken() })).status).toBe(200);

  await page.evaluate(() => localStorage.clear());
  await signIn(page, c.staff.kitchen.email);
  await page.goto('/owner/accessories');
  await expect(page).toHaveURL(/\/owner\/kitchen/);
  await expect(page.getByRole('link', { name: 'Accessories' })).toHaveCount(0);
  expect(problems).toEqual([]);
});
