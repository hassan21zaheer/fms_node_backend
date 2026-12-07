const express = require('express');
const captchaService = require('../services/captchaService');
const publicFormController = require('../controllers/publicFormController');
const hostResolveController = require('../controllers/hostResolveController');
const { asyncWrap } = require('../middleware/errors');
const {
  captchaLimiter,
  resolveHostLimiter,
  publicFormLimiter,
  submitLimiter,
} = require('../middleware/rateLimits');

const router = express.Router();

router.get('/captcha', captchaLimiter, (req, res) => {
  if (!captchaService.enabled()) {
    return res.json({ enabled: false, captcha_id: null, question: null });
  }

  return res.json({ enabled: true, ...captchaService.challenge() });
});

router.get('/resolve-host', resolveHostLimiter, asyncWrap(hostResolveController.resolve));

router.get('/f/:org/:branch/:location', publicFormLimiter, asyncWrap(publicFormController.show));
router.post('/f/:org/:branch/:location/submit', submitLimiter, asyncWrap(publicFormController.submit));

module.exports = router;
