const router = require('express').Router();
const { authenticate } = require('../middleware/auth');
const checkSubscription = require('../middleware/checkSubscription');
const requireRole = require('../middleware/requireRole');
const { submitRating, getRatings, replyToRating } = require('../controllers/ratingController');
const { optionalCustomer } = require('../middleware/customerAuth');

// Public: customer submits rating after paid order
router.post('/cafe/:slug/orders/:id/rate', optionalCustomer, submitRating);

// Owner: view all ratings
router.get('/', authenticate, checkSubscription, requireRole('manager'), getRatings);

// Owner/manager: answer a review publicly
router.post('/:id/reply', authenticate, checkSubscription, requireRole('manager'), replyToRating);

module.exports = router;
