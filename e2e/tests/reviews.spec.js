// Explore cards (rating, price for two, open state, filters) and public reviews:
// tap a card's rating → the café's reviews; the owner replies from Ratings.
const { test, expect } = require('../fixtures');
const { seedCafe, signIn, q, placeOrder } = require('../support');

async function ratedCafe(name, stars, comment) {
  const c = await seedCafe({ extra: { name } });
  const o = await placeOrder(c.slug, [c.item['Paneer Tikka'].id], { customer_name: 'Meera Joshi' });
  await q(`UPDATE orders SET status = 'paid', payment_verified = true WHERE id = $1`, [o.order.id]);
  await q(`INSERT INTO order_ratings (order_id, cafe_id, rating, comment, customer_name, order_type)
           VALUES ($1, $2, $3, $4, 'Meera J.', 'dine-in')`, [o.order.id, c.cafe.id, stars, comment]);
  return c;
}

test('explore: rating pill, filters, and reviews from the card; owner replies', async ({ page, browser }) => {
  test.setTimeout(90000);
  const tag = `Rv${Date.now() % 100000}`;
  const good = await ratedCafe(`${tag} Good`, 5, 'Best paneer in town');
  await ratedCafe(`${tag} Okay`, 3, 'Fine');
  const closed = await seedCafe({ extra: { name: `${tag} Shut` } });
  await q('UPDATE cafes SET is_open = false WHERE id = $1', [closed.cafe.id]);

  await page.goto('/explore');
  await page.getByLabel(/Search cafés/).fill(tag);
  await page.getByLabel(/Search cafés/).press('Enter');
  const cards = page.getByTestId('cafe-card');
  await expect(cards).toHaveCount(3);
  const goodCard = cards.filter({ hasText: `${tag} Good` });
  await expect(goodCard.getByTestId('rating-pill')).toHaveText('5.0');
  await expect(goodCard).toContainText('for two');
  await expect(cards.filter({ hasText: `${tag} Shut` })).toContainText('Closed');
  await expect(cards.filter({ hasText: `${tag} Shut` }).getByTestId('rating-pill')).toHaveText('New');

  await page.getByTestId('filter-rating4').click();
  await expect(cards).toHaveCount(1);
  await page.getByTestId('filter-rating4').click();
  await page.getByTestId('filter-open').click();
  await expect(cards).toHaveCount(2);
  await page.getByTestId('filter-open').click();
  await page.getByTestId('sort-chip').click(); // Top rated
  await expect(cards.first()).toContainText(`${tag} Good`);

  // Rating pill → the café's public reviews
  await goodCard.getByRole('button', { name: 'See reviews' }).click();
  await page.waitForURL(new RegExp(`/cafe/${good.slug}/reviews`));
  await expect(page.getByTestId('review-summary')).toContainText('5.0');
  const review = page.getByTestId('review');
  await expect(review).toContainText('Meera J.');
  await expect(review).toContainText('Best paneer in town');
  await expect(review).not.toContainText('Joshi');

  // Owner replies; the reply shows on the public page
  const ctx = await browser.newContext();
  const owner = await ctx.newPage();
  await signIn(owner, good.cafe.email);
  await owner.goto('/owner/ratings');
  await owner.getByTestId('reply-btn').click();
  await owner.getByTestId('reply-text').fill('Thank you, Meera!');
  await owner.getByTestId('reply-save').click();
  await expect(owner.getByText('Your reply')).toBeVisible();
  await ctx.close();

  await page.reload();
  await expect(page.getByTestId('review-reply')).toContainText('Thank you, Meera!');
});

test('explore: a closed café is left out while browsing but found by name, greyed, so the customer knows it is on DineVerse', async ({ page }) => {
  const tag = `Cl${Date.now() % 100000}`;
  const shut = await seedCafe({ extra: { name: `${tag} Shut Cafe` } });
  await seedCafe({ extra: { name: `${tag} Open Cafe` } });
  await q('UPDATE cafes SET is_open = false WHERE id = $1', [shut.cafe.id]);

  await page.goto('/explore');
  const cards = page.getByTestId('cafe-card');
  await expect(cards.filter({ hasText: `${tag} Open Cafe` })).toHaveCount(1);
  await expect(cards.filter({ hasText: `${tag} Shut Cafe` })).toHaveCount(0);

  // Typing shows it in the suggestions, marked closed
  await page.getByLabel(/Search cafés/).fill(tag);
  await expect(page.getByRole('button', { name: new RegExp(`${tag} Shut Cafe.*Closed now`) })).toBeVisible();
  await page.getByLabel(/Search cafés/).press('Enter');
  await expect(cards).toHaveCount(2);
  await expect(cards.last()).toContainText(`${tag} Shut Cafe`);     // open places first
  await expect(cards.last().getByTestId('closed-note')).toBeVisible();
  await expect(cards.last()).toHaveAttribute('data-closed', 'true');
  await cards.last().click();
  await page.waitForURL(new RegExp(`/cafe/${shut.slug}`));
});
