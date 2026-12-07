const { serializeRow } = require('./entity');

function userPayload(user, { organization, branch, permissions } = {}) {
  if (!user) return null;

  const org = organization ?? user.organization ?? null;
  const br = branch ?? user.branch ?? null;

  return {
    id: Number(user.id),
    name: user.name,
    email: user.email,
    phone: user.phone ?? null,
    organization_id: user.organization_id === null || user.organization_id === undefined ? null : Number(user.organization_id),
    branch_id: user.branch_id === null || user.branch_id === undefined ? null : Number(user.branch_id),
    is_active: user.is_active === true || user.is_active === 1 || user.is_active === '1',
    organization: org ? serializeRow(org) : null,
    branch: br ? serializeRow(br) : null,
    roles: user.role ? [user.role] : [],
    permissions: permissions ?? user.permissions ?? [],
  };
}

module.exports = { userPayload };
