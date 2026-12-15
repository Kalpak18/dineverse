// Kitchen screen: labelled views, late tickets stand out, the More menu holds
// the rarely-used switches, and nothing is emoji-only.
const { test, expect } = require('../fixtures');
const { seedCafe, signIn, placeOrder, q, watchPage } = require('../support');

test('kitchen toolbar is labelled and late orders turn amber then red', async ({ page }) => {
  const c = await seedCafe();
  const problems = watchPage(page);
  const ids = [c.item['Paneer Tikka'].id];
  const late = (await placeOrder(c.slug, ids, { table_token: c.tables['1'].qr_token, customer_name: 'Late Lata' })).order;
  const waiting = (await placeOrder(c.slug, ids, { table_token: c.tables['2'].qr_token, customer_name: 'Wait Wasim' })).order;
  await placeOrder(c.slug, ids, { table_token: c.tables['3'].qr_token, customer_name: 'Fresh Farah' });
  await q("UPDATE orders SET created_at = now() - interval '25 minutes' WHERE id = $1", [late.id]);
  await q("UPDATE orders SET created_at = now() - interval '12 minutes' WHERE id = $1", [waiting.id]);

  await signIn(page, c.cafe.email);
  await page.goto('/owner/kitchen');
  await expect(page.getByRole('heading', { name: 'Kitchen', level: 1 })).toBeVisible();

  // Views have words on every screen size
  for (const v of ['Lanes', 'Tables', 'Orders', 'Rush']) {
    await expect(page.getByRole('group', { name: 'Kitchen view' }).getByText(v, { exact: true })).toBeVisible();
  }
  await expect(page.getByRole('button', { name: 'By Table view' })).toHaveAttribute('aria-pressed', 'true');

  // Status filters read New / Accepted / Cooking / Ready
  await expect(page.getByRole('button', { name: 'New (3)' })).toBeVisible();

  // Timers: 25 min is red, 12 min amber, fresh grey
  const card = (name) => page.locator('.break-inside-avoid').filter({ hasText: name });
  await expect(card('Late Lata').getByTitle('Time since the order came in')).toHaveClass(/bg-red-600/);
  await expect(card('Late Lata').getByTitle('Time since the order came in')).toContainText('25m');
  await expect(card('Wait Wasim').getByTitle('Time since the order came in')).toHaveClass(/bg-amber-400/);
  await expect(card('Fresh Farah').getByTitle('Time since the order came in')).toHaveClass(/bg-gray-800/);
  // Items not started yet read "New", not a red "PENDING"
  await expect(card('Fresh Farah').locator('span.bg-slate-600', { hasText: 'New' })).toBeVisible();

  // More menu: serving slips switch remembers its state; help opens
  await page.getByRole('button', { name: 'More kitchen options' }).click();
  const slips = page.getByRole('menuitemcheckbox', { name: /Serving slips/ });
  await expect(slips).toHaveAttribute('aria-checked', 'false');
  await slips.click();
  await expect(slips).toHaveAttribute('aria-checked', 'true');
  expect(await page.evaluate(() => localStorage.getItem('kds_auto_slip'))).toBe('true');
  await page.getByRole('menuitem', { name: 'How it works' }).click();
  await expect(page.getByRole('dialog', { name: 'How the kitchen screen works' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'How the kitchen screen works' })).toHaveCount(0);

  // Sound toggle has a name (it used to be an unlabeled bell emoji)
  const sound = page.getByRole('button', { name: /^Sound (on|off)$/ }).first();
  const before = await sound.getAttribute('aria-pressed');
  await sound.click();
  await expect(page.getByRole('button', { name: /^Sound (on|off)$/ }).first()).not.toHaveAttribute('aria-pressed', before);

  expect(problems).toEqual([]);
});
