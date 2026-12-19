// Analytics: every card gets its own data, and sales follow the GST report's
// rule (paid up front counts, even while the food is still being made).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, api, createCafe, createMenuItem, login, placeOrder } = require('./helpers');

let srv, cafe, owner, chai;
const call = (m, p, body) => api(srv.base, m, p, { token: owner, body });
before(async () => {
  srv = await startServer();
  cafe = await createCafe(srv.db);
  owner = (await login(srv.base, cafe.email)).token;
  chai = await createMenuItem(srv.db, cafe.id, 'Masala Chai', 30);
});
after(async () => { await srv.stop(); });

test('cards read their own data; a paid takeaway still cooking counts, as in GST', async () => {
  // A counter takeaway paid at once, still being made
  const t = await call('POST', '/orders/staff', { order_type: 'takeaway', items: [{ menu_item_id: chai.id, quantity: 2 }] });
  assert.equal(t.status, 201, JSON.stringify(t.body));
  let r = await call('POST', `/orders/${t.body.order.id}/payment`, { payment_mode: 'cash' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  // A dine-in order served and paid
  const d = await placeOrder(srv.base, cafe.slug, chai.id);
  for (const status of ['confirmed', 'served']) await call('PATCH', `/orders/${d.id}/status`, { status });
  r = await call('POST', `/orders/${d.id}/payment`, { payment_mode: 'upi' });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const a = await call('GET', '/analytics?period=daily');
  assert.equal(a.status, 200, JSON.stringify(a.body));
  const g = await call('GET', `/reports/gst?from=${a.body.startDate}&to=${a.body.endDate}`);
  assert.equal(g.status, 200, JSON.stringify(g.body));
  assert.equal(a.body.summary.paid_orders, 2);
  assert.equal(g.body.report.totals.invoices, 2);                  // same bills on both pages
  assert.equal(a.body.summary.total_revenue, 90);

  // Each card has the right shape (the category card used to get repeat-customer rows)
  assert.ok(a.body.categoryBreakdown.every((c) => 'category' in c && Number.isFinite(Number(c.revenue))));
  assert.equal(Number(a.body.categoryBreakdown[0].revenue), 90);
  assert.ok(a.body.peakHours.every((h) => 'hour' in h && 'order_count' in h));
  assert.equal(a.body.repeatCustomers.total >= 0, true);
  assert.ok('avg_turn_mins' in a.body.tableTurn);
});
