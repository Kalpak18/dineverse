// Customer account on a phone: sign up from the café, order, see it on the
// account, forget the password and get back in with the emailed code.
const { test, expect } = require('../fixtures');
const { seedCafe, q, openMenu } = require('../support');

test('customer signs up, orders, resets a forgotten password', async ({ page }, info) => {
  test.skip(info.project.name !== 'phone', 'phone flow');
  test.setTimeout(120000);
  const c = await seedCafe();
  const email = `priya-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@t.com`;

  // Guest order first — it should join the account after sign-up
  await page.goto(`/cafe/${c.slug}`);
  await page.getByRole('button', { name: /Takeaway/ }).first().click();
  await openMenu(page, { name: 'Priya', phone: '9822222231' });
  await page.getByRole('textbox', { name: /Search dishes/ }).fill('Cold Coffee');
  await page.getByRole('button', { name: 'ADD Cold Coffee' }).click();
  await page.getByRole('button', { name: /View Cart/ }).click();
  await page.getByRole('button', { name: /^Place Order/ }).click();
  await page.getByRole('button', { name: 'Yes, Place Order' }).click();
  await page.waitForURL(/\/confirmation/);

  // Sign up from the bottom bar
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('heading', { name: 'Log in' })).toBeVisible();
  await page.getByRole('button', { name: 'Create an account' }).click();
  await page.getByLabel('Your name').fill('Priya Sharma');
  await page.getByLabel('Email').fill(email);
  await page.getByRole('textbox', { name: 'Mobile number' }).fill('9822222231');
  await page.getByLabel('Password').fill('short');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('alert')).toContainText('at least 8 characters');   // no code wasted
  await page.getByLabel('Password').fill('secret123');
  // The account is made only with the code from the email
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('6-digit code').fill('000000');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  const [{ otp: signupCode }] = await q('SELECT otp FROM otp_codes WHERE key = $1', [`customer_signup:${email}`]);
  await page.getByLabel('6-digit code').fill(signupCode);
  await page.getByRole('button', { name: 'Create account' }).click();
  // Signed up from the café → straight back to it; the account tab shows the account
  await page.waitForURL(/\/cafe\//);
  await page.getByRole('button', { name: 'Account' }).click();
  await expect(page.getByText('My account')).toBeVisible();
  await expect(page.getByText(email)).toBeVisible();
  await expect(page.getByText('Cold Coffee × 1')).toBeVisible();   // guest order claimed

  // Log out, wrong password, forgot password
  await page.getByRole('button', { name: 'Log out' }).click();
  await page.getByRole('alertdialog', { name: 'Log out?' }).getByRole('button', { name: 'Log out' }).click();
  await expect(page.getByRole('heading', { name: 'Log in' })).toBeVisible();   // log-in form, not sign-up
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('wrongpass1');
  await expect(page.getByRole('heading', { name: 'Log in' })).toBeVisible();
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Wrong email or password');

  await page.getByRole('button', { name: 'Forgot password?' }).click();
  await page.getByRole('button', { name: 'Send code' }).click();
  await expect(page.getByRole('heading', { name: 'Enter the code' })).toBeVisible();
  const [{ otp }] = await q('SELECT otp FROM otp_codes WHERE key = $1', [`customer_reset:${email}`]);
  await page.getByLabel('6-digit code').fill(otp);
  await page.getByLabel('New password').fill('newpass123');
  await page.getByRole('button', { name: 'Change password' }).click();
  await page.waitForURL(/\/cafe\//);   // logged in again, back where they were

  // Logged in: next order fills name + number by itself and joins the account
  await page.goto(`/cafe/${c.slug}`);
  await page.getByRole('button', { name: /Takeaway/ }).first().click();
  await expect(page.locator('#entry-name')).not.toHaveValue('');
  await openMenu(page);
  await page.getByRole('textbox', { name: /Search dishes/ }).fill('Biryani');
  await page.getByRole('button', { name: 'ADD Chicken Biryani' }).click();
  await page.getByRole('button', { name: /View Cart/ }).click();
  const confirm = page.getByRole('button', { name: 'Confirm & Continue' });
  if (await confirm.waitFor({ timeout: 2500 }).then(() => true, () => false)) await confirm.click();
  const name = page.getByRole('textbox', { name: 'Your name *' });
  if (await name.count()) await expect(name).not.toHaveValue('');
  await page.getByRole('button', { name: /^Place Order/ }).click();
  await page.getByRole('button', { name: 'Yes, Place Order' }).click();
  await page.waitForURL(/\/confirmation/);
  const rows = await q(`SELECT o.id FROM orders o JOIN customer_accounts a ON a.id = o.customer_account_id WHERE LOWER(a.email) = $1`, [email]);
  expect(rows.length).toBe(2);

  await page.goto('/account');
  await expect(page.getByText('Chicken Biryani × 1')).toBeVisible();
  await page.getByRole('button', { name: 'Track' }).first().click();
  await page.waitForURL(/\/confirmation/);
  await expect(page.getByText('Chicken Biryani × 1').first()).toBeVisible();

  // Another phone (nothing stored on it): Track still shows what was ordered.
  // Clear storage on the account page — the order page keeps saving its orders.
  await page.goto('/account');
  await page.evaluate((slug) => localStorage.removeItem(`cafe_orders_${slug}`), c.slug);
  await page.getByRole('button', { name: 'Track' }).first().click();
  await page.waitForURL(/\/confirmation/);
  await expect(page.getByText('Chicken Biryani × 1').first()).toBeVisible();   // items fetched from the server
});
