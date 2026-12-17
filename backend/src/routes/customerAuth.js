const router = require('express').Router();
const { authLimiter, otpLimiter, publicLimiter } = require('../middleware/rateLimiter');
const { requireCustomer } = require('../middleware/customerAuth');
const c = require('../controllers/customerAuthController');

router.post('/signup-code', otpLimiter, c.signupCode);
router.post('/register', authLimiter, c.register);
router.post('/login',    authLimiter, c.login);
router.post('/forgot-password', otpLimiter, c.forgotPassword);
router.post('/reset-password',  authLimiter, c.resetPassword);

router.get('/me',          publicLimiter, requireCustomer, c.me);
router.post('/verify-email/send', otpLimiter, requireCustomer, c.verifyEmailSend);
router.post('/verify-email',      authLimiter, requireCustomer, c.verifyEmail);
router.patch('/me',        publicLimiter, requireCustomer, c.updateMe);
router.get('/orders',      publicLimiter, requireCustomer, c.myOrders);
router.post('/claim-orders', publicLimiter, requireCustomer, c.claimOrders);
router.get('/perks/:slug',    publicLimiter, requireCustomer, c.perks);
router.get('/credits',        publicLimiter, requireCustomer, c.credits);

module.exports = router;
