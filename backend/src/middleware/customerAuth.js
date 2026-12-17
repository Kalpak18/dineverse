const jwt = require('jsonwebtoken');
const db  = require('../config/database');
const { tokenFrom } = require('./sessionCookies');

// Customer JWTs travel in X-Customer-Token so they never collide with a staff
// login on the same browser (that one owns the Authorization header).
async function readCustomer(req) {
  const raw = tokenFrom(req, req.headers['x-customer-token'], 'CUSTOMER');
  if (!raw) return null;
  let d;
  try { d = jwt.verify(raw, process.env.JWT_SECRET); } catch { return null; }
  if (d.role !== 'CUSTOMER' || !d.customerId) return null;
  const r = await db.query(
    'SELECT id, name, email, phone, token_version, email_verified_at FROM customer_accounts WHERE id = $1 AND is_active = true',
    [d.customerId]
  );
  const c = r.rows[0];
  if (!c || (d.tv ?? 1) !== c.token_version) return null;
  return c;
}

// Attaches req.customer when a valid token is present; never blocks
exports.optionalCustomer = async (req, _res, next) => {
  try { req.customer = await readCustomer(req); } catch { req.customer = null; }
  next();
};

exports.requireCustomer = async (req, res, next) => {
  let c = null;
  try { c = await readCustomer(req); } catch {
    return res.status(503).json({ success: false, message: 'Service temporarily unavailable' });
  }
  if (!c) return res.status(401).json({ success: false, message: 'Please log in again' });
  req.customer = c;
  next();
};
