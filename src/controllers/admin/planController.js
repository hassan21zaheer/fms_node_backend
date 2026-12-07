const db = require('../../db/knex');
const { validate } = require('../../support/validators');
const { slugify } = require('../../support/slug');
const { HttpError } = require('../../middleware/errors');
const { serializeRow } = require('../../serializers/entity');

async function index(req, res) {
  const [plans, counts] = await Promise.all([
    db('plans').orderBy('sort_order').orderBy('price_monthly'),
    db('organizations').select('plan_id').whereNull('deleted_at').count({ total: '*' }).groupBy('plan_id'),
  ]);

  const countMap = new Map(counts.map((row) => [Number(row.plan_id), Number(row.total)]));

  return res.json({
    data: plans.map((plan) => ({
      ...serializeRow(plan),
      organizations_count: countMap.get(Number(plan.id)) ?? 0,
    })),
  });
}

async function store(req, res) {
  const data = await validate(req.body, {
    name: ['required', 'string', 'max:120'],
    slug: ['nullable', 'string', 'max:120', 'unique:plans,slug'],
    description: ['nullable', 'string', 'max:255'],
    price_monthly: ['numeric', 'min:0'],
    branch_limit: ['integer', 'min:1'],
    location_limit: ['nullable', 'integer', 'min:1'],
    features: ['nullable', 'array'],
    is_active: ['boolean'],
    sort_order: ['integer'],
  });

  const now = new Date();

  const [id] = await db('plans').insert({
    name: data.name,
    slug: data.slug || slugify(data.name),
    description: data.description ?? null,
    price_monthly: data.price_monthly ?? 0,
    branch_limit: data.branch_limit ?? 1,
    location_limit: data.location_limit ?? null,
    features: data.features ? JSON.stringify(data.features) : null,
    is_active: data.is_active === undefined ? true : data.is_active ? 1 : 0,
    sort_order: data.sort_order ?? 0,
    created_at: now,
    updated_at: now,
  });

  const plan = await db('plans').where('id', id).first();

  return res.status(201).json({ data: serializeRow(plan) });
}

async function update(req, res) {
  const plan = await db('plans').where('id', req.params.plan).first();
  if (!plan) throw new HttpError(404, 'Not Found');

  const data = await validate(req.body, {
    name: ['sometimes', 'string', 'max:120'],
    slug: ['sometimes', 'string', 'max:120', `unique:plans,slug,${plan.id}`],
    description: ['nullable', 'string', 'max:255'],
    price_monthly: ['numeric', 'min:0'],
    branch_limit: ['integer', 'min:1'],
    location_limit: ['nullable', 'integer', 'min:1'],
    features: ['nullable', 'array'],
    is_active: ['boolean'],
    sort_order: ['integer'],
  });

  const patch = { ...data, updated_at: new Date() };
  if (Object.prototype.hasOwnProperty.call(patch, 'features')) {
    patch.features = patch.features ? JSON.stringify(patch.features) : null;
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'is_active')) {
    patch.is_active = patch.is_active ? 1 : 0;
  }

  await db('plans').where('id', plan.id).update(patch);

  const fresh = await db('plans').where('id', plan.id).first();

  return res.json({ data: serializeRow(fresh) });
}

async function destroy(req, res) {
  const plan = await db('plans').where('id', req.params.plan).first();
  if (!plan) throw new HttpError(404, 'Not Found');

  const used = await db('organizations').where('plan_id', plan.id).first();
  if (used) throw new HttpError(422, 'Plan is assigned to organizations.');

  await db('plans').where('id', plan.id).delete();

  return res.json({ message: 'Plan deleted' });
}

module.exports = { index, store, update, destroy };
