// Tap to order: a table's NFC tag carries the same link as its QR, and opening
// that link lands on the café's menu for that table.
const { test, expect } = require('../fixtures');
const { seedCafe, signIn } = require('../support');

test('owner writes a table\'s NFC tag from the QR window (Web NFC)', async ({ page }) => {
  const c = await seedCafe();
  // Stand-in for Chrome on Android's NFC reader: records what gets written
  await page.addInitScript(() => {
    window.__nfcWrites = [];
    window.NDEFReader = class { async write(msg) { window.__nfcWrites.push(msg); } };
  });
  await signIn(page, c.cafe.email);
  await page.goto('/owner/tables');
  await page.getByRole('button', { name: 'Show QR code for 1' }).click();
  const nfc = page.getByTestId('nfc-writer');
  await expect(nfc).toContainText('Tap to order (NFC)');
  await nfc.getByRole('button', { name: 'Write to NFC tag' }).click();
  await expect(nfc.getByRole('button', { name: /Written/ })).toBeVisible();
  const [msg] = await page.evaluate(() => window.__nfcWrites);
  expect(msg.records[0].recordType).toBe('url');
  expect(msg.records[0].data).toContain(`/cafe/${c.slug}?table=1&t=${c.tables['1'].qr_token}`);
});

test('without Web NFC the owner can copy the tag link instead', async ({ page }) => {
  const c = await seedCafe();
  await signIn(page, c.cafe.email);
  await page.goto('/owner/tables');
  await page.getByRole('button', { name: 'Show QR code for 2' }).click();
  const nfc = page.getByTestId('nfc-writer');
  await expect(nfc.getByRole('button', { name: 'Copy link for the NFC tag' })).toBeVisible();
  await expect(nfc).toContainText('NFC Tools');
});
