/**
 * Base data: permissions, the four roles, subscription plans, and the Owner account.
 * Safe to re-run: it never resets an existing Owner.
 * Demo data (owner@fms.test etc.) is created only outside production.
 */
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const RolePermissions = require('../src/support/rolePermissions');

const PLANS = [
  { slug: 'starter', name: 'Starter', description: 'Small businesses getting started with feedback', price_monthly: 29, branch_limit: 3, location_limit: 50, features: ['forms', 'cases', 'qr', 'basic_reports'], sort_order: 1 },
  { slug: 'growth', name: 'Growth', description: 'Multi-branch organizations', price_monthly: 79, branch_limit: 10, location_limit: 300, features: ['forms', 'cases', 'qr', 'reports', 'custom_domain'], sort_order: 2 },
  { slug: 'enterprise', name: 'Enterprise', description: 'Large chains with advanced limits', price_monthly: 199, branch_limit: 100, location_limit: null, features: ['forms', 'cases', 'qr', 'reports', 'custom_domain', 'priority_support'], sort_order: 3 },
];

async function upsert(knex, table, where, values) {
  const row = await knex(table).where(where).first();
  const now = knex.fn.now();
  if (row) {
    await knex(table).where({ id: row.id }).update({ ...values, updated_at: now });
    return row.id;
  }
  const [id] = await knex(table).insert({ ...where, ...values, created_at: now, updated_at: now });
  return id;
}

exports.seed = async (knex) => {
  // Permissions
  const permissionIds = {};
  for (const name of Object.keys(RolePermissions.catalog)) {
    permissionIds[name] = await upsert(knex, 'permissions', { name }, {});
  }

  // Roles + their default permissions
  for (const role of RolePermissions.ROLES) {
    const roleId = await upsert(knex, 'roles', { name: role }, {});
    const existing = await knex('role_has_permissions').where({ role_id: roleId }).count({ c: '*' }).first();
    if (Number(existing.c) === 0) {
      const rows = RolePermissions.defaults(role).map((p) => ({ role_id: roleId, permission_id: permissionIds[p] }));
      if (rows.length) await knex('role_has_permissions').insert(rows);
    }
  }

  // Plans
  for (const { slug, features, ...rest } of PLANS) {
    await upsert(knex, 'plans', { slug }, { ...rest, features: JSON.stringify(features), is_active: true });
  }

  // Owner account
  const isProduction = process.env.NODE_ENV === 'production';
  const email = isProduction ? process.env.FMS_OWNER_EMAIL : 'owner@fms.test';
  if (!email) {
    if (isProduction) console.log('FMS_OWNER_EMAIL is not set: no Owner account was created.');
    return;
  }

  const existingOwner = await knex('users').where({ role: 'owner' }).first();
  if (existingOwner) return; // never reset an existing Owner

  let password = isProduction ? process.env.FMS_OWNER_PASSWORD : 'password';
  let generated = false;
  if (!password) { password = crypto.randomBytes(12).toString('base64url'); generated = true; }

  const now = knex.fn.now();
  await knex('users').insert({
    name: 'Platform Owner',
    email,
    password: bcrypt.hashSync(password, 12),
    role: 'owner',
    is_active: true,
    created_at: now,
    updated_at: now,
  });

  console.log(`Owner account created: ${email}`);
  if (generated) console.log(`Generated password (shown once): ${password}`);
};
