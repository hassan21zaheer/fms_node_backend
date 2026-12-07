const db = require('../db/knex');
const { HttpError } = require('../middleware/errors');

async function loadFormWithRelations(form) {
  const [categories, questions] = await Promise.all([
    db('form_categories').where('form_id', form.id).where('is_active', true).orderBy('sort_order'),
    db('questions').where('form_id', form.id).where('is_active', true).orderBy('sort_order'),
  ]);

  const questionIds = questions.map((question) => question.id);
  const [options, allCategories] = await Promise.all([
    questionIds.length
      ? db('question_options').whereIn('question_id', questionIds).orderBy('sort_order')
      : Promise.resolve([]),
    db('form_categories').where('form_id', form.id),
  ]);

  const optionsByQuestion = new Map();
  for (const option of options) {
    const key = Number(option.question_id);
    const list = optionsByQuestion.get(key) || [];
    list.push(option);
    optionsByQuestion.set(key, list);
  }
  const categoryMap = new Map(allCategories.map((category) => [Number(category.id), category]));

  return {
    ...form,
    categories,
    questions: questions.map((question) => ({
      ...question,
      options: optionsByQuestion.get(Number(question.id)) || [],
      category: question.form_category_id ? categoryMap.get(Number(question.form_category_id)) || null : null,
    })),
  };
}

async function applyBranchOverrides(organization, branch, orgForm, mode) {
  const overrides = await db('question_branch_overrides')
    .where('organization_id', organization.id)
    .where('branch_id', branch.id)
    .where('form_id', orgForm.id);

  const overrideMap = new Map(overrides.map((override) => [Number(override.question_id), override]));

  const effectiveQuestions = orgForm.questions
    .map((question) => {
      const override = overrideMap.get(Number(question.id)) || null;
      if (override && Boolean(override.is_hidden)) return null;

      const copy = { ...question };
      if (override) {
        if (override.text_override !== null && override.text_override !== undefined) copy.text = override.text_override;
        if (override.is_required_override !== null && override.is_required_override !== undefined) {
          copy.is_required = override.is_required_override;
        }
        if (override.weight_override !== null && override.weight_override !== undefined) copy.weight = override.weight_override;
        if (override.sort_order_override !== null && override.sort_order_override !== undefined) {
          copy.sort_order = override.sort_order_override;
        }
        if (override.follow_up_on_low_override !== null && override.follow_up_on_low_override !== undefined) {
          copy.follow_up_on_low = override.follow_up_on_low_override;
        }
        if (override.low_score_threshold_override !== null && override.low_score_threshold_override !== undefined) {
          copy.low_score_threshold = override.low_score_threshold_override;
        }
        copy.has_branch_override = true;
      } else {
        copy.has_branch_override = false;
      }

      return copy;
    })
    .filter(Boolean)
    .sort((a, b) => Number(a.sort_order) - Number(b.sort_order));

  return {
    ...orgForm,
    questions: effectiveQuestions,
    resolution_mode: mode,
    applied_overrides_count: overrides.length,
  };
}

async function resolveForLocation(organization, branch, location) {
  if (location.form_id) {
    const linked = await db('forms')
      .where('organization_id', organization.id)
      .where('id', location.form_id)
      .where('is_active', true)
      .first();

    if (linked) {
      const form = await loadFormWithRelations(linked);
      if (linked.branch_id === null) {
        return applyBranchOverrides(organization, branch, form, 'location_form_with_overrides');
      }

      return { ...form, resolution_mode: 'location_form' };
    }
  }

  return resolveForBranch(organization, branch);
}

async function resolveForBranch(organization, branch) {
  const branchForm = await db('forms')
    .where('organization_id', organization.id)
    .where('branch_id', branch.id)
    .where('is_active', true)
    .orderBy('id', 'desc')
    .first();

  if (branchForm) {
    const form = await loadFormWithRelations(branchForm);
    return { ...form, resolution_mode: 'branch_form' };
  }

  const orgForm = await db('forms')
    .where('organization_id', organization.id)
    .whereNull('branch_id')
    .where('is_active', true)
    .orderBy('id', 'desc')
    .first();

  if (!orgForm) throw new HttpError(404, 'Not Found');

  return applyBranchOverrides(organization, branch, await loadFormWithRelations(orgForm), 'org_form_with_overrides');
}

async function overridesForBranch(organizationId, branchId, formId) {
  const overrides = await db('question_branch_overrides')
    .where('organization_id', organizationId)
    .where('branch_id', branchId)
    .where('form_id', formId);

  if (overrides.length === 0) return [];

  const questions = await db('questions')
    .whereIn('id', overrides.map((override) => override.question_id))
    .select('id', 'text', 'type');
  const questionMap = new Map(questions.map((question) => [Number(question.id), question]));

  return overrides.map((override) => ({
    ...override,
    question: questionMap.get(Number(override.question_id)) || null,
  }));
}

module.exports = {
  resolveForLocation,
  resolveForBranch,
  overridesForBranch,
  loadFormWithRelations,
  applyBranchOverrides,
};
