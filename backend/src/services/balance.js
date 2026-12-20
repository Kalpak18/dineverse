// One balance between DineVerse and a café, the same on both screens.
//   + café owes DineVerse: app fees it collected at the counter, platform charge,
//     and DineVerse riders' pay it collected on DineVerse deliveries
//   − DineVerse owes the café: DineVerse rewards on its bills (counter or online)
// "Clear balance" settles everything up to now; a new count starts at zero and
// the settlement is kept as history.
const platformCharge = require('./platformCharge');

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

// cafeIds: array of ids, or null for every active café
async function balances(q, cafeIds = null) {
  const cfg = await platformCharge.config();
  const ids = cafeIds || (await q.query('SELECT id FROM cafes WHERE is_active = true')).rows.map((r) => r.id);
  for (const id of ids) await platformCharge.syncCharges(q, id, cfg);
  const { rows } = await q.query(
    `SELECT c.id, c.name, c.email, c.upi_id,
            COALESCE(SUM(o.commission_amount) FILTER (WHERE o.commission_status = 'cash_due'), 0)::float AS fees_held,
            COALESCE(SUM(o.dv_due) FILTER (WHERE o.commission_status = 'cash_due'), 0)::float AS delivery_held,
            COALESCE(SUM(o.platform_discount_amount) FILTER (WHERE o.commission_status = 'cash_due'), 0)::float AS rewards_counter,
            COALESCE(SUM(o.platform_discount_amount) FILTER (WHERE o.commission_status = 'auto_deducted'
                                                             AND o.commission_collected_at IS NULL), 0)::float AS rewards_online,
            COUNT(o.id) FILTER (WHERE o.commission_status = 'cash_due'
                                   OR (o.commission_status = 'auto_deducted' AND o.commission_collected_at IS NULL
                                       AND COALESCE(o.platform_discount_amount, 0) > 0))::int AS orders,
            COALESCE(pc.due, 0)::float AS charges,
            cl.id AS claim_id, cl.amount::float AS claim_amount, cl.reference AS claim_reference,
            cl.method AS claim_method, cl.created_at AS claim_at, cl.proof_key AS claim_proof
       FROM cafes c
       LEFT JOIN orders o ON o.cafe_id = c.id AND (o.status = 'paid' OR (o.status = 'cancelled' AND o.cancel_after_served))
       LEFT JOIN (SELECT cafe_id, SUM(amount) AS due FROM platform_charges WHERE status = 'due' GROUP BY cafe_id) pc
              ON pc.cafe_id = c.id
       LEFT JOIN LATERAL (SELECT id, amount, reference, method, created_at, proof_key FROM balance_claims
                           WHERE cafe_id = c.id AND status = 'pending' ORDER BY created_at DESC LIMIT 1) cl ON true
      WHERE c.id = ANY($1::uuid[])
      GROUP BY c.id, pc.due, cl.id, cl.amount, cl.reference, cl.method, cl.created_at, cl.proof_key`,
    [ids]
  );
  return rows.map((r) => {
    const net = r2(r.fees_held + r.delivery_held - r.rewards_counter - r.rewards_online + r.charges);
    return {
      cafe_id: r.id, name: r.name, email: r.email, upi_id: r.upi_id,
      fees_held: r2(r.fees_held), delivery_held: r2(r.delivery_held),
      rewards: r2(r.rewards_counter + r.rewards_online), charges: r2(r.charges),
      orders: r.orders,
      net,                                    // + café pays DineVerse, − DineVerse pays the café
      cafe_owes: Math.max(0, net), dineverse_owes: Math.max(0, -net),
      pending_claim: r.claim_id ? {
        id: r.claim_id, amount: r.claim_amount, reference: r.claim_reference, method: r.claim_method, at: r.claim_at,
        proof_key: r.claim_proof || null,
      } : null,
    };
  });
}

async function balanceOf(q, cafeId) {
  return (await balances(q, [cafeId]))[0] || null;
}

// Clear the balance: mark everything counted as settled, store the settlement
// (history by month), and close any "I've paid" claim. Runs in the caller's
// transaction. Returns the settlement row.
async function settle(client, cafeId, { method = 'upi', reference = null, notes = null, by = 'admin', adminProofKey = null } = {}) {
  const b = await balanceOf(client, cafeId);
  if (!b || (b.orders === 0 && !(b.charges > 0))) return null;
  const { rows: orders } = await client.query(
    `UPDATE orders SET commission_status = CASE WHEN commission_status = 'cash_due' THEN 'collected' ELSE commission_status END,
                       commission_collected_at = NOW()
      WHERE cafe_id = $1 AND (status = 'paid' OR (status = 'cancelled' AND cancel_after_served))
        AND (commission_status = 'cash_due'
             OR (commission_status = 'auto_deducted' AND commission_collected_at IS NULL
                 AND COALESCE(platform_discount_amount, 0) > 0))
      RETURNING final_amount, created_at`, [cafeId]);
  const gmv = r2(orders.reduce((s, o) => s + parseFloat(o.final_amount || 0), 0));
  const from = orders.length ? orders.reduce((m, o) => (o.created_at < m ? o.created_at : m), orders[0].created_at) : new Date();
  const detail = [
    b.fees_held > 0 && `App fees ₹${b.fees_held.toFixed(2)}`,
    b.delivery_held > 0 && `DineVerse delivery ₹${b.delivery_held.toFixed(2)}`,
    b.charges > 0 && `Platform charge ₹${b.charges.toFixed(2)}`,
    b.rewards > 0 && `Rewards credited −₹${b.rewards.toFixed(2)}`,
  ].filter(Boolean).join(' · ');
  const { rows: [s] } = await client.query(
    `INSERT INTO commission_settlements
       (cafe_id, period_from, period_to, orders_count, total_gmv, cash_commission, online_commission, total_commission,
        status, settled_at, payment_reference, notes, net_amount, method, cafe_proof_key, admin_proof_key)
     VALUES ($1, $2, NOW(), $3, $4, $5, 0, $5, 'settled', NOW(), $6, $7, $8, $9, $10, $11) RETURNING *`,
    [cafeId, from, orders.length, gmv, Math.max(0, b.net), reference || b.pending_claim?.reference || null,
     [notes, detail].filter(Boolean).join(' · ') || null, b.net, method,
     b.pending_claim?.proof_key || null, adminProofKey]);
  await platformCharge.settleDue(client, cafeId, s.id);
  await client.query(
    `UPDATE balance_claims SET status = 'confirmed', resolved_at = NOW(), settlement_id = $2
      WHERE cafe_id = $1 AND status = 'pending'`, [cafeId, s.id]);
  return { settlement: s, balance: b, by };
}

module.exports = { balances, balanceOf, settle };
