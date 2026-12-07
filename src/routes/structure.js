const express = require('express');
const branches = require('../controllers/admin/branchController');
const locations = require('../controllers/admin/locationController');
const qrCodes = require('../controllers/admin/qrCodeController');
const { requirePermission } = require('../middleware/requirePermission');
const { asyncWrap } = require('../middleware/errors');

const router = express.Router();

router.get('/branches', requirePermission('manage branches'), asyncWrap(branches.index));
router.post('/branches', requirePermission('manage branches'), asyncWrap(branches.store));
router.put('/branches/:branch', requirePermission('manage branches'), asyncWrap(branches.update));
router.patch('/branches/:branch', requirePermission('manage branches'), asyncWrap(branches.update));
router.delete('/branches/:branch', requirePermission('manage branches'), asyncWrap(branches.destroy));

router.get('/locations/qr-sheet', requirePermission('manage locations'), asyncWrap(qrCodes.sheet));
router.get('/locations', requirePermission('manage locations'), asyncWrap(locations.index));
router.post('/locations', requirePermission('manage locations'), asyncWrap(locations.store));
router.put('/locations/:location', requirePermission('manage locations'), asyncWrap(locations.update));
router.patch('/locations/:location', requirePermission('manage locations'), asyncWrap(locations.update));
router.delete('/locations/:location', requirePermission('manage locations'), asyncWrap(locations.destroy));
router.post('/locations/:location/qr', requirePermission('manage locations'), asyncWrap(qrCodes.generate));
router.get('/locations/:location/qr/download', requirePermission('manage locations'), asyncWrap(qrCodes.download));

module.exports = router;
