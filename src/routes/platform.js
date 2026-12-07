const express = require('express');
const organizations = require('../controllers/admin/organizationController');
const plans = require('../controllers/admin/planController');
const { requirePermission } = require('../middleware/requirePermission');
const { asyncWrap } = require('../middleware/errors');

const router = express.Router();

router.get('/organizations', requirePermission('manage organizations'), asyncWrap(organizations.index));
router.get('/organizations/:organization', requirePermission('manage organizations|manage branches'), asyncWrap(organizations.show));

router.post('/organizations', requirePermission('manage organizations'), asyncWrap(organizations.store));
router.patch('/organizations/:organization', requirePermission('manage organizations'), asyncWrap(organizations.update));
router.post('/organizations/:organization/suspend', requirePermission('manage organizations'), asyncWrap(organizations.suspend));
router.post('/organizations/:organization/activate', requirePermission('manage organizations'), asyncWrap(organizations.activate));
router.delete('/organizations/:organization', requirePermission('manage organizations'), asyncWrap(organizations.destroy));
router.post('/organizations/:organization/restore', requirePermission('manage organizations'), asyncWrap(organizations.restore));

router.get('/plans', requirePermission('manage plans'), asyncWrap(plans.index));
router.post('/plans', requirePermission('manage plans'), asyncWrap(plans.store));
router.patch('/plans/:plan', requirePermission('manage plans'), asyncWrap(plans.update));
router.delete('/plans/:plan', requirePermission('manage plans'), asyncWrap(plans.destroy));

module.exports = router;
