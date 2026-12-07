const express = require('express');
const dashboard = require('../controllers/admin/dashboardController');
const feedback = require('../controllers/admin/feedbackController');
const cases = require('../controllers/admin/caseController');
const customers = require('../controllers/admin/customerController');
const { requirePermission } = require('../middleware/requirePermission');
const { asyncWrap } = require('../middleware/errors');

const router = express.Router();

const viewFeedback = requirePermission('view feedback');
const manageCases = requirePermission('manage cases');
const manageCustomers = requirePermission('manage customers');
const contactCustomers = requirePermission('contact customers');

router.get('/dashboard', requirePermission('view feedback|view reports|manage cases'), asyncWrap(dashboard.index));

router.get('/feedback/export.csv', viewFeedback, asyncWrap(feedback.exportCsv));
router.get('/feedback/export.pdf', viewFeedback, asyncWrap(feedback.exportPdf));
router.get('/feedback/:submission/export.csv', viewFeedback, asyncWrap(feedback.exportRecordCsv));
router.get('/feedback/:submission/export.pdf', viewFeedback, asyncWrap(feedback.exportRecordPdf));
router.get('/feedback', viewFeedback, asyncWrap(feedback.index));
router.get('/feedback/:submission', viewFeedback, asyncWrap(feedback.show));
router.post('/feedback/:submission/case', manageCases, asyncWrap(feedback.escalate));

router.get('/customers/export.csv', viewFeedback, asyncWrap(customers.exportCsv));
router.get('/customers', viewFeedback, asyncWrap(customers.index));
router.get('/customers/:customer/messages', contactCustomers, asyncWrap(customers.messages));
router.post('/customers/:customer/email', contactCustomers, asyncWrap(customers.sendEmail));
router.post('/customers/:customer/whatsapp', contactCustomers, asyncWrap(customers.sendWhatsApp));
router.get('/customers/:customer', viewFeedback, asyncWrap(customers.show));
router.post('/customers', manageCustomers, asyncWrap(customers.store));
router.patch('/customers/:customer', manageCustomers, asyncWrap(customers.update));
router.delete('/customers/:customer', manageCustomers, asyncWrap(customers.destroy));

router.get('/cases/assignees', manageCases, asyncWrap(cases.assignees));
router.get('/cases', manageCases, asyncWrap(cases.index));
router.get('/cases/:feedback_case', manageCases, asyncWrap(cases.show));
router.patch('/cases/:feedback_case', manageCases, asyncWrap(cases.update));
router.post('/cases/:feedback_case/notes', manageCases, asyncWrap(cases.addNote));

module.exports = router;
