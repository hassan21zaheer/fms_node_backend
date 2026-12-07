const db = require('../../db/knex');
const { validate } = require('../../support/validators');
const { HttpError, ValidationError } = require('../../middleware/errors');
const { userOf } = require('../../support/orgScope');
const { serializeRow } = require('../../serializers/entity');
const { questionPayload } = require('../../serializers/form');
const { authorizeForm } = require('./formController');

const QUESTION_TYPES = 'star,emoji,single_choice,multi_choice,yes_no,nps,text';

async function loadForm(id) {
  const form = await db('forms').where('id', id).first();
  if (!form) throw new HttpError(404, 'Not Found');
  return form;
}

async function loadQuestion(id) {
  const question = await db('questions').where('id', id).first();
  if (!question) throw new HttpError(404, 'Not Found');
  return question;
}

function questionRules(typeRequired) {
  return {
    form_category_id: ['nullable', 'integer', 'exists:form_categories,id'],
    text: [typeRequired ? 'required' : 'sometimes', 'string'],
    type: typeRequired ? ['required', `in:${QUESTION_TYPES}`] : ['sometimes', `in:${QUESTION_TYPES}`],
    is_required: ['boolean'],
    sort_order: ['integer'],
    weight: ['numeric', 'min:0', 'max:5'],
    is_critical: ['boolean'],
    follow_up_on_low: ['boolean'],
    low_score_threshold: ['integer'],
    is_active: ['boolean'],
    options: ['array'],
    'options.*.label': ['required_with:options', 'string'],
    'options.*.score_value': ['numeric'],
    'options.*.sort_order': ['integer'],
  };
}

function assertScoredWeight(type, weight) {
  if (type !== 'text' && Number(weight) < 1) {
    throw new ValidationError({ weight: ['A scored question needs a weight from 1 to 5.'] });
  }
}

async function questionWithOptions(id) {
  const question = await loadQuestion(id);
  const options = await db('question_options').where('question_id', id).orderBy('sort_order');
  return questionPayload({ ...question, options });
}

function optionRows(questionId, options, now) {
  return options.map((option, index) => ({
    question_id: questionId,
    label: option.label,
    score_value: option.score_value ?? 0,
    sort_order: option.sort_order ?? index,
    created_at: now,
    updated_at: now,
  }));
}

async function store(req, res) {
  const form = await loadForm(req.params.form);
  authorizeForm(req, form);

  const data = await validate(req.body, questionRules(true));
  assertScoredWeight(data.type, data.weight ?? 1);

  const now = new Date();
  const questionId = await db.transaction(async (trx) => {
    const [id] = await trx('questions').insert({
      organization_id: form.organization_id,
      form_id: form.id,
      form_category_id: data.form_category_id ?? null,
      text: data.text,
      type: data.type,
      is_required: data.is_required === undefined ? 1 : data.is_required ? 1 : 0,
      sort_order: data.sort_order ?? 0,
      weight: data.weight ?? 1,
      is_critical: data.is_critical ? 1 : 0,
      follow_up_on_low: data.follow_up_on_low ? 1 : 0,
      low_score_threshold: data.low_score_threshold ?? 40,
      is_active: data.is_active === undefined ? 1 : data.is_active ? 1 : 0,
      created_at: now,
      updated_at: now,
    });

    const options = optionRows(id, data.options || [], now);
    if (options.length) await trx('question_options').insert(options);

    return id;
  });

  return res.status(201).json({ data: await questionWithOptions(questionId) });
}

async function update(req, res) {
  const question = await loadQuestion(req.params.question);
  const form = await loadForm(question.form_id);
  authorizeForm(req, form);

  const data = await validate(req.body, questionRules(false));
  assertScoredWeight(data.type ?? question.type, data.weight ?? question.weight);

  const now = new Date();
  await db.transaction(async (trx) => {
    const options = data.options;
    delete data.options;

    const patch = { ...data, updated_at: now };
    for (const key of ['is_required', 'is_critical', 'follow_up_on_low', 'is_active']) {
      if (Object.prototype.hasOwnProperty.call(patch, key)) patch[key] = patch[key] ? 1 : 0;
    }

    if (Object.keys(patch).length > 1) {
      await trx('questions').where('id', question.id).update(patch);
    }

    if (Array.isArray(options)) {
      await trx('question_options').where('question_id', question.id).delete();
      const rows = optionRows(question.id, options, now);
      if (rows.length) await trx('question_options').insert(rows);
    }
  });

  return res.json({ data: await questionWithOptions(question.id) });
}

async function destroy(req, res) {
  const question = await loadQuestion(req.params.question);
  const form = await loadForm(question.form_id);
  authorizeForm(req, form);

  await db('questions').where('id', question.id).delete();

  return res.json({ message: 'Question deleted' });
}

async function reorder(req, res) {
  const form = await loadForm(req.params.form);
  authorizeForm(req, form);

  const data = await validate(req.body, {
    order: ['required', 'array'],
    'order.*': ['integer', 'exists:questions,id'],
  });

  for (const [index, questionId] of data.order.entries()) {
    await db('questions')
      .where('form_id', form.id)
      .where('id', questionId)
      .update({ sort_order: index + 1, updated_at: new Date() });
  }

  return res.json({ message: 'Questions reordered' });
}

module.exports = { store, update, destroy, reorder };
