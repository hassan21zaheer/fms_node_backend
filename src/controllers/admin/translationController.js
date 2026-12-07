const db = require('../../db/knex');
const { validate } = require('../../support/validators');
const { HttpError } = require('../../middleware/errors');
const { userOf, resolveOrganizationId, assertSameOrganization } = require('../../support/orgScope');
const { serializeRow } = require('../../serializers/entity');
const translationService = require('../../services/translationService');

async function index(req, res) {
  const requested = req.query.organization_id ? Number(req.query.organization_id) : null;
  const organizationId = resolveOrganizationId(req, requested);

  const query = db('translations')
    .where('organization_id', organizationId)
    .orderBy('locale')
    .orderBy('translatable_type');

  if (req.query.locale) query.where('locale', String(req.query.locale).toLowerCase());
  if (req.query.type) query.where('translatable_type', String(req.query.type));

  const rows = await query;

  return res.json({ data: rows.map((row) => serializeRow(row)) });
}

async function upsert(req, res) {
  const user = userOf(req);
  const requested = req.body.organization_id ? Number(req.body.organization_id) : null;
  const organizationId = resolveOrganizationId(req, requested);

  const data = await validate(req.body, {
    organization_id: [user.role === 'owner' ? 'required' : 'nullable', 'integer'],
    translatable_type: ['required', 'in:question,question_option,form_category,organization'],
    translatable_id: ['required', 'integer'],
    locale: ['required', 'string', 'max:10'],
    field: ['required', 'string', 'max:50'],
    value: ['required', 'string'],
  });

  const translation = await translationService.upsert(
    organizationId,
    data.translatable_type,
    Number(data.translatable_id),
    data.locale,
    data.field,
    data.value
  );

  return res.json({ data: serializeRow(translation) });
}

async function destroy(req, res) {
  const translation = await db('translations').where('id', req.params.translation).first();
  if (!translation) throw new HttpError(404, 'Not Found');

  assertSameOrganization(req, translation);

  await db('translations').where('id', translation.id).delete();

  return res.json({ message: 'Translation deleted' });
}

module.exports = { index, upsert, destroy };
