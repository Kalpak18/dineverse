const router = require('express').Router();
const { authenticate } = require('../middleware/auth');
const requireRole = require('../middleware/requireRole');
const { getGstReport, exportGstCsv, exportTally } = require('../controllers/gstController');

// Tax figures are the owner's / manager's business, not floor staff's
router.get('/gst',              authenticate, requireRole('manager'), getGstReport);
router.get('/gst/invoices.csv', authenticate, requireRole('manager'), exportGstCsv);
router.post('/gst/tally',       authenticate, requireRole('manager'), exportTally);

module.exports = router;
