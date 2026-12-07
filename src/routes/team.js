const express = require('express');
const team = require('../controllers/admin/teamController');
const users = require('../controllers/admin/userController');
const { requirePermission } = require('../middleware/requirePermission');
const { asyncWrap } = require('../middleware/errors');

const router = express.Router();

router.get('/team/options', requirePermission('manage users'), asyncWrap(team.options));
router.get('/team/roles', requirePermission('manage users'), asyncWrap(team.roles));
router.put('/team/roles/:role/permissions', requirePermission('manage users'), asyncWrap(team.updateRolePermissions));
router.post('/team/roles/:role/reset', requirePermission('manage users'), asyncWrap(team.resetRolePermissions));

router.get('/users', requirePermission('manage users'), asyncWrap(users.index));
router.get('/users/:user', requirePermission('manage users'), asyncWrap(users.show));
router.post('/users/:user/password', requirePermission('manage users'), asyncWrap(users.resetPassword));
router.post('/users/:user/sessions/revoke', requirePermission('manage users'), asyncWrap(users.revokeSessions));
router.post('/users', requirePermission('manage users'), asyncWrap(users.store));
router.put('/users/:user', requirePermission('manage users'), asyncWrap(users.update));
router.patch('/users/:user', requirePermission('manage users'), asyncWrap(users.update));
router.delete('/users/:user', requirePermission('manage users'), asyncWrap(users.destroy));

module.exports = router;
