// Café ↔ DineVerse money, one number each way.
//
// On counter-paid orders the café holds all the money, so it owes DineVerse
// the app fee (commission_amount), and DineVerse owes the café every reward it
// gave on that bill (platform_discount_amount). The two net off:
//   net > 0  → the café pays DineVerse
//   net < 0  → DineVerse pays the café (by UPI/bank, or as a credit on the
//              café's next subscription)
// Settling marks those orders 'collected' and writes one settlement row that
// says which way the money went and how, so both sides see the same record.

const r2 = (n) => Math.round(n * 100) / 100;

// Orders not yet settled (optionally only those paid up to `cutoff`)
async function cafeBalance(q, cafeId, cutoff = null) {
  const { rows: [r] } = await q.query(
    `SELECT COUNT(*)::int AS orders,
            COALESCE(SUM(commission_amount), 0)        AS fees,
            COALESCE(SUM(platform_discount_amount), 0) AS rewards,
            COALESCE(SUM(final_amount), 0)             AS gmv,
            MIN(created_at) AS first_at
       FROM orders
      WHERE cafe_id = $1 AND status = 'paid' AND commission_status = 'cash_due'
        AND ($2::timestamptz IS NULL OR COALESCE(paid_at, updated_at) <= $2)`,
    [cafeId, cutoff]
  );
  const fees = r2(parseFloat(r.fees));
  const rewards = r2(parseFloat(r.rewards));
  return { orders: r.orders, fees, rewards, gmv: r2(parseFloat(r.gmv)), net: r2(fees - rewards), first_at: r.first_at };
}

// Close the open balance: run inside the caller's transaction.
// method: upi | bank | razorpay | subscription_credit
async function settleCafe(client, cafeId, { cutoff = null, method, reference = null, notes = null } = {}) {
  const { rows } = await client.query(
    `UPDATE orders SET commission_status = 'collected', commission_collected_at = NOW()
      WHERE cafe_id = $1 AND status = 'paid' AND commission_status = 'cash_due'
        AND ($2::timestamptz IS NULL OR COALESCE(paid_at, updated_at) <= $2)
      RETURNING commission_amount, platform_discount_amount, final_amount, created_at`,
    [cafeId, cutoff]
  );
  if (!rows.length) return null;
  const fees = r2(rows.reduce((s, o) => s + parseFloat(o.commission_amount || 0), 0));
  const rewards = r2(rows.reduce((s, o) => s + parseFloat(o.platform_discount_amount || 0), 0));
  const gmv = r2(rows.reduce((s, o) => s + parseFloat(o.final_amount || 0), 0));
  const net = r2(fees - rewards);
  const from = rows.reduce((m, o) => (o.created_at < m ? o.created_at : m), rows[0].created_at);
  const { rows: [st] } = await client.query(
    `INSERT INTO commission_settlements
       (cafe_id, period_from, period_to, orders_count, total_gmv,
        cash_commission, online_commission, total_commission,
        status, settled_at, payment_reference, notes, net_amount, method)
     VALUES ($1, $2, NOW(), $3, $4, $5, 0, $5, 'settled', NOW(), $6, $7, $8, $9)
     RETURNING *`,
    [cafeId, from, rows.length, gmv, Math.max(0, net), reference,
     [notes, `Fees ₹${fees.toFixed(2)} − DineVerse rewards ₹${rewards.toFixed(2)}`].filter(Boolean).join(' · '),
     net, method]
  );
  return { settlement: st, orders: rows.length, fees, rewards, net };
}

module.exports = { cafeBalance, settleCafe, r2 };
