// Owner sign-up: a whole 6-digit code arriving in one box (phone autofill or
// paste) fills every box.
const { test, expect } = require('../fixtures');
const { q } = require('../support');

test('owner sign-up: the whole code in the first box fills all six', async ({ page }) => {
  const email = `owner-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@t.com`;
  await page.goto('/owner/register');
  await page.getByPlaceholder('owner@cafe.com').fill(email);
  await page.getByPlaceholder(/Choose a password/).fill('Str0ng!pass99');
  await page.getByPlaceholder(/Choose a password/).press('Enter');      // submits the form on any screen size
  await expect.poll(async () => (await q('SELECT otp FROM otp_codes WHERE key = $1', [`register:${email}`])).length).toBe(1);
  const [{ otp }] = await q('SELECT otp FROM otp_codes WHERE key = $1', [`register:${email}`]);

  await page.getByLabel('Digit 1').fill(otp);                 // what autofill does
  for (let i = 0; i < 6; i++) await expect(page.getByLabel(`Digit ${i + 1}`)).toHaveValue(otp[i]);
});
