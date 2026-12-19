// GST report + Tally export: figures come straight from the bills, add up,
// and the Tally vouchers balance.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, api, createCafe, createMenuItem, createStaff, login } = require('./helpers');
const { summarise, tallyXml, stateCode } = require('../src/services/gstReport');

let srv, cafe, owner, thali, lassi;
before(async () => {
  srv = await startServer();
  cafe = await createCafe(srv.db, { gst_number: '27ABCDE1234F1Z5', gst_rate: 5, tax_inclusive: true, state: 'Maharashtra', bill_prefix: 'CAF' });
  owner = (await login(srv.base, cafe.email)).token;
  thali = await createMenuItem(srv.db, cafe.id, 'Thali', 210);
  lassi = await createMenuItem(srv.db, cafe.id, 'Lassi', 105);
});
after(async () => { await srv.stop(); });

const POST = (p, body) => api(srv.base, 'POST', p, { token: owner, body });
const order = async (items, type = 'takeaway') => {
  const r = await POST('/orders/staff', { order_type: type, items: items.map((m) => ({ menu_item_id: m.id, quantity: 1 })) });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.order;
};

test('GST report adds up the paid bills only, by rate and by payment', async () => {
  const a = await order([thali]);                   // ₹210 incl. 5% → taxable 200, GST 10
  await POST(`/orders/${a.id}/payment`, { payment_mode: 'cash', cash_received: 500 });
  const b = await order([lassi]);                   // ₹105 → 100 + 5
  await POST(`/orders/${b.id}/payment`, { payment_mode: 'upi' });
  const c = await order([thali, lassi]);            // ₹315 split
  await POST(`/orders/${c.id}/payment`, { payment_mode: 'split', payment_splits: [{ mode: 'cash', amount: 115 }, { mode: 'card', amount: 200 }] });
  await order([lassi]);                             // not paid → not in the report
  const d = await order([lassi]);                   // cancelled → only counted as a cancelled bill number
  await api(srv.base, 'PATCH', `/orders/${d.id}/status`, { token: owner, body: { status: 'cancelled', cancellation_reason: 'test' } });

  const r = await api(srv.base, 'GET', '/reports/gst', { token: owner });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const rep = r.body.report;
  assert.equal(rep.totals.invoices, 3);
  assert.equal(rep.totals.value, 630);
  assert.equal(rep.totals.taxable, 600);
  assert.equal(rep.totals.cgst, 15);
  assert.equal(rep.totals.sgst, 15);
  assert.deepEqual(rep.gstr3b, { taxable: 600, igst: 0, cgst: 15, sgst: 15, cess: 0, nil_exempt: 0 });
  assert.deepEqual(rep.b2cs, [{ type: 'OE', place_of_supply: '27', rate: 5, taxable: 600, cgst: 15, sgst: 15, cess: 0 }]);
  assert.equal(rep.hsn[0].sac, '996331');
  assert.deepEqual(rep.payments, { cash: 325, upi: 105, card: 200 });
  assert.equal(rep.documents.cancelled, 1);
  assert.equal(rep.documents.total, 4);
  assert.match(rep.documents.from, /^CAF-\d{4}$/);

  const csv = await fetch(`${srv.base}/api/reports/gst/invoices.csv`, { headers: { authorization: `Bearer ${owner}` } });
  assert.equal(csv.status, 200);
  const text = await csv.text();
  assert.equal(text.trim().split('\r\n').length, 5);  // header + 3 bills + total
  assert.match(text, /TOTAL,,,,600\.00,15\.00,15\.00,30\.00/);

  const x = await fetch(`${srv.base}/api/reports/gst/tally`, {
    method: 'POST', headers: { authorization: `Bearer ${owner}`, 'content-type': 'application/json' },
    body: JSON.stringify({ company: 'My Cafe & Co', ledgers: { upi: 'HDFC Current A/c' }, create_ledgers: true }),
  });
  assert.equal(x.status, 200);
  const doc = await x.text();
  assert.match(doc, /<SVCURRENTCOMPANY>My Cafe &amp; Co<\/SVCURRENTCOMPANY>/);
  assert.match(doc, /<LEDGERNAME>HDFC Current A\/c<\/LEDGERNAME><ISDEEMEDPOSITIVE>Yes<\/ISDEEMEDPOSITIVE><AMOUNT>-105\.00<\/AMOUNT>/);
  assert.match(doc, /<LEDGERNAME>Sales - Restaurant<\/LEDGERNAME><ISDEEMEDPOSITIVE>No<\/ISDEEMEDPOSITIVE><AMOUNT>600\.00<\/AMOUNT>/);
  assert.match(doc, /<LEDGER NAME="Output CGST" ACTION="Create">/);
});

test('waiters cannot see the GST report; bad dates are refused', async () => {
  const waiter = await createStaff(srv.db, cafe.id, 'waiter');
  const t = (await login(srv.base, waiter.email)).token;
  assert.equal((await api(srv.base, 'GET', '/reports/gst', { token: t })).status, 403);
  assert.equal((await api(srv.base, 'GET', '/reports/gst?from=2026-12-10&to=2026-12-01', { token: owner })).status, 400);
  assert.equal((await api(srv.base, 'GET', '/reports/gst?from=junk', { token: owner })).status, 400);
});

test('every Tally voucher balances, with fees, tips and paise', () => {
  const rows = [
    { order_number: 1, bill_date: '2026-12-01', tax_rate: 5, tax_amount: 4.76, final_amount: 112.33, tip_amount: 5, delivery_fee: 0, platform_fee: 7.57, payment_mode: 'upi' },
    { order_number: 2, bill_date: '2026-12-01', tax_rate: 18, tax_amount: 18, final_amount: 148, tip_amount: 0, delivery_fee: 30, platform_fee: 0, payment_mode: 'cash' },
    { order_number: 3, bill_date: '2026-12-02', tax_rate: 0, tax_amount: 0, final_amount: 50, payment_mode: 'card' },
  ];
  const rep = summarise({ cafe: { name: 'X', state: 'Goa' }, rows });
  assert.equal(rep.cafe.state_code, '30');
  assert.equal(rep.gstr3b.nil_exempt, 50);
  assert.equal(rep.other_collections.app_fee, 7.57);
  const doc = tallyXml(rep);
  const vouchers = doc.split('<VOUCHER ').slice(1);
  assert.equal(vouchers.length, 2);
  for (const v of vouchers) {
    const sum = [...v.matchAll(/<AMOUNT>(-?[\d.]+)<\/AMOUNT>/g)].reduce((s, m) => s + Number(m[1]), 0);
    assert.ok(Math.abs(sum) < 0.001, `voucher does not balance: ${sum}`);
  }
  assert.equal(stateCode('29AAAAA0000A1Z5', 'Goa'), '29'); // GSTIN wins
});

test('each café numbers its own bills 1, 2, 3 with no gaps, even when cafés take turns', async () => {
  const a = await createCafe(srv.db);
  const b = await createCafe(srv.db);
  const ta = (await login(srv.base, a.email)).token;
  const tb = (await login(srv.base, b.email)).token;
  const ia = await createMenuItem(srv.db, a.id, 'Poha', 40);
  const ib = await createMenuItem(srv.db, b.id, 'Upma', 40);
  const place = async (token, item) => {
    const r = await api(srv.base, 'POST', '/orders/staff', { token, body: { order_type: 'takeaway', items: [{ menu_item_id: item.id, quantity: 1 }] } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body.order.id;
  };
  for (let i = 0; i < 3; i++) { await place(ta, ia); await place(tb, ib); }
  // A demo order doesn't take a bill number
  await srv.db.query(
    `INSERT INTO orders (cafe_id, total_amount, final_amount, source, order_type, customer_name)
     VALUES ($1, 40, 40, 'demo', 'takeaway', 'Demo')`, [a.id]);
  await place(ta, ia);
  const nums = async (c) => (await srv.db.query(
    `SELECT order_number FROM orders WHERE cafe_id = $1 AND source IS DISTINCT FROM 'demo' ORDER BY created_at`, [c.id])).rows.map((r) => r.order_number);
  assert.deepEqual(await nums(a), [1, 2, 3, 4]);
  assert.deepEqual(await nums(b), [1, 2, 3]);
});
