const { HttpError } = require('../middleware/errors');

const userOf = (req) => req.auth.user;

const isOwner = (req) => userOf(req).role === 'owner';

const isBranchBound = (req) => Boolean(userOf(req).branch_id) && userOf(req).role !== 'owner';

/**
 * Owner: organization_id must be supplied by the client (query for GET/DELETE, body otherwise).
 * Everyone else is locked to their own organization.
 */
function resolveOrganizationId(req, requested) {
  const user = userOf(req);
  const value = requested ?? req.query.organization_id ?? req.body?.organization_id;

  if (isOwner(req)) {
    if (value === undefined || value === null || value === '') {
      throw new HttpError(422, 'organization_id is required.');
    }
    return Number(value);
  }

  if (!user.organization_id) throw new HttpError(403, 'Forbidden');
  return Number(user.organization_id);
}

/** Owner list endpoints: null means every organization. */
function optionalOrganizationId(req, requested) {
  const user = userOf(req);
  if (!isOwner(req)) return user.organization_id ? Number(user.organization_id) : null;

  const value = requested ?? req.query.organization_id ?? req.body?.organization_id;
  return value === undefined || value === null || value === '' ? null : Number(value);
}

function assertSameOrganization(req, row) {
  if (isOwner(req)) return;
  if (!row || Number(row.organization_id) !== Number(userOf(req).organization_id)) {
    throw new HttpError(403, 'Forbidden');
  }
}

function assertBranchAccess(req, branchId) {
  if (!isBranchBound(req)) return;
  if (Number(userOf(req).branch_id) !== Number(branchId)) throw new HttpError(403, 'Forbidden');
}

/** Branch filter for list endpoints; branch-bound users are pinned to their own branch. */
function branchFilter(req, requested) {
  const user = userOf(req);
  const value = requested ?? req.query.branch_id ?? req.body?.branch_id;

  if (isBranchBound(req)) return Number(user.branch_id);
  if (value === undefined || value === null || value === '' || value === 'all') return null;
  return Number(value);
}

function applyOrganizationScope(builder, req, column = 'organization_id') {
  const organizationId = optionalOrganizationId(req);
  return organizationId === null ? builder : builder.where(column, organizationId);
}

function applyBranchScope(builder, req, column = 'branch_id') {
  const branchId = branchFilter(req);
  return branchId === null ? builder : builder.where(column, branchId);
}

module.exports = {
  userOf,
  isOwner,
  isBranchBound,
  resolveOrganizationId,
  optionalOrganizationId,
  assertSameOrganization,
  assertBranchAccess,
  branchFilter,
  applyOrganizationScope,
  applyBranchScope,
};
