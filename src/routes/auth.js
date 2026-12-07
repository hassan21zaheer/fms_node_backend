const express = require('express');
const controller = require('../controllers/authController');
const { authenticate } = require('../middleware/authenticate');
const { asyncWrap } = require('../middleware/errors');
const { loginLimiter, registerLimiter, passwordLimiter } = require('../middleware/rateLimits');

const router = express.Router();

router.post('/login', loginLimiter, asyncWrap(controller.login));
router.post('/register', registerLimiter, asyncWrap(controller.register));
router.post('/forgot-password', passwordLimiter, asyncWrap(controller.forgotPassword));
router.post('/reset-password', passwordLimiter, asyncWrap(controller.resetPassword));

router.use(authenticate);

router.get('/me', asyncWrap(controller.me));
router.post('/logout', asyncWrap(controller.logout));
router.post('/logout-all', asyncWrap(controller.logoutAll));
router.post('/change-password', asyncWrap(controller.changePassword));

module.exports = router;
