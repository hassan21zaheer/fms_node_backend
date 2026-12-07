const express = require('express');
const controller = require('../controllers/notificationController');
const { asyncWrap } = require('../middleware/errors');

const router = express.Router();

router.get('/notifications', asyncWrap(controller.index));
router.post('/notifications/read-all', asyncWrap(controller.markAllRead));
router.post('/notifications/:notification/read', asyncWrap(controller.markRead));

module.exports = router;
