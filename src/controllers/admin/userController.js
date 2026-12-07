const bcrypt = require('bcryptjs');
const db = require('../../db/knex');
const config = require('../../config');
const { validate } = require('../../support/validators');
const { toIso } = require('../../support/dates');
const { HttpError, ValidationError } = require('../../middleware/errors');
const { isOwner, userOf } = require('../../support/orgScope');
const PlanLimits = require('../../services/planLimits');
const RolePermissions = require('../../support/rolePermissions');

const isTrue = (value) => value === true || value === 1 || value === '1';

async function relationMaps(users) {
  const branchIds = [...new Set(users.map((user) => user.branch_id).filter((id) => id !== null))];
  const organizationIds = [...new Set(users.map((user) => user.organization_id).filter((id) => id !== null))];
  const userIds = users.map((user) => user.id);

  const [branches, organizations, tokens] = await Promise.all([
    branchIds.length ? db('branches').whereIn('id', branchIds).select('id', 'name') : Promise.resolve([]),
    organizationIds.length ? db('organizations').whereIn('id', organizationIds).select('id', 'name') : Promise.resolve([]),
    userIds.length ? db('api_tokens').whereIn('user_id', userIds).select('user_id').count({ total: '*' }).groupBy('user_id') : Promise.resolve([]),
  ]);

  return {
    branches: new Map(branches.map((row) => [Number(row.id), row.name])),
    organizations: new Map(organizations.map((row) => [Number(row.id), row.name])),
    tokens: new Map(tokens.map((row) => [Number(row.user_id), Number(row.total)])),
  };
}

function present(user, maps, sessionsOverride) {
  return {
    id: Number(user.id),
    name: user.name,
    email: user.email,
    phone: user.phone ?? null,
    organization_id: user.organization_id === null ? null : Number(user.organization_id),
    organization_name: user.organization_id === null ? null : maps.organizations.get(Number(user.organization_id)) ?? null,
    branch_id: user.branch_id === null ? null : Number(user.branch_id),
    branch_name: user.branch_id === null ? null : maps.branches.get(Number(user.branch_id)) ?? null,
    is_active: isTrue(user.is_active),
    roles: user.role ? [user.role] : [],
    role: user.role ?? null,
    last_login_at: toIso(user.last_login_at),
    sessions_count: sessionsOverride ?? maps.tokens.get(Number(user.id)) ?? 0,
    created_at: toIso(user.created_at),
  };
}

async function presentOne(user) {
  const maps = await relationMaps([user]);
  return present(user, maps);
}

async function authorizeTarget(auth, target) {
  if (auth.role !== 'owner' && (!target || Number(target.organization_id) !== Number(auth.organization_id))) {
    throw new HttpError(403, 'Forbidden');
  }

  if (auth.role === 'owner') return;

  if (target.role === 'owner') throw new HttpError(403, 'Forbidden');

  if (auth.role === 'admin') {
    if (target.role === 'superadmin') throw new HttpError(403, 'Forbidden');
    if (auth.branch_id && Number(target.branch_id) !== Number(auth.branch_id)) {
      throw new HttpError(403, 'Forbidden');
    }
  }
}

function assertMayGrantRole(auth, role) {
  if (auth.role === 'owner') return;

  const allowed = auth.role === 'superadmin' ? ['superadmin', 'admin', 'staff'] : ['admin', 'staff'];
  if (!allowed.includes(role)) throw new HttpError(403, 'Forbidden');
}

async function assertNotLastOwner(target) {
  if (target.role !== 'owner') return;

  const others = await db('users').where('role', 'owner').where('is_active', true).whereNot('id', target.id).count({ total: '*' }).first();
  if (Number(others?.total ?? 0) === 0) {
    throw new HttpError(422, 'This is the last active owner and cannot be deactivated or deleted.');
  }
}

async function validatedBranchId(branchId, organizationId) {
  if (branchId === null || branchId === undefined || branchId === '') return null;

  const belongs = await db('branches').where('id', branchId).where('organization_id', organizationId).first();
  if (!belongs) {
    throw new ValidationError({ branch_id: ['That branch does not belong to this organization.'] });
  }

  return Number(branchId);
}

async function index(req, res) {
  const auth = userOf(req);

  const query = db('users').select('*').orderBy('name');

  if (!isOwner(req)) query.where('organization_id', auth.organization_id);
  else if (req.query.organization_id) query.where('organization_id', Number(req.query.organization_id));

  if (auth.role === 'admin' && auth.branch_id) query.where('branch_id', auth.branch_id);

  if (req.query.search) {
    const search = `%${req.query.search}%`;
    query.where((inner) => inner.where('name', 'like', search).orWhere('email', 'like', search));
  }
  if (req.query.role) query.where('role', String(req.query.role));
  if (req.query.branch_id) query.where('branch_id', Number(req.query.branch_id));
  if (req.query.status) query.where('is_active', String(req.query.status) === 'active' ? 1 : 0);

  const users = await query;
  const maps = await relationMaps(users);

  return res.json({ data: users.map((user) => present(user, maps)) });
}

async function show(req, res) {
  const auth = userOf(req);
  const user = await db('users').where('id', req.params.user).first();
  if (!user) throw new HttpError(404, 'Not Found');

  await authorizeTarget(auth, user);

  const maps = await relationMaps([user]);
  const tokens = await db('api_tokens').where('user_id', user.id)
    .select('id', 'name', 'last_used_at', 'created_at')
    .orderBy('last_used_at', 'desc');

  const permissions = await db('permissions as p')
    .join('role_has_permissions as rp', 'rp.permission_id', 'p.id')
    .join('roles as r', 'r.id', 'rp.role_id')
    .where('r.name', user.role)
    .pluck('p.name');

  return res.json({
    data: {
      ...present(user, maps, tokens.length),
      permissions: permissions.sort(),
      sessions: tokens.map((token) => ({
        id: Number(token.id),
        name: token.name,
        last_used_at: toIso(token.last_used_at),
        created_at: toIso(token.created_at),
      })),
    },
  });
}

async function store(req, res) {
  const auth = userOf(req);

  const data = await validate(req.body, {
    organization_id: ['nullable', 'integer'],
    branch_id: ['nullable', 'integer', 'exists:branches,id'],
    name: ['required', 'string', 'max:120'],
    email: ['required', 'email', 'max:120', 'unique:users,email'],
    phone: ['nullable', 'string', 'max:40'],
    password: ['required', 'string', 'min:8'],
    role: ['required', `in:${RolePermissions.ROLES.join(',')}`],
    is_active: ['boolean'],
  });

  assertMayGrantRole(auth, data.role);

  let organizationId = null;
  let branchId = null;

  if (data.role !== 'owner') {
    if (!isOwner(req) && !auth.organization_id) throw new HttpError(403, 'Forbidden');

    organizationId = isOwner(req)
      ? (data.organization_id ? Number(data.organization_id) : null)
      : Number(auth.organization_id);

    if (!organizationId) throw new HttpError(422, 'organization_id is required.');

    const organization = await db('organizations').where('id', organizationId).first();
    if (!organization) throw new HttpError(404, 'Not Found');

    PlanLimits.assertPlanActive(organization);

    if (data.role === 'superadmin') branchId = null;
    else if (auth.role === 'admin' && auth.branch_id) branchId = Number(auth.branch_id);
    else branchId = await validatedBranchId(data.branch_id, organizationId);
  }

  const now = new Date();
  const [id] = await db('users').insert({
    organization_id: organizationId,
    branch_id: branchId,
    name: String(data.name).trim(),
    email: String(data.email).trim().toLowerCase(),
    phone: data.phone ?? null,
    password: bcrypt.hashSync(data.password, config.bcryptRounds),
    role: data.role,
    is_active: data.is_active === undefined ? 1 : data.is_active ? 1 : 0,
    created_at: now,
    updated_at: now,
  });

  const user = await db('users').where('id', id).first();

  return res.status(201).json({ data: await presentOne(user) });
}

async function update(req, res) {
  const auth = userOf(req);
  const user = await db('users').where('id', req.params.user).first();
  if (!user) throw new HttpError(404, 'Not Found');

  await authorizeTarget(auth, user);

  const data = await validate(req.body, {
    name: ['sometimes', 'string', 'max:120'],
    email: ['sometimes', 'email', 'max:120', `unique:users,email,${user.id}`],
    phone: ['nullable', 'string', 'max:40'],
    branch_id: ['nullable', 'integer', 'exists:branches,id'],
    role: ['sometimes', `in:${RolePermissions.ROLES.join(',')}`],
    is_active: ['sometimes', 'boolean'],
  });

  const role = Object.prototype.hasOwnProperty.call(data, 'role') ? data.role : null;
  delete data.role;

  if (role !== null && role !== user.role) {
    if (Number(auth.id) === Number(user.id)) throw new HttpError(422, 'You cannot change your own role.');
    if (user.role === 'owner') throw new HttpError(422, 'The owner cannot be changed to another role here.');
    assertMayGrantRole(auth, role);
  }

  if (Object.prototype.hasOwnProperty.call(data, 'is_active') && !data.is_active) {
    if (Number(auth.id) === Number(user.id)) throw new HttpError(422, 'You cannot deactivate your own account.');
    await assertNotLastOwner(user);
  }

  if (data.email !== undefined) data.email = String(data.email).trim().toLowerCase();

  if (role === 'owner') {
    data.organization_id = null;
    data.branch_id = null;
  } else if (role === 'superadmin') {
    data.branch_id = null;
  } else if (Object.prototype.hasOwnProperty.call(data, 'branch_id')) {
    if (auth.role === 'admin' && auth.branch_id) {
      delete data.branch_id;
    } else if (user.role === 'owner' || user.role === 'superadmin' || user.organization_id === null) {
      delete data.branch_id;
    } else {
      data.branch_id = await validatedBranchId(data.branch_id, Number(user.organization_id));
    }
  }

  const patch = { ...data, updated_at: new Date() };
  if (Object.prototype.hasOwnProperty.call(patch, 'is_active')) patch.is_active = patch.is_active ? 1 : 0;
  if (role !== null && role !== user.role) patch.role = role;

  await db('users').where('id', user.id).update(patch);

  if (Object.prototype.hasOwnProperty.call(data, 'is_active') && !data.is_active) {
    await db('api_tokens').where('user_id', user.id).delete();
  }

  const fresh = await db('users').where('id', user.id).first();

  return res.json({ data: await presentOne(fresh) });
}

async function resetPassword(req, res) {
  const auth = userOf(req);
  const user = await db('users').where('id', req.params.user).first();
  if (!user) throw new HttpError(404, 'Not Found');

  await authorizeTarget(auth, user);
  if (Number(auth.id) === Number(user.id)) throw new HttpError(422, 'Use Change password to change your own password.');

  const data = await validate(req.body, { password: ['required', 'string', 'min:8'] });

  await db('users').where('id', user.id).update({
    password: bcrypt.hashSync(data.password, config.bcryptRounds),
    updated_at: new Date(),
  });
  await db('api_tokens').where('user_id', user.id).delete();

  return res.json({ message: 'Password reset. The member has been signed out everywhere.' });
}

async function revokeSessions(req, res) {
  const auth = userOf(req);
  const user = await db('users').where('id', req.params.user).first();
  if (!user) throw new HttpError(404, 'Not Found');

  await authorizeTarget(auth, user);
  await db('api_tokens').where('user_id', user.id).delete();

  return res.json({ message: 'Signed out everywhere.' });
}

async function destroy(req, res) {
  const auth = userOf(req);

  if (!['owner', 'superadmin'].includes(auth.role)) throw new HttpError(403, 'Forbidden');

  const user = await db('users').where('id', req.params.user).first();
  if (!user) throw new HttpError(404, 'Not Found');

  await authorizeTarget(auth, user);
  if (Number(auth.id) === Number(user.id)) throw new HttpError(422, 'You cannot delete yourself.');
  if (auth.role === 'superadmin' && user.role === 'superadmin') {
    throw new HttpError(403, 'Only the owner can delete a superadmin.');
  }

  await assertNotLastOwner(user);

  await db('api_tokens').where('user_id', user.id).delete();
  await db('users').where('id', user.id).delete();

  return res.json({ message: 'User deleted' });
}

module.exports = { index, show, store, update, resetPassword, revokeSessions, destroy };
