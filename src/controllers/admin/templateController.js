const db = require('../../db/knex');
const { validate } = require('../../support/validators');
const { HttpError } = require('../../middleware/errors');
const { userOf, resolveOrganizationId } = require('../../support/orgScope');
const { formPayload } = require('../../serializers/form');
const PlanLimits = require('../../services/planLimits');
const templateService = require('../../services/templateService');

async function index(req, res) {
  const items = Object.entries(templateService.templates()).map(([key, template]) => ({
    key,
    name: template.name,
    categories: template.categories,
    question_count: template.questions.length,
  }));

  return res.json({ data: items });
}

async function library(req, res) {
  return res.json({ data: templateService.questionLibrary() });
}

async function apply(req, res) {
  const user = userOf(req);
  if (!['owner', 'superadmin', 'admin'].includes(user.role)) throw new HttpError(403, 'Forbidden');

  const data = await validate(req.body, {
    template: ['required', 'string'],
    organization_id: [user.role === 'owner' ? 'required' : 'nullable', 'integer'],
    branch_id: ['nullable', 'integer', 'exists:branches,id'],
    connect_all_locations: ['boolean'],
  });

  const organizationId = resolveOrganizationId(req, data.organization_id ?? null);
  const organization = await db('organizations').where('id', organizationId).first();
  if (!organization) throw new HttpError(404, 'Not Found');
  await PlanLimits.assertPlanActive(organization);

  const form = await templateService.apply(organizationId, data.template, data.branch_id ?? null);

  if (data.connect_all_locations) {
    const query = db('locations').where('organization_id', organizationId);
    if (data.branch_id) query.where('branch_id', Number(data.branch_id));
    await query.update({ form_id: form.id, updated_at: new Date() });
  }

  return res.status(201).json({ data: formPayload(form), ready: true });
}

module.exports = { index, library, apply };
