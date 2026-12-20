const router = require('express').Router();
const requireAdmin = require('../middleware/requireAdmin');
const { authLimiter, otpLimiter } = require('../middleware/rateLimiter');
const {
  setup, validateLogin, login, getMe,
  getDashboard, getCafes, updateCafe, getCafeStats, notifyCafe,
  getRevenue, getTickets, replyTicket, getAnalytics,
  forgotPassword, validateResetPassword, resetPassword,
  getSettings, updateSetting, getPublicSetting,
  broadcastEmail,
  getCommissionReport, getCancellations, collectCashCommission, remindBalance, rejectBalanceClaim, presignProof, getSettlements, getGrowthStats,
} = require('../controllers/adminController');
const {
  getPlatformOffers, getPlatformOffer, createPlatformOffer,
  updatePlatformOffer, deletePlatformOffer, getPlatformOfferStats,
  adminListOwnerOffers, adminToggleOwnerOffer,
} = require('../controllers/platformOfferController');

// Public (one-time setup + login + password reset)
router.post('/setup',           authLimiter, setup);
router.post('/login',           authLimiter, validateLogin, login);
router.post('/forgot-password', otpLimiter,  forgotPassword);
router.post('/reset-password',  authLimiter, validateResetPassword, resetPassword);

// Public settings — consumed by customer-facing pages (no auth needed)
router.get('/public-settings/:key', getPublicSetting);

// Protected admin routes
router.get('/me',              requireAdmin, getMe);
router.get('/dashboard',       requireAdmin, getDashboard);
router.get('/cafes',           requireAdmin, getCafes);

// Riders who signed up themselves: ID check before they take orders
const adminRiders = require('../controllers/adminRidersController');
router.get  ('/riders',            requireAdmin, adminRiders.listRiders);
router.patch('/riders/:id/review', requireAdmin, adminRiders.reviewRider);
router.post ('/riders/:id/paid',   requireAdmin, adminRiders.markRiderPaid);

router.patch('/cafes/:id',     requireAdmin, updateCafe);
router.get('/cafes/:id/stats',  requireAdmin, getCafeStats);
router.post('/cafes/:id/notify', requireAdmin, notifyCafe);
router.get('/revenue',         requireAdmin, getRevenue);
router.get('/tickets',         requireAdmin, getTickets);
router.patch('/tickets/:id',   requireAdmin, replyTicket);
router.get('/analytics',       requireAdmin, getAnalytics);
router.get('/settings',        requireAdmin, getSettings);
router.put('/settings/:key',   requireAdmin, updateSetting);
router.get('/growth/stats',    requireAdmin, getGrowthStats);
router.post('/broadcast',      requireAdmin, broadcastEmail);

// Commission management
router.get ('/commission',              requireAdmin, getCommissionReport);
router.get ('/cancellations',           requireAdmin, getCancellations);
router.get ('/commission/settlements',  requireAdmin, getSettlements);
router.post('/commission/collect',      requireAdmin, collectCashCommission);
router.post('/commission/remind',       requireAdmin, remindBalance);
router.post('/commission/proof-upload', requireAdmin, presignProof);
router.post('/commission/claims/:id/reject', requireAdmin, rejectBalanceClaim);

// Platform offers management
router.get ('/offers',            requireAdmin, getPlatformOffers);
router.get ('/offers/:id',        requireAdmin, getPlatformOffer);
router.post('/offers',            requireAdmin, createPlatformOffer);
router.patch('/offers/:id',       requireAdmin, updatePlatformOffer);
router.delete('/offers/:id',      requireAdmin, deletePlatformOffer);
router.get ('/offers/:id/stats',  requireAdmin, getPlatformOfferStats);

// Owner offers — admin oversight (list-only + activate/pause)
router.get  ('/owner-offers',                  requireAdmin, adminListOwnerOffers);
router.patch('/owner-offers/:id/toggle',       requireAdmin, adminToggleOwnerOffer);

module.exports = router;
