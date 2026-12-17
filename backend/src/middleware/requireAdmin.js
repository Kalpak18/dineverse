const jwt = require('jsonwebtoken');
const { tokenFrom, bearer } = require('./sessionCookies');

module.exports = function requireAdmin(req, res, next) {
  const token = tokenFrom(req, bearer(req), 'ADMIN');
  if (!token) {
    return res.status(401).json({ success: false, message: 'Admin token required' });
  }
  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET);
    if (payload.role !== 'ADMIN') {
      return res.status(403).json({ success: false, message: 'Admin access only' });
    }
    req.adminId = payload.adminId;
    next();
  } catch {
    return res.status(401).json({ success: false, message: 'Invalid or expired admin token' });
  }
};
