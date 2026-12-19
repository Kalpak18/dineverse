const router = require('express').Router();
const { authenticate } = require('../middleware/auth');
const requireRole = require('../middleware/requireRole');
const c = require('../controllers/stockController');

// Raw materials, recipes and the stock report: owner / manager
router.use(authenticate, requireRole('manager'));
router.get('/',                          c.listIngredients);
router.post('/ingredients',              c.createIngredient);
router.patch('/ingredients/:id',         c.updateIngredient);
router.delete('/ingredients/:id',        c.deleteIngredient);
router.post('/ingredients/:id/moves',    c.addMove);
router.get('/ingredients/:id/moves',     c.listMoves);
router.get('/recipes',                   c.listRecipes);
router.put('/recipes',                   c.saveRecipe);
router.get('/report',                    c.getStockReport);

module.exports = router;
