const crypto = require('crypto');
const db = require('../db/knex');
const RolePermissions = require('../support/rolePermissions');
const { HttpError } = require('./errors');
const { toIso } = require('../support/dates');

const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex');

async function permissionsForRole(role) {
  if (!role) return [];

  const rows = await db('permissions as p')
    .join('role_has_permissions as rp', 'rp.permission_id', 'p.id')
    .join('roles as r', 'r.id', 'rp.role_id')
    .where('r.name', role)
    .pluck('p.name');

  return rows.length > 0 ? rows : RolePermissions.defaults(role);
}

async function createToken(userId) {
  const plain = crypto.randomBytes(32).toString('base64url');
  const now = new Date();

  await db('api_tokens').insert({
    user_id: userId,
    name: 'admin',
    token_hash: hashToken(plain),
    created_at: now,
    updated_at: now,
  });

  return plain;
}

/** Load a user with their organization, branch and permissions for the auth payload. */
async function loadAuthUser(userId) {
  const user = await db('users').where('id', userId).first();
  if (!user) return null;

  const [organization, branch, permissions] = await Promise.all([
    user.organization_id ? db('organizations').where('id', user.organization_id).first() : Promise.resolve(null),
    user.branch_id ? db('branches').where('id', user.branch_id).first() : Promise.resolve(null),
    permissionsForRole(user.role),
  ]);

  const { password, ...safe } = user;
  return { ...safe, organization, branch, permissions };
}

function activeFlag(value) {
  return value === true || value === 1 || value === '1';
}

async function authenticate(req, res, next) {
  try {
    const header = String(req.headers.authorization || '').trim();
    const match = /^Bearer\s+(.+)$/i.exec(header);
    if (!match) throw new HttpError(401, 'Unauthenticated.');

    const token = match[1].trim();
    const row = await db('api_tokens as t')
      .join('users as u', 'u.id', 't.user_id')
      .where('t.token_hash', hashToken(token))
      .select('t.id as token_id', 't.expires_at as token_expires_at', 't.last_used_at as token_last_used_at', 'u.*')
      .first();

    if (!row) throw new HttpError(401, 'Unauthenticated.');

    if (row.token_expires_at && new Date(`${String(row.token_expires_at).replace(' ', 'T')}Z`).getTime() < Date.now()) {
      await db('api_tokens').where('id', row.token_id).delete();
      throw new HttpError(401, 'Unauthenticated.');
    }

    if (!activeFlag(row.is_active)) {
      await db('api_tokens').where('id', row.token_id).delete();
      throw new HttpError(403, 'Your account is inactive. Please contact an administrator.');
    }

    const lastUsed = row.token_last_used_at
      ? new Date(`${String(row.token_last_used_at).replace(' ', 'T')}Z`).getTime()
      : 0;
    if (Date.now() - lastUsed > 60000) {
      await db('api_tokens').where('id', row.token_id).update({
        last_used_at: new Date(),
        updated_at: new Date(),
      });
    }

    const [organization, branch, permissions] = await Promise.all([
      row.organization_id ? db('organizations').where('id', row.organization_id).first() : Promise.resolve(null),
      row.branch_id ? db('branches').where('id', row.branch_id).first() : Promise.resolve(null),
      permissionsForRole(row.role),
    ]);

    const { password, token_id, token_expires_at, token_last_used_at, ...user } = row;
    user.is_active = activeFlag(user.is_active);

    req.auth = {
      tokenId: token_id,
      token,
      user: { ...user, organization, branch, permissions },
    };

    return next();
  } catch (error) {
    return next(error);
  }
}

module.exports = { authenticate, createToken, loadAuthUser, permissionsForRole, hashToken, toIso };
