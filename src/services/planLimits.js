const db = require('../db/knex');
const { HttpError } = require('../middleware/errors');
const { isPast, toIso, diffInDays, formattedDate } = require('../support/dates');

async function planFor(organization) {
  if (!organization || !organization.plan_id) return null;
  return db('plans').where('id', organization.plan_id).first();
}

async function locationLimit(organization) {
  const plan = await planFor(organization);
  return plan ? plan.location_limit : null;
}

function isExpired(organization) {
  return organization.plan_expires_at !== null && organization.plan_expires_at !== undefined && isPast(organization.plan_expires_at);
}

function assertPlanActive(organization) {
  if (!isExpired(organization)) return;

  throw new HttpError(
    422,
    `The plan for ${organization.name} expired on ${formattedDate(organization.plan_expires_at)}. Renew it before adding anything new.`,
  );
}

async function assertCanAddBranch(organization) {
  assertPlanActive(organization);

  const row = await db('branches').where('organization_id', organization.id).count({ total: '*' }).first();
  const used = Number(row?.total ?? 0);

  if (used >= Number(organization.branch_limit)) {
    throw new HttpError(422, `Branch limit reached (${organization.branch_limit}). Upgrade the plan to add more branches.`);
  }
}

async function assertCanAddLocation(organization) {
  assertPlanActive(organization);

  const limit = await locationLimit(organization);
  if (limit === null) return;

  const row = await db('locations').where('organization_id', organization.id).count({ total: '*' }).first();
  if (Number(row?.total ?? 0) >= Number(limit)) {
    throw new HttpError(422, `Location limit reached (${limit}). Upgrade the plan to add more locations.`);
  }
}

async function usage(organization) {
  const [branches, locations, users, responses, limit] = await Promise.all([
    db('branches').where('organization_id', organization.id).count({ total: '*' }).first(),
    db('locations').where('organization_id', organization.id).count({ total: '*' }).first(),
    db('users').where('organization_id', organization.id).count({ total: '*' }).first(),
    db('submissions').where('organization_id', organization.id).count({ total: '*' }).first(),
    locationLimit(organization),
  ]);

  return {
    branches: { used: Number(branches?.total ?? 0), limit: Number(organization.branch_limit) },
    locations: { used: Number(locations?.total ?? 0), limit: limit === null ? null : Number(limit) },
    users: Number(users?.total ?? 0),
    responses: Number(responses?.total ?? 0),
  };
}

function status(organization) {
  const expiresAt = organization.plan_expires_at;

  return {
    expired: isExpired(organization),
    expires_at: expiresAt ? toIso(expiresAt) : null,
    days_left: expiresAt ? diffInDays(expiresAt) : null,
  };
}

module.exports = {
  planFor,
  locationLimit,
  isExpired,
  assertPlanActive,
  assertCanAddBranch,
  assertCanAddLocation,
  usage,
  status,
};
