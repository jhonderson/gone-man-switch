const express = require('express');

const router = express.Router();

const historyController = require('../controllers/history');
const authMiddleware = require('../middlewares/auth');

router.get('/', [authMiddleware.requireLoggedIn], historyController.listHistory);
router.post('/clear', [authMiddleware.requireLoggedIn], historyController.clearHistory);

module.exports = router;
