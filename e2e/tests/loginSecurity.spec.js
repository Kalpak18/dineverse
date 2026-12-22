// Handing over a ready-made café: the new owner makes the login their own.
const { test, expect } = require('../fixtures');
const { seedCafe, signIn, q, PASSWORD } = require('../support');

test('owner changes the login email with a code, then the password', async ({ page }) => {
  const c = await seedCafe();
  const email = `handover-${Date.now()}-${test.info().project.name}@t.com`;
  await signIn(page, c.cafe.email);
  await page.goto('/owner/profile');
  await page.getByRole('button', { name: 'Account', exact: true }).click();
  const card = page.getByTestId('login-security');
  await expect(card).toContainText(c.cafe.email);

  await card.getByRole('button', { name: 'Change email' }).click();
  await card.getByLabel('New email').fill(email);
  await card.getByLabel('Current password').fill('wrong-password');
  await card.getByRole('button', { name: 'Send code' }).click();
  await expect(card.getByRole('alert')).toHaveText('Your current password is not correct');
  await card.getByLabel('Current password').fill(PASSWORD);
  await card.getByRole('button', { name: 'Send code' }).click();
  await expect(card.getByText(/We sent a 6-digit code/)).toBeVisible();
  await expect(card.getByRole('button', { name: /Send again in/ })).toBeDisabled();
  await page.screenshot({ path: test.info().outputPath('code.png') });
  const [{ otp }] = await q('SELECT otp FROM otp_codes WHERE key = $1', [`change_email:${c.cafe.id}:${email}`]);
  await card.getByLabel('Code').fill(otp);
  await card.getByRole('button', { name: 'Confirm new email' }).click();
  await expect(card).toContainText(email);
  await expect(card.getByText(/change the password too/)).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('changed.png') });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  await card.getByRole('button', { name: 'Change password' }).click();
  await card.getByLabel('Current password').fill(PASSWORD);
  await card.getByLabel('New password', { exact: true }).fill('my-own-pass-1');
  await card.getByLabel('New password again').fill('my-own-pass-2');
  await card.getByRole('button', { name: 'Change password' }).click();
  await expect(card.getByRole('alert')).toHaveText('The two new passwords are not the same');
  await card.getByLabel('New password again').fill('my-own-pass-1');
  await card.getByRole('button', { name: 'Change password' }).click();
  await expect(page.getByText('Password changed. Other devices were signed out.')).toBeVisible();

  // Still signed in here, and the new login works from scratch
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Café Profile' })).toBeVisible();
  await page.context().clearCookies();
  await page.evaluate(() => localStorage.clear());
  await page.goto('/owner/login');
  await page.getByPlaceholder('you@cafe.com or 9876543210').fill(email);
  await page.getByPlaceholder('••••••••').fill('my-own-pass-1');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/owner\/(?!login)/);
});
