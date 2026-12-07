const express = require('express');
const reportTabs = require('../controllers/admin/reportTabsController');
const reports = require('../controllers/admin/reportController');
const { requirePermission } = require('../middleware/requirePermission');
const { asyncWrap } = require('../middleware/errors');

const router = express.Router();

router.get('/reports/filters', requirePermission('view reports|manage cases'), asyncWrap(reportTabs.filters));
router.get('/reports/cases', requirePermission('view reports|manage cases'), asyncWrap(reportTabs.casesSummary));

router.get('/reports/overview', requirePermission('view reports'), asyncWrap(reportTabs.overview));
router.get('/reports/categories', requirePermission('view reports'), asyncWrap(reportTabs.categories));
router.get('/reports/branches', requirePermission('view reports'), asyncWrap(reportTabs.branches));
router.get('/reports/locations', requirePermission('view reports'), asyncWrap(reportTabs.locations));
router.get('/reports/summary', requirePermission('view reports'), asyncWrap(reports.summary));
router.get('/reports/export.csv', requirePermission('view reports'), asyncWrap(reports.exportCsv));
router.get('/reports/export.pdf', requirePermission('view reports'), asyncWrap(reports.exportPdf));

module.exports = router;
