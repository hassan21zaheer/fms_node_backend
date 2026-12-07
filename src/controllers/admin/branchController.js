const db = require('../../db/knex');
const { validate } = require('../../support/validators');
const { slugify } = require('../../support/slug');
const { HttpError } = require('../../middleware/errors');
const { isOwner, userOf } = require('../../support/orgScope');
const { serializeRow } = require('../../serializers/entity');
const PlanLimits = require('../../services/planLimits');

async function index(req, res) {
  const user = userOf(req);

  const query = db('branches').select('*').orderBy('name');
  if (!isOwner(req)) query.where('organization_id', user.organization_id);
  else if (req.query.organization_id) query.where('organization_id', Number(req.query.organization_id));

  const branches = await query;
  const ids = branches.map((branch) => branch.id);

  if (ids.length === 0) return res.json({ data: [] });

  const [types, scores, managers] = await Promise.all([
    db('locations').whereIn('branch_id', ids).select('branch_id', 'type').count({ total: '*' }).groupBy('branch_id', 'type'),
    db('submissions').whereIn('branch_id', ids).select('branch_id').avg({ average_score: 'overall_score' }).groupBy('branch_id'),
    db('users').where('role', 'admin').where('is_active', true).whereIn('branch_id', ids)
      .select('id', 'name', 'branch_id').orderBy('id'),
  ]);

  const typeMap = new Map();
  for (const row of types) {
    const key = Number(row.branch_id);
    const list = typeMap.get(key) || [];
    list.push(row);
    typeMap.set(key, list);
  }

  const scoreMap = new Map(scores.map((row) => [Number(row.branch_id), row.average_score]));
  const managerMap = new Map();
  for (const manager of managers) {
    if (!managerMap.has(Number(manager.branch_id))) managerMap.set(Number(manager.branch_id), manager);
  }

  const data = branches.map((branch) => {
    const list = typeMap.get(Number(branch.id)) || [];
    const rooms = list.find((row) => row.type === 'room');
    const tables = list.find((row) => row.type === 'table');
    const score = scoreMap.get(Number(branch.id));

    return {
      ...serializeRow(branch),
      locations_count: Number((list.reduce((sum, row) => sum + Number(row.total), 0)) || 0),
      rooms_count: rooms ? Number(rooms.total) : 0,
      tables_count: tables ? Number(tables.total) : 0,
      average_score: score === null || score === undefined ? null : Math.round(Number(score)),
      manager_name: managerMap.get(Number(branch.id))?.name ?? null,
    };
  });

  return res.json({ data });
}

async function store(req, res) {
  const user = userOf(req);
  const organizationId = isOwner(req) ? Number(req.body.organization_id) : Number(user.organization_id);

  const data = await validate(req.body, {
    organization_id: [isOwner(req) ? 'required' : 'nullable', 'integer'],
    name: ['required', 'string', 'max:120'],
    slug: ['nullable', 'string', 'max:120'],
    address: ['nullable', 'string', 'max:255'],
    city: ['nullable', 'string', 'max:120'],
    is_active: ['boolean'],
  });

  const organization = await db('organizations').where('id', organizationId).first();
  if (!organization) throw new HttpError(404, 'Not Found');

  await PlanLimits.assertCanAddBranch(organization);

  const now = new Date();
  const [id] = await db('branches').insert({
    organization_id: organizationId,
    name: data.name,
    slug: data.slug || slugify(data.name),
    address: data.address ?? null,
    city: data.city ?? null,
    is_active: data.is_active === undefined ? 1 : data.is_active ? 1 : 0,
    created_at: now,
    updated_at: now,
  });

  const branch = await db('branches').where('id', id).first();

  return res.status(201).json({ data: serializeRow(branch) });
}

async function update(req, res) {
  const user = userOf(req);
  const branch = await db('branches').where('id', req.params.branch).first();
  if (!branch) throw new HttpError(404, 'Not Found');

  if (!isOwner(req) && Number(user.organization_id) !== Number(branch.organization_id)) {
    throw new HttpError(403, 'Forbidden');
  }

  const data = await validate(req.body, {
    name: ['sometimes', 'string', 'max:120'],
    slug: ['sometimes', 'string', 'max:120'],
    address: ['nullable', 'string', 'max:255'],
    city: ['nullable', 'string', 'max:120'],
    is_active: ['boolean'],
  });

  if (data.slug) {
    const clash = await db('branches')
      .where('organization_id', branch.organization_id)
      .where('slug', data.slug)
      .whereNot('id', branch.id)
      .first();
    if (clash) throw new HttpError(422, 'That value is already taken.');
  }

  const patch = { ...data, updated_at: new Date() };
  if (Object.prototype.hasOwnProperty.call(patch, 'is_active')) patch.is_active = patch.is_active ? 1 : 0;

  await db('branches').where('id', branch.id).update(patch);

  const fresh = await db('branches').where('id', branch.id).first();

  return res.json({ data: serializeRow(fresh) });
}

async function destroy(req, res) {
  const user = userOf(req);
  const branch = await db('branches').where('id', req.params.branch).first();
  if (!branch) throw new HttpError(404, 'Not Found');

  if (!isOwner(req) && Number(user.organization_id) !== Number(branch.organization_id)) {
    throw new HttpError(403, 'Forbidden');
  }

  await db('branches').where('id', branch.id).delete();

  return res.json({ message: 'Branch deleted' });
}

module.exports = { index, store, update, destroy };
