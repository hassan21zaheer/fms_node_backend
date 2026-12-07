const db = require('../../db/knex');
const { validate } = require('../../support/validators');
const { HttpError } = require('../../middleware/errors');
const { userOf } = require('../../support/orgScope');
const { serializeRow } = require('../../serializers/entity');
const formResolution = require('../../services/formResolutionService');

async function loadForm(id) {
  const form = await db('forms').where('id', id).first();
  if (!form) throw new HttpError(404, 'Not Found');
  return form;
}

async function loadBranch(id) {
  const branch = await db('branches').where('id', id).first();
  if (!branch) throw new HttpError(404, 'Not Found');
  return branch;
}

function assertSameOrganization(req, form) {
  if (userOf(req).role === 'owner') return;
  if (Number(userOf(req).organization_id) !== Number(form.organization_id)) {
    throw new HttpError(403, 'Forbidden');
  }
}

function assertFormWide(form, branch) {
  if (Number(branch.organization_id) !== Number(form.organization_id)) {
    throw new HttpError(422, 'Unprocessable Entity');
  }
  if (form.branch_id !== null) {
    throw new HttpError(422, 'Overrides apply only to organization-wide forms.');
  }
}

async function index(req, res) {
  const form = await loadForm(req.params.form);
  assertSameOrganization(req, form);
  const branch = await loadBranch(req.params.branch);
  assertFormWide(form, branch);

  const rows = await formResolution.overridesForBranch(form.organization_id, branch.id, form.id);

  return res.json({
    data: rows.map((row) => ({
      ...serializeRow(row, { omit: ['question'] }),
      question: row.question ? serializeRow(row.question) : null,
    })),
  });
}

async function upsert(req, res) {
  const form = await loadForm(req.params.form);
  assertSameOrganization(req, form);
  const branch = await loadBranch(req.params.branch);
  assertFormWide(form, branch);

  const data = await validate(req.body, {
    question_id: ['required', 'integer', 'exists:questions,id'],
    is_hidden: ['boolean'],
    text_override: ['nullable', 'string'],
    is_required_override: ['nullable', 'boolean'],
    weight_override: ['nullable', 'numeric'],
    sort_order_override: ['nullable', 'integer'],
    follow_up_on_low_override: ['nullable', 'boolean'],
    low_score_threshold_override: ['nullable', 'integer', 'min:0', 'max:100'],
  });

  const question = await db('questions').where('id', data.question_id).first();
  if (!question) throw new HttpError(404, 'Not Found');
  if (Number(question.form_id) !== Number(form.id)) {
    throw new HttpError(422, 'Question does not belong to this form.');
  }

  const values = {
    branch_id: branch.id,
    question_id: question.id,
    organization_id: form.organization_id,
    form_id: form.id,
    is_hidden: data.is_hidden ? 1 : 0,
    text_override: data.text_override ?? null,
    is_required_override: data.is_required_override === undefined ? null : data.is_required_override ? 1 : 0,
    weight_override: data.weight_override ?? null,
    sort_order_override: data.sort_order_override ?? null,
    follow_up_on_low_override: data.follow_up_on_low_override === undefined ? null : data.follow_up_on_low_override ? 1 : 0,
    low_score_threshold_override: data.low_score_threshold_override ?? null,
  };

  const existing = await db('question_branch_overrides')
    .where('branch_id', branch.id)
    .where('question_id', question.id)
    .first();

  let overrideId;
  if (existing) {
    await db('question_branch_overrides').where('id', existing.id).update({ ...values, updated_at: new Date() });
    overrideId = existing.id;
  } else {
    const now = new Date();
    [overrideId] = await db('question_branch_overrides').insert({ ...values, created_at: now, updated_at: now });
  }

  const override = await db('question_branch_overrides').where('id', overrideId).first();
  const questionRow = await db('questions').where('id', question.id).select('id', 'text', 'type').first();

  return res.json({
    data: {
      ...serializeRow(override),
      question: serializeRow(questionRow),
    },
  });
}

async function destroy(req, res) {
  const form = await loadForm(req.params.form);
  assertSameOrganization(req, form);

  await db('question_branch_overrides')
    .where('form_id', form.id)
    .where('branch_id', req.params.branch)
    .where('question_id', req.params.question)
    .delete();

  return res.json({ message: 'Override removed' });
}

module.exports = { index, upsert, destroy };
