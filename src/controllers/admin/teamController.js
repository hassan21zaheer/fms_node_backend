const db = require('../../db/knex');
const { validate } = require('../../support/validators');
const { HttpError, ValidationError } = require('../../middleware/errors');
const { isOwner, userOf } = require('../../support/orgScope');
const RolePermissions = require('../../support/rolePermissions');

async function roleId(name) {
  const row = await db('roles').where('name', name).first();
  return row ? Number(row.id) : null;
}

async function rolePermissionNames(name) {
  return db('permissions as p')
    .join('role_has_permissions as rp', 'rp.permission_id', 'p.id')
    .join('roles as r', 'r.id', 'rp.role_id')
    .where('r.name', name)
    .orderBy('p.name')
    .pluck('p.name');
}

async function syncRolePermissions(name, permissions) {
  const id = await roleId(name);
  if (!id) throw new HttpError(404, 'Not Found');

  await db('role_has_permissions').where('role_id', id).delete();

  if (permissions.length === 0) return;

  const rows = await db('permissions').whereIn('name', permissions).select('id');
  if (rows.length === 0) return;

  await db('role_has_permissions').insert(rows.map((row) => ({ role_id: id, permission_id: row.id })));
}

async function options(req, res) {
  const auth = userOf(req);

  const branchQuery = db('branches as b')
    .join('organizations as o', 'o.id', 'b.organization_id')
    .select('b.id', 'b.name', 'b.organization_id', 'o.name as organization_name')
    .orderBy('b.name');

  if (!isOwner(req)) branchQuery.where('b.organization_id', auth.organization_id);
  else if (req.query.organization_id) branchQuery.where('b.organization_id', Number(req.query.organization_id));

  if (auth.role === 'admin' && auth.branch_id) branchQuery.where('b.id', auth.branch_id);

  const branches = await branchQuery;

  const roleNames = isOwner(req)
    ? RolePermissions.ROLES
    : auth.role === 'superadmin'
      ? ['superadmin', 'admin', 'staff']
      : ['admin', 'staff'];

  return res.json({
    branches: branches.map((branch) => ({
      id: Number(branch.id),
      name: branch.name,
      organization_id: Number(branch.organization_id),
      organization_name: branch.organization_name,
    })),
    roles: roleNames.map((role) => ({ value: role, label: RolePermissions.label(role) })),
    branch_locked: Boolean(auth.role === 'admin' && auth.branch_id),
  });
}

async function rolesPayload(req) {
  const auth = userOf(req);

  const memberQuery = db('users').select('role');
  if (!isOwner(req)) memberQuery.where('organization_id', auth.organization_id);
  const members = await memberQuery;

  const membership = new Map();
  for (const member of members) membership.set(member.role, (membership.get(member.role) ?? 0) + 1);

  const roles = [];
  for (const name of RolePermissions.ROLES) {
    roles.push({
      name,
      label: RolePermissions.label(name),
      locked: name === 'owner',
      permissions: await rolePermissionNames(name),
      defaults: RolePermissions.defaults(name),
      required: RolePermissions.required(name),
      assignable: RolePermissions.assignable(name),
      member_count: membership.get(name) ?? 0,
    });
  }

  const catalog = Object.entries(RolePermissions.catalog).map(([key, item]) => ({ key, ...item }));

  return { roles, catalog, can_edit: isOwner(req) };
}

async function roles(req, res) {
  return res.json(await rolesPayload(req));
}

async function updateRolePermissions(req, res) {
  if (!isOwner(req)) throw new HttpError(403, 'Forbidden');

  const role = req.params.role;
  if (role === 'owner') throw new HttpError(422, 'The owner always has every permission.');

  const data = await validate(req.body, {
    permissions: ['required', 'array'],
    'permissions.*': ['string'],
  });

  const permissions = [...new Set(data.permissions)];

  const allowed = RolePermissions.assignable(role);
  const notAllowed = permissions.filter((permission) => !allowed.includes(permission));
  if (notAllowed.length > 0) {
    throw new ValidationError({
      permissions: [`These permissions cannot be given to this role: ${notAllowed.join(', ')}.`],
    });
  }

  const missing = RolePermissions.required(role).filter((permission) => !permissions.includes(permission));
  if (missing.length > 0) {
    throw new ValidationError({ permissions: [`This role must keep: ${missing.join(', ')}.`] });
  }

  await syncRolePermissions(role, permissions);

  return res.json(await rolesPayload(req));
}

async function resetRolePermissions(req, res) {
  if (!isOwner(req)) throw new HttpError(403, 'Forbidden');

  const role = req.params.role;
  if (role === 'owner') throw new HttpError(422, 'The owner always has every permission.');

  await syncRolePermissions(role, RolePermissions.defaults(role));

  return res.json(await rolesPayload(req));
}

module.exports = { options, roles, updateRolePermissions, resetRolePermissions };
