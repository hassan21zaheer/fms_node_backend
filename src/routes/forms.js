const express = require('express');
const forms = require('../controllers/admin/formController');
const questions = require('../controllers/admin/questionController');
const categories = require('../controllers/admin/categoryController');
const overrides = require('../controllers/admin/formOverrideController');
const templates = require('../controllers/admin/templateController');
const translations = require('../controllers/admin/translationController');
const { requirePermission } = require('../middleware/requirePermission');
const { asyncWrap } = require('../middleware/errors');

const router = express.Router();
const manage = requirePermission('manage forms');

router.get('/forms', manage, asyncWrap(forms.index));
router.post('/forms', manage, asyncWrap(forms.store));
router.get('/forms/:form', manage, asyncWrap(forms.show));
router.put('/forms/:form', manage, asyncWrap(forms.update));
router.patch('/forms/:form', manage, asyncWrap(forms.update));
router.post('/forms/:form/go-live', manage, asyncWrap(forms.goLive));

router.post('/forms/:form/questions', manage, asyncWrap(questions.store));
router.post('/forms/:form/questions/reorder', manage, asyncWrap(questions.reorder));
router.patch('/questions/:question', manage, asyncWrap(questions.update));
router.delete('/questions/:question', manage, asyncWrap(questions.destroy));

router.get('/forms/:form/categories', manage, asyncWrap(categories.index));
router.post('/forms/:form/categories', manage, asyncWrap(categories.store));
router.patch('/categories/:category', manage, asyncWrap(categories.update));
router.delete('/categories/:category', manage, asyncWrap(categories.destroy));

router.get('/forms/:form/branches/:branch/overrides', manage, asyncWrap(overrides.index));
router.post('/forms/:form/branches/:branch/overrides', manage, asyncWrap(overrides.upsert));
router.delete('/forms/:form/branches/:branch/overrides/:question', manage, asyncWrap(overrides.destroy));

router.get('/templates/library', manage, asyncWrap(templates.library));
router.get('/templates', manage, asyncWrap(templates.index));
router.post('/templates/apply', manage, asyncWrap(templates.apply));

router.get('/translations', manage, asyncWrap(translations.index));
router.post('/translations', manage, asyncWrap(translations.upsert));
router.delete('/translations/:translation', manage, asyncWrap(translations.destroy));

module.exports = router;
