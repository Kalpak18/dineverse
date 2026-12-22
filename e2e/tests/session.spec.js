// Logins live in httpOnly cookies: someone already logged in (real tokens in
// storage, as before) is moved over on the next visit, nothing a page script
// can read holds a usable token, and logging out removes the cookie.
const { test, expect } = require('../fixtures');
const { seedCafe, signIn } = require('../support');

test('old login moves to a cookie; no readable token is left; log out removes it', async ({ page, context }, info) => {
  test.skip(info.project.name !== 'desktop', 'one browser is enough');
  const c = await seedCafe();
  await signIn(page, c.cafe.email);                        // real tokens in storage, like before
  await page.goto('/owner/orders');
  await expect.poll(() => page.evaluate(() => localStorage.getItem('dineverse_token'))).toMatch(/^cookie\./);
  expect(await page.evaluate(() => localStorage.getItem('dineverse_refresh_token'))).toBe('cookie');
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }));
  expect(stored).not.toMatch(/eyJhbGci/);                  // no real token anywhere a script can read
  const cookie = (await context.cookies()).find((k) => k.name === 'dv_s');
  expect(cookie?.httpOnly).toBe(true);

  // Still fully working after a reload (orders screen loads its data)
  await page.reload();
  await expect(page.getByRole('heading', { name: /Orders/ }).first()).toBeVisible();

  await page.goto('/owner/profile');
  await page.getByRole('button', { name: /Log ?out|Sign out/i }).first().click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Log out' }).click();
  await expect.poll(async () => (await context.cookies()).some((k) => k.name === 'dv_s')).toBe(false);
});
