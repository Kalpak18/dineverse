const router = require('express').Router();
const { authenticate } = require('../middleware/auth');
const requireRole = require('../middleware/requireRole');
const requireAdmin = require('../middleware/requireAdmin');
const {
  listAccessories, adminList, adminCreate, adminUpdate, adminDelete,
} = require('../controllers/accessoryController');

// Platform admin (declared first so /admin isn't read as an owner route)
router.get   ('/admin',     requireAdmin, adminList);
router.post  ('/admin',     requireAdmin, adminCreate);
router.patch ('/admin/:id', requireAdmin, adminUpdate);
router.delete('/admin/:id', requireAdmin, adminDelete);

// Café owner and managers (the Accessories screen)
router.get('/', authenticate, requireRole('manager'), listAccessories);

module.exports = router;
