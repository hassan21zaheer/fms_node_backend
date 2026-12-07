const db = require('../../db/knex');
const { validate } = require('../../support/validators');
const { HttpError, ValidationError } = require('../../middleware/errors');
const { resolveOrganizationId, assertSameOrganization } = require('../../support/orgScope');
const { serializeRow } = require('../../serializers/entity');
const scoringService = require('../../services/scoringService');
const settingsController = require('./settingsController');

async function settingsFor(req, organizationId) {
  const id = organizationId
    ?? resolveOrganizationId(req, req.body?.organization_id ?? req.query.organization_id);

  return settingsController.settingsFor(id);
}

function recommended() {
  const defaults = settingsController.scoringDefaults();
  delete defaults.customer_fields;
  return {
    ...defaults,
    rating_bands: JSON.parse(defaults.rating_bands),
  };
}

async function show(req, res) {
  const settings = await settingsFor(req);

  return res.json({
    data: serializeRow(settings),
    recommended: recommended(),
    priority_limits: { urgent_below: 35, high_below: 50 },
  });
}

function parseBands(raw) {
  if (!Array.isArray(raw) || raw.length < 2 || raw.length > 8) {
    throw new ValidationError({ rating_bands: ['The rating bands field must have between 2 and 8 items.'] });
  }

  return raw.map((band, index) => {
    const label = typeof band?.label === 'string' ? band.label.trim() : '';
    const min = Number(band?.min);
    const max = Number(band?.max);

    if (!label || label.length > 40) {
      throw new ValidationError({ rating_bands: [`Rating band ${index + 1} must have a label of at most 40 characters.`] });
    }
    if (!Number.isInteger(min) || min < 0 || min > 100 || !Number.isInteger(max) || max < 0 || max > 100) {
      throw new ValidationError({ rating_bands: [`Rating band ${index + 1} must use whole numbers from 0 to 100.`] });
    }

    return { label, min, max };
  });
}

function validatedBands(bands) {
  const sorted = [...bands].sort((a, b) => a.min - b.min);

  let problem = null;
  let expectedMin = 0;

  for (const band of sorted) {
    if (band.max < band.min) {
      problem = `${band.label}: the top of the range is below its start.`;
    } else if (band.min !== expectedMin) {
      problem = band.min > expectedMin
        ? `Scores ${expectedMin} to ${band.min - 1} are not covered by any band.`
        : `${band.label} overlaps the band before it.`;
    }

    if (problem) break;
    expectedMin = band.max + 1;
  }

  if (!problem && expectedMin !== 101) {
    problem = `Scores ${expectedMin} to 100 are not covered by any band.`;
  }

  if (problem) throw new ValidationError({ rating_bands: [problem] });

  return sorted;
}

async function update(req, res) {
  const settings = await settingsFor(req);

  const data = await validate(req.body, {
    flag_on_overall: ['required', 'boolean'],
    flag_threshold: ['required', 'numeric', 'min:0', 'max:100'],
    flag_on_critical_question: ['required', 'boolean'],
    critical_threshold: ['required', 'numeric', 'min:0', 'max:100'],
    flag_on_category: ['required', 'boolean'],
    flag_category_threshold: ['required', 'numeric', 'min:0', 'max:100'],
    rating_bands: ['required', 'array'],
  });

  const bands = validatedBands(parseBands(req.body.rating_bands));

  await db('scoring_settings').where('id', settings.id).update({
    flag_on_overall: data.flag_on_overall ? 1 : 0,
    flag_threshold: Number(data.flag_threshold),
    flag_on_critical_question: data.flag_on_critical_question ? 1 : 0,
    critical_threshold: Number(data.critical_threshold),
    flag_on_category: data.flag_on_category ? 1 : 0,
    flag_category_threshold: Number(data.flag_category_threshold),
    rating_bands: JSON.stringify(bands),
    updated_at: new Date(),
  });

  const fresh = await db('scoring_settings').where('id', settings.id).first();

  return res.json({ data: serializeRow(fresh) });
}

async function updateCategoryWeights(req, res) {
  const form = await db('forms').where('id', req.params.form).first();
  if (!form) throw new HttpError(404, 'Not Found');
  assertSameOrganization(req, form);

  const weights = req.body?.weights;
  if (!weights || typeof weights !== 'object' || Array.isArray(weights) || Object.keys(weights).length === 0) {
    throw new ValidationError({ weights: ['The weights field is required.'] });
  }

  for (const value of Object.values(weights)) {
    if (value !== null && value !== '' && (Number.isNaN(Number(value)) || Number(value) < 0 || Number(value) > 100)) {
      throw new ValidationError({ weights: ['Each weight must be a number from 0 to 100.'] });
    }
  }

  const [categories, scoredRows] = await Promise.all([
    db('form_categories').where('form_id', form.id),
    db('questions').where('form_id', form.id).where('is_active', true).whereNot('type', 'text').where('weight', '>', 0)
      .select('form_category_id').whereNotNull('form_category_id').distinct('form_category_id'),
  ]);

  const categoryMap = new Map(categories.map((category) => [Number(category.id), category]));
  const scoredIds = [...new Set(scoredRows.map((row) => Number(row.form_category_id)))];

  for (const key of Object.keys(weights)) {
    if (!categoryMap.has(Number(key))) throw new HttpError(422, 'Unknown category in weights.');
  }

  const total = scoredIds.reduce((sum, categoryId) => sum + Number(weights[categoryId] ?? 0), 0);
  if (scoredIds.length > 0 && Math.abs(total - 100) > 0.05) {
    throw new ValidationError({
      weights: [`Category weights must add up to 100. They currently add up to ${round2(total)}.`],
    });
  }

  for (const [categoryId, weight] of Object.entries(weights)) {
    await db('form_categories').where('id', Number(categoryId)).update({
      weight: weight === null || weight === '' ? null : Number(weight),
      updated_at: new Date(),
    });
  }

  const fresh = await db('form_categories').where('form_id', form.id).orderBy('id');

  return res.json({ data: fresh.map((category) => serializeRow(category)) });
}

function round2(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

async function preview(req, res) {
  const form = await db('forms').where('id', req.params.form).first();
  if (!form) throw new HttpError(404, 'Not Found');
  assertSameOrganization(req, form);

  const answers = req.body?.answers;
  if (!Array.isArray(answers) || answers.length === 0) {
    throw new ValidationError({ answers: ['The answers field is required.'] });
  }
  for (const answer of answers) {
    if (!answer || answer.question_id === undefined || answer.question_id === null) {
      throw new ValidationError({ answers: ['Every answer needs a question_id.'] });
    }
  }

  const questions = await db('questions').where('form_id', form.id);
  const [options, categories] = await Promise.all([
    db('question_options').whereIn('question_id', questions.map((question) => question.id)),
    db('form_categories').where('form_id', form.id),
  ]);

  const optionsByQuestion = new Map();
  for (const option of options) {
    const key = Number(option.question_id);
    const list = optionsByQuestion.get(key) || [];
    list.push(option);
    optionsByQuestion.set(key, list);
  }
  const categoryMap = new Map(categories.map((category) => [Number(category.id), category]));

  const hydrated = questions.map((question) => ({
    ...question,
    options: optionsByQuestion.get(Number(question.id)) || [],
    category: question.form_category_id ? categoryMap.get(Number(question.form_category_id)) || null : null,
  }));

  const settings = await settingsController.settingsFor(form.organization_id);
  const result = await scoringService.evaluate({ ...form, questions: hydrated }, settings, answers, false);

  return res.json({
    overall_score: result.overall_score,
    rating_band: result.rating_band,
    is_flagged: result.is_flagged,
    flag_reasons: result.flag_reasons,
    category_scores: result.category_scores,
    priority: result.is_flagged ? result.priority : null,
    answers: result.answer_rows.map((row) => ({
      question_id: row.question_id,
      question: row.question_text_snapshot,
      label: row.option_label_snapshot,
      score: row.score_snapshot,
      weight: row.weight_snapshot,
    })),
  });
}

module.exports = { show, update, updateCategoryWeights, preview };
