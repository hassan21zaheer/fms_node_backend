const bcrypt = require('bcryptjs');
const db = require('../../db/knex');
const config = require('../../config');
const { validate } = require('../../support/validators');
const { slugify } = require('../../support/slug');
const { addMonths, toIso } = require('../../support/dates');
const { HttpError } = require('../../middleware/errors');
const { isOwner, userOf } = require('../../support/orgScope');
const { organizationPayload } = require('../../serializers/organization');
const { serializeRow } = require('../../serializers/entity');
const PlanLimits = require('../../services/planLimits');

const PLAN_SUMMARY = ['id', 'name', 'slug', 'branch_limit', 'location_limit', 'price_monthly'];

function scoringDefaults() {
  return {
    flag_threshold: 60,
    flag_on_overall: true,
    flag_on_critical_question: true,
    critical_threshold: 50,
    flag_on_category: true,
    flag_category_threshold: 50,
    rating_bands: JSON.stringify([
      { label: 'Excellent', min: 80, max: 100 },
      { label: 'Good', min: 60, max: 79 },
      { label: 'Needs Attention', min: 40, max: 59 },
      { label: 'Critical', min: 0, max: 39 },
    ]),
    customer_fields: JSON.stringify({ name: 'optional', phone: 'optional', email: 'optional' }),
  };
}

function pickPlanSummary(plan) {
  if (!plan) return null;
  const row = {};
  for (const key of PLAN_SUMMARY) row[key] = plan[key];
  return serializeRow(row);
}

async function fetchOrganization(id) {
  const row = await db('organizations').where('id', id).whereNull('deleted_at').first();
  if (!row) throw new HttpError(404, 'Not Found');
  return row;
}

async function index(req, res) {
  if (!isOwner(req)) throw new HttpError(403, 'Forbidden');

  const rows = await db('organizations').whereNull('deleted_at').orderBy('name');

  const [branchCounts, locationCounts, userCounts, plans] = await Promise.all([
    db('branches').select('organization_id').count({ total: '*' }).groupBy('organization_id'),
    db('locations').select('organization_id').count({ total: '*' }).groupBy('organization_id'),
    db('users').select('organization_id').count({ total: '*' }).groupBy('organization_id'),
    db('plans'),
  ]);

  const countMap = (list) => {
    const map = new Map();
    for (const row of list) map.set(Number(row.organization_id), Number(row.total));
    return map;
  };

  const branches = countMap(branchCounts);
  const locations = countMap(locationCounts);
  const users = countMap(userCounts);
  const planMap = new Map(plans.map((plan) => [Number(plan.id), plan]));

  const data = rows.map((organization) => ({
    ...organizationPayload(organization, { plan: pickPlanSummary(planMap.get(Number(organization.plan_id))), planLoaded: true }),
    branches_count: branches.get(Number(organization.id)) ?? 0,
    locations_count: locations.get(Number(organization.id)) ?? 0,
    users_count: users.get(Number(organization.id)) ?? 0,
    plan_status: PlanLimits.status(organization),
  }));

  return res.json({ data });
}

async function show(req, res) {
  const user = userOf(req);
  const organization = await fetchOrganization(req.params.organization);

  const allowed = isOwner(req) || (Number(user.organization_id) === Number(organization.id) && (user.permissions || []).includes('manage branches'));
  if (!allowed) throw new HttpError(403, 'Forbidden');

  const plan = organization.plan_id ? await db('plans').where('id', organization.plan_id).first() : null;

  const [branches, memberRows, admins] = await Promise.all([
    db('branches').where('organization_id', organization.id).select('*').orderBy('name'),
    db('users').where('organization_id', organization.id).select('branch_id').count({ total: '*' }).groupBy('branch_id'),
    db('users').where('organization_id', organization.id).whereIn('role', ['superadmin', 'admin'])
      .select('id', 'name', 'email', 'branch_id', 'is_active', 'last_login_at', 'role').orderBy('name'),
  ]);

  const locationCounts = await db('locations').where('organization_id', organization.id)
    .select('branch_id').count({ total: '*' }).groupBy('branch_id');
  const locationsByBranch = new Map(locationCounts.map((row) => [Number(row.branch_id), Number(row.total)]));
  const membersByBranch = new Map(memberRows.map((row) => [Number(row.branch_id), Number(row.total)]));

  const branchIds = branches.map((branch) => branch.id);
  const branchNames = branchIds.length
    ? await db('branches').whereIn('id', branchIds).select('id', 'name')
    : [];

  return res.json({
    data: organizationPayload(organization, { plan, planLoaded: true }),
    usage: await PlanLimits.usage(organization),
    plan_status: PlanLimits.status(organization),
    admins: admins.map((admin) => ({
      id: Number(admin.id),
      name: admin.name,
      email: admin.email,
      role: admin.role,
      branch_name: branchNames.find((branch) => Number(branch.id) === Number(admin.branch_id))?.name ?? null,
      is_active: admin.is_active === true || admin.is_active === 1 || admin.is_active === '1',
      last_login_at: toIso(admin.last_login_at),
    })),
    branches: branches.map((branch) => ({
      ...serializeRow(branch),
      locations_count: locationsByBranch.get(Number(branch.id)) ?? 0,
      members_count: membersByBranch.get(Number(branch.id)) ?? 0,
    })),
  });
}

async function store(req, res) {
  if (!isOwner(req)) throw new HttpError(403, 'Forbidden');

  const data = await validate(req.body, {
    name: ['required', 'string', 'max:120'],
    slug: ['nullable', 'string', 'max:120', 'unique:organizations,slug'],
    plan_id: ['nullable', 'integer', 'exists:plans,id'],
    branch_limit: ['integer', 'min:1'],
    superadmin_name: ['required', 'string', 'max:120'],
    superadmin_email: ['required', 'email', 'unique:users,email'],
    superadmin_password: ['required', 'string', 'min:8'],
  });

  const result = await db.transaction(async (trx) => {
    const plan = data.plan_id
      ? await trx('plans').where('id', data.plan_id).first()
      : await trx('plans').where('slug', 'starter').first();

    const now = new Date();

    const [organizationId] = await trx('organizations').insert({
      plan_id: plan ? plan.id : null,
      name: data.name,
      slug: data.slug || slugify(data.name),
      branch_limit: data.branch_limit ?? (plan ? plan.branch_limit : 3),
      plan_expires_at: addMonths(now, 1),
      welcome_text: 'We value your feedback',
      thank_you_text: 'Thank you for your feedback!',
      privacy_note: 'Your feedback helps us improve. We protect your personal data.',
      created_at: now,
      updated_at: now,
    });

    await trx('scoring_settings').insert({
      organization_id: organizationId,
      ...scoringDefaults(),
      created_at: now,
      updated_at: now,
    });

    await trx('notification_settings').insert({
      organization_id: organizationId,
      email_on_flagged: true,
      notify_emails: JSON.stringify([data.superadmin_email]),
      created_at: now,
      updated_at: now,
    });

    const [userId] = await trx('users').insert({
      organization_id: organizationId,
      name: data.superadmin_name,
      email: data.superadmin_email,
      password: bcrypt.hashSync(data.superadmin_password, config.bcryptRounds),
      role: 'superadmin',
      is_active: true,
      created_at: now,
      updated_at: now,
    });

    return { organizationId, userId };
  });

  const organization = await db('organizations').where('id', result.organizationId).first();
  const plan = organization.plan_id ? await db('plans').where('id', organization.plan_id).first() : null;

  return res.status(201).json({
    data: organizationPayload(organization, { plan, planLoaded: true }),
    superadmin: {
      id: Number(result.userId),
      email: data.superadmin_email,
    },
  });
}

async function update(req, res) {
  if (!isOwner(req)) throw new HttpError(403, 'Forbidden');

  const organization = await fetchOrganization(req.params.organization);

  const data = await validate(req.body, {
    name: ['sometimes', 'string', 'max:120'],
    status: ['sometimes', 'in:active,suspended'],
    plan_id: ['nullable', 'integer', 'exists:plans,id'],
    branch_limit: ['sometimes', 'integer', 'min:1'],
    plan_expires_at: ['nullable', 'date'],
  });

  if (Object.prototype.hasOwnProperty.call(data, 'plan_id') && data.plan_id) {
    const plan = await db('plans').where('id', data.plan_id).first();

    if (data.branch_limit === undefined) data.branch_limit = plan.branch_limit;

    const used = Number((await db('locations').where('organization_id', organization.id).count({ total: '*' }).first())?.total ?? 0);
    if (plan.location_limit !== null && used > Number(plan.location_limit)) {
      throw new HttpError(
        422,
        `${organization.name} already has ${used} locations, but the ${plan.name} plan allows ${plan.location_limit}.`,
      );
    }
  }

  if (data.branch_limit !== undefined) {
    const used = Number((await db('branches').where('organization_id', organization.id).count({ total: '*' }).first())?.total ?? 0);
    if (Number(data.branch_limit) < used) {
      throw new HttpError(422, `${organization.name} already has ${used} branches, so the limit cannot be set below that.`);
    }
  }

  const patch = { ...data, updated_at: new Date() };
  if (patch.plan_expires_at) patch.plan_expires_at = new Date(patch.plan_expires_at);

  await db('organizations').where('id', organization.id).update(patch);

  const fresh = await fetchOrganization(organization.id);
  const plan = fresh.plan_id ? await db('plans').where('id', fresh.plan_id).first() : null;

  return res.json({
    data: organizationPayload(fresh, { plan, planLoaded: true }),
    plan_status: PlanLimits.status(fresh),
  });
}

async function setStatus(req, res, status, message) {
  if (!isOwner(req)) throw new HttpError(403, 'Forbidden');

  const organization = await fetchOrganization(req.params.organization);
  await db('organizations').where('id', organization.id).update({ status, updated_at: new Date() });

  const fresh = await fetchOrganization(organization.id);
  const plan = fresh.plan_id ? await db('plans').where('id', fresh.plan_id).first() : null;

  return res.json({
    message,
    data: organizationPayload(fresh, { plan, planLoaded: true }),
  });
}

const suspend = (req, res) => setStatus(req, res, 'suspended', 'Organization suspended');
const activate = (req, res) => setStatus(req, res, 'active', 'Organization activated');

async function destroy(req, res) {
  if (!isOwner(req)) throw new HttpError(403, 'Forbidden');

  const organization = await fetchOrganization(req.params.organization);
  await db('organizations').where('id', organization.id).update({ deleted_at: new Date(), updated_at: new Date() });

  return res.json({ message: 'Organization soft-deleted' });
}

async function restore(req, res) {
  if (!isOwner(req)) throw new HttpError(403, 'Forbidden');

  const organization = await db('organizations').where('id', req.params.organization).first();
  if (!organization) throw new HttpError(404, 'Not Found');

  await db('organizations').where('id', organization.id).update({ deleted_at: null, updated_at: new Date() });

  const fresh = await fetchOrganization(organization.id);
  const plan = fresh.plan_id ? await db('plans').where('id', fresh.plan_id).first() : null;

  return res.json({
    message: 'Organization restored',
    data: organizationPayload(fresh, { plan, planLoaded: true }),
  });
}

module.exports = { index, show, store, update, suspend, activate, destroy, restore };
