// The internet is down when the till is opened (a power cut, a restart): the
// screen still opens from this device, bills, prints, and syncs later with the
// printed bill number and the real sale and payment times.
const { test, expect } = require('../fixtures');
const { seedCafe, signIn, q } = require('../support');

test.use({ serviceWorkers: 'allow' }); // the app's offline copy
test('till reopened with no internet still bills, prints and syncs with the real times', async ({ page, context }, info) => {
  test.skip(info.project.name !== 'desktop', 'one counter run is enough');
  await page.setViewportSize({ width: 1180, height: 820 });
  await page.addInitScript(() => { window.print = () => {}; });
  const c = await seedCafe();
  await signIn(page, c.cafe.email);
  await page.goto('/owner/orders');
  await page.getByRole('button', { name: /^Tables/ }).click();
  await expect(page.getByRole('button', { name: /^Table 1 — / })).toBeVisible();
  await page.waitForTimeout(3000);      // the offline copy is kept
  await page.reload();
  await page.getByRole('button', { name: /^Tables/ }).click();
  await page.waitForTimeout(1500);

  await context.setOffline(true);
  await page.reload();                  // reopened with no internet
  await page.getByRole('button', { name: /^Tables/ }).click();
  await page.getByRole('button', { name: 'Table 2 — free' }).click();
  const pad = page.getByRole('dialog', { name: 'New order' });
  await pad.getByRole('button', { name: 'Add Paneer Tikka' }).click();
  await pad.getByRole('button', { name: 'Place order' }).click();
  await expect(page.getByText(/order saved on this device/)).toBeVisible({ timeout: 10000 });
  const kot = page.getByRole('dialog', { name: 'KOT preview' });
  await expect(kot.frameLocator('iframe').locator('body')).toContainText('Paneer Tikka');
  await kot.getByRole('button', { name: 'Close' }).click();

  await page.getByRole('button', { name: 'Table 2 — ₹220 due' }).click();
  await page.getByRole('dialog', { name: 'Table 2' }).getByRole('button', { name: 'Settle bill' }).click();
  await page.getByRole('button', { name: /Mark Paid/ }).click();
  await expect(page.getByRole('heading', { name: 'Payment Collected!' })).toBeVisible();
  await page.getByRole('button', { name: /Print/ }).first().click();
  const receipt = page.frameLocator('iframe').first().locator('body');
  await expect(receipt).toContainText(/OFF-[A-Z0-9]{2}-\d+/);
  const printed = (await receipt.innerText()).match(/OFF-[A-Z0-9]{2}-\d+/)[0];
  const billedAt = Date.now();
  expect((await q('SELECT count(*)::int AS n FROM orders WHERE cafe_id = $1', [c.cafe.id]))[0].n).toBe(0);

  await page.waitForTimeout(3000);      // it syncs later than the sale
  await context.setOffline(false);
  await expect.poll(async () => (await q('SELECT status FROM orders WHERE cafe_id = $1', [c.cafe.id])), { timeout: 30000 })
    .toEqual([{ status: 'paid' }]);
  const [o] = await q(`SELECT offline_ref, extract(epoch from created_at) * 1000 AS made, extract(epoch from paid_at) * 1000 AS paid,
                              extract(epoch from updated_at) * 1000 AS synced FROM orders WHERE cafe_id = $1`, [c.cafe.id]);
  expect(o.offline_ref).toBe(printed);
  expect(Math.abs(Number(o.made) - billedAt)).toBeLessThan(15000);
  expect(Number(o.synced) - Number(o.paid)).toBeGreaterThan(2000);   // paid_at is the counter's time, not the sync time
});
