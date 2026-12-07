const db = require('../../db/knex');
const { validate } = require('../../support/validators');
const { slugify } = require('../../support/slug');
const { HttpError } = require('../../middleware/errors');
const { isOwner, userOf, assertBranchAccess } = require('../../support/orgScope');
const { serializeRow } = require('../../serializers/entity');
const PlanLimits = require('../../services/planLimits');

const BRANCH_COLUMNS = ['id', 'name', 'slug'];
const FORM_COLUMNS = ['id', 'name', 'is_active', 'branch_id'];

function pick(row, columns) {
  if (!row) return null;
  const out = {};
  for (const column of columns) out[column] = row[column];
  return serializeRow(out);
}

async function attachRelations(location) {
  if (!location) return null;

  const [branch, form] = await Promise.all([
    location.branch_id ? db('branches').where('id', location.branch_id).select(BRANCH_COLUMNS).first() : Promise.resolve(null),
    location.form_id ? db('forms').where('id', location.form_id).select(FORM_COLUMNS).first() : Promise.resolve(null),
  ]);

  return {
    ...serializeRow(location),
    branch: pick(branch, BRANCH_COLUMNS),
    form: pick(form, FORM_COLUMNS),
  };
}

async function index(req, res) {
  const user = userOf(req);

  const query = db('locations').select('*').orderBy('name');
  if (!isOwner(req)) query.where('organization_id', user.organization_id);
  if (user.branch_id && !isOwner(req)) query.where('branch_id', user.branch_id);
  if (req.query.branch_id) query.where('branch_id', Number(req.query.branch_id));
  if (req.query.form_id) query.where('form_id', Number(req.query.form_id));

  const rows = await query;

  const data = await Promise.all(rows.map((row) => attachRelations(row)));

  return res.json({ data });
}

async function validatedFormId(formId, branch) {
  if (!formId) return null;

  const form = await db('forms').where('id', formId).first();
  if (!form) throw new HttpError(404, 'Not Found');

  if (Number(form.organization_id) !== Number(branch.organization_id)) {
    throw new HttpError(422, 'Form belongs to another organization.');
  }
  if (form.branch_id !== null && Number(form.branch_id) !== Number(branch.id)) {
    throw new HttpError(422, 'Form is scoped to a different branch.');
  }
  const active = form.is_active === true || form.is_active === 1 || form.is_active === '1';
  if (!active) throw new HttpError(422, 'Connect an active form.');

  return form.id;
}

async function store(req, res) {
  const user = userOf(req);

  const data = await validate(req.body, {
    branch_id: ['required', 'integer', 'exists:branches,id'],
    form_id: ['nullable', 'integer', 'exists:forms,id'],
    name: ['required', 'string', 'max:120'],
    slug: ['nullable', 'string', 'max:120'],
    type: ['required', 'in:room,table,counter,other'],
    is_active: ['boolean'],
  });

  const branch = await db('branches').where('id', data.branch_id).first();
  if (!branch) throw new HttpError(404, 'Not Found');

  if (!isOwner(req) && Number(user.organization_id) !== Number(branch.organization_id)) {
    throw new HttpError(403, 'Forbidden');
  }
  assertBranchAccess(req, branch.id);

  const organization = await db('organizations').where('id', branch.organization_id).first();
  await PlanLimits.assertCanAddLocation(organization);

  const formId = await validatedFormId(data.form_id, branch);

  const now = new Date();
  const [id] = await db('locations').insert({
    organization_id: branch.organization_id,
    branch_id: branch.id,
    form_id: formId,
    name: data.name,
    slug: data.slug || slugify(data.name),
    type: data.type,
    is_active: data.is_active === undefined ? 1 : data.is_active ? 1 : 0,
    created_at: now,
    updated_at: now,
  });

  const location = await db('locations').where('id', id).first();
  const organizationSlug = (await db('organizations').where('id', branch.organization_id).select('slug').first())?.slug;

  return res.status(201).json({
    data: await attachRelations(location),
    public_path: `/f/${organizationSlug}/${branch.slug}/${location.slug}`,
  });
}

async function update(req, res) {
  const user = userOf(req);
  const location = await db('locations').where('id', req.params.location).first();
  if (!location) throw new HttpError(404, 'Not Found');

  if (!isOwner(req) && Number(user.organization_id) !== Number(location.organization_id)) {
    throw new HttpError(403, 'Forbidden');
  }
  assertBranchAccess(req, location.branch_id);

  const data = await validate(req.body, {
    name: ['sometimes', 'string', 'max:120'],
    slug: ['sometimes', 'string', 'max:120'],
    type: ['sometimes', 'in:room,table,counter,other'],
    form_id: ['nullable', 'integer', 'exists:forms,id'],
    is_active: ['boolean'],
  });

  if (data.slug) {
    const clash = await db('locations')
      .where('branch_id', location.branch_id)
      .where('slug', data.slug)
      .whereNot('id', location.id)
      .first();
    if (clash) throw new HttpError(422, 'That value is already taken.');
  }

  if (Object.prototype.hasOwnProperty.call(data, 'form_id')) {
    const branch = await db('branches').where('id', location.branch_id).first();
    data.form_id = await validatedFormId(data.form_id, branch);
  }

  const patch = { ...data, updated_at: new Date() };
  if (Object.prototype.hasOwnProperty.call(patch, 'is_active')) patch.is_active = patch.is_active ? 1 : 0;

  await db('locations').where('id', location.id).update(patch);

  const fresh = await db('locations').where('id', location.id).first();

  return res.json({ data: await attachRelations(fresh) });
}

async function destroy(req, res) {
  const user = userOf(req);
  const location = await db('locations').where('id', req.params.location).first();
  if (!location) throw new HttpError(404, 'Not Found');

  if (!isOwner(req) && Number(user.organization_id) !== Number(location.organization_id)) {
    throw new HttpError(403, 'Forbidden');
  }
  assertBranchAccess(req, location.branch_id);

  await db('locations').where('id', location.id).delete();

  return res.json({ message: 'Location deleted' });
}

module.exports = { index, store, update, destroy };
