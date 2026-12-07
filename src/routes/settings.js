const express = require('express');
const settings = require('../controllers/admin/settingsController');
const logo = require('../controllers/admin/logoController');
const domain = require('../controllers/admin/domainController');
const scoring = require('../controllers/admin/scoringController');
const { requirePermission } = require('../middleware/requirePermission');
const { asyncWrap } = require('../middleware/errors');
const { logoUpload } = require('../middleware/upload');

const router = express.Router();

router.get('/settings', requirePermission('manage settings'), asyncWrap(settings.show));
router.patch('/settings/organization', requirePermission('manage settings'), asyncWrap(settings.updateOrganization));
router.patch('/settings/notifications', requirePermission('manage settings'), asyncWrap(settings.updateNotifications));

router.post('/settings/logo', requirePermission('manage settings'), logoUpload, asyncWrap(logo.store));
router.delete('/settings/logo', requirePermission('manage settings'), asyncWrap(logo.destroy));

router.get('/settings/domain', requirePermission('manage settings'), asyncWrap(domain.show));
router.post('/settings/domain/connect', requirePermission('manage settings'), asyncWrap(domain.connect));
router.post('/settings/domain/verify', requirePermission('manage settings'), asyncWrap(domain.verify));
router.delete('/settings/domain', requirePermission('manage settings'), asyncWrap(domain.disconnect));

router.patch('/settings/scoring', requirePermission('manage scoring'), asyncWrap(settings.updateScoring));

router.get('/scoring/settings', requirePermission('manage scoring'), asyncWrap(scoring.show));
router.patch('/scoring/settings', requirePermission('manage scoring'), asyncWrap(scoring.update));
router.put('/scoring/forms/:form/category-weights', requirePermission('manage scoring'), asyncWrap(scoring.updateCategoryWeights));
router.post('/scoring/forms/:form/preview', requirePermission('manage scoring'), asyncWrap(scoring.preview));

module.exports = router;
