const express = require('express');
const { authenticate } = require('../middleware/authenticate');

const router = express.Router();

router.use(require('./public'));
router.use('/auth', require('./auth'));

// Only clear the auth gate for paths we actually serve, so unknown URLs still return 404 like Laravel.
const PROTECTED_PREFIXES = [
  '/notifications', '/dashboard', '/organizations', '/plans', '/branches', '/locations',
  '/forms', '/questions', '/categories', '/templates', '/translations', '/feedback',
  '/customers', '/cases', '/team', '/users', '/reports', '/settings', '/scoring',
];

router.use((req, res, next) => {
  const path = req.path;
  const protectedPath = PROTECTED_PREFIXES.some(
    (prefix) => path === prefix || path.startsWith(`${prefix}/`)
  );

  return protectedPath ? authenticate(req, res, next) : next();
});

router.use(require('./notifications'));
router.use(require('./platform'));
router.use(require('./structure'));
router.use(require('./forms'));
router.use(require('./feedback'));
router.use(require('./reports'));
router.use(require('./team'));
router.use(require('./settings'));

module.exports = router;
