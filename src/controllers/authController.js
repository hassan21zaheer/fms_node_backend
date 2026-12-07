const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const db = require('../db/knex');
const config = require('../config');
const { validate } = require('../support/validators');
const { slugify, randomSuffix } = require('../support/slug');
const { addMonths, parse } = require('../support/dates');
const { serializeRow } = require('../serializers/entity');
const { userPayload } = require('../serializers/user');
const { createToken, hashToken, loadAuthUser } = require('../middleware/authenticate');
const { ValidationError, HttpError } = require('../middleware/errors');
const mailer = require('../services/mailer');

const PASSWORD_RULES = ['required', 'string', 'min:8', 'confirmed'];
const RESET_TTL_MS = 60 * 60 * 1000;
const RESET_THROTTLE_MS = 60 * 1000;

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

const payloadOf = async (userId) => userPayload(await loadAuthUser(userId));

async function register(req, res) {
  const data = await validate(req.body, {
    organization_name: ['required', 'string', 'max:120'],
    name: ['required', 'string', 'max:120'],
    email: ['required', 'email', 'unique:users,email'],
    password: PASSWORD_RULES,
  });

  const result = await db.transaction(async (trx) => {
    const plan = await trx('plans').where('slug', 'starter').first();
    const now = new Date();

    const [orgId] = await trx('organizations').insert({
      plan_id: plan ? plan.id : null,
      name: data.organization_name,
      slug: `${slugify(data.organization_name)}-${randomSuffix(4)}`,
      branch_limit: plan ? plan.branch_limit : 3,
      plan_expires_at: addMonths(now, 1),
      welcome_text: 'We value your feedback',
      thank_you_text: 'Thank you for your feedback!',
      privacy_note: 'Your feedback helps us improve. We protect your personal data.',
      status: 'active',
      created_at: now,
      updated_at: now,
    });

    await trx('scoring_settings').insert({
      organization_id: orgId,
      ...scoringDefaults(),
      created_at: now,
      updated_at: now,
    });

    await trx('notification_settings').insert({
      organization_id: orgId,
      email_on_flagged: true,
      notify_emails: JSON.stringify([data.email]),
      whatsapp_enabled: false,
      weekly_summary_enabled: false,
      weekly_summary_day: 'monday',
      created_at: now,
      updated_at: now,
    });

    const [userId] = await trx('users').insert({
      organization_id: orgId,
      name: data.name,
      email: data.email,
      password: bcrypt.hashSync(data.password, config.bcryptRounds),
      role: 'superadmin',
      is_active: true,
      last_login_at: now,
      created_at: now,
      updated_at: now,
    });

    return { orgId, userId };
  });

  const organization = await db('organizations').where('id', result.orgId).first();
  const token = await createToken(result.userId);

  return res.status(201).json({
    token,
    user: await payloadOf(result.userId),
    organization: serializeRow(organization),
  });
}

async function login(req, res) {
  const credentials = await validate(req.body, {
    email: ['required', 'email'],
    password: ['required', 'string'],
  });

  const user = await db('users').where('email', credentials.email).first();

  if (!user || !bcrypt.compareSync(credentials.password, user.password)) {
    throw new ValidationError({ email: ['The provided credentials are incorrect.'] });
  }

  const active = user.is_active === true || user.is_active === 1 || user.is_active === '1';
  if (!active) {
    throw new ValidationError({ email: ['Your account is inactive. Please contact an administrator.'] });
  }

  await db('users').where('id', user.id).update({ last_login_at: new Date() });

  const token = await createToken(user.id);

  return res.json({
    token,
    user: await payloadOf(user.id),
  });
}

async function me(req, res) {
  const user = await loadAuthUser(req.auth.user.id);
  return res.json({ user: userPayload(user) });
}

async function logout(req, res) {
  await db('api_tokens').where('id', req.auth.tokenId).delete();
  return res.json({ message: 'Logged out' });
}

async function logoutAll(req, res) {
  await db('api_tokens').where('user_id', req.auth.user.id).delete();
  return res.json({ message: 'Logged out from all devices' });
}

async function changePassword(req, res) {
  const data = await validate(req.body, {
    current_password: ['required', 'string'],
    password: PASSWORD_RULES,
  });

  const user = await db('users').where('id', req.auth.user.id).first();

  if (!bcrypt.compareSync(data.current_password, user.password)) {
    throw new ValidationError({ current_password: ['Current password is incorrect.'] });
  }

  await db('users').where('id', user.id).update({
    password: bcrypt.hashSync(data.password, config.bcryptRounds),
    updated_at: new Date(),
  });

  await db('api_tokens').where('user_id', user.id).whereNot('id', req.auth.tokenId).delete();

  return res.json({ message: 'Password changed successfully.' });
}

async function forgotPassword(req, res) {
  const data = await validate(req.body, { email: ['required', 'email'] });

  const user = await db('users').where('email', data.email).first();
  if (!user) {
    throw new ValidationError({ email: ["We can't find a user with that email address."] });
  }

  const existing = await db('password_reset_tokens').where('email', data.email).first();
  if (existing && existing.created_at && Date.now() - parse(existing.created_at).getTime() < RESET_THROTTLE_MS) {
    throw new ValidationError({ email: ['Please wait before retrying.'] });
  }

  const token = crypto.randomBytes(32).toString('hex');
  const now = new Date();

  await db('password_reset_tokens').where('email', data.email).delete();
  await db('password_reset_tokens').insert({ email: data.email, token: hashToken(token), created_at: now });

  const url = `${config.frontendUrl}/reset-password?token=${token}&email=${encodeURIComponent(user.email)}`;

  await mailer.send({
    to: user.email,
    subject: 'Reset your FMS password',
    text: [
      'You requested a password reset for your FMS account.',
      'Use this token with POST /api/v1/auth/reset-password:',
      `Token: ${token}`,
      `Reset link: ${url}`,
      'If you did not request this, ignore this email.',
    ].join('\n'),
  });

  return res.json({
    message: 'Password reset link sent. Check your email (or mail log in local).',
    status: 'passwords.sent',
  });
}

async function resetPassword(req, res) {
  const data = await validate(req.body, {
    token: ['required', 'string'],
    email: ['required', 'email'],
    password: PASSWORD_RULES,
  });

  const record = await db('password_reset_tokens').where('email', data.email).first();
  const valid =
    record &&
    record.token === hashToken(data.token) &&
    record.created_at &&
    Date.now() - parse(record.created_at).getTime() <= RESET_TTL_MS;

  if (!valid) {
    throw new ValidationError({ email: ['This password reset token is invalid.'] });
  }

  const user = await db('users').where('email', data.email).first();
  if (!user) throw new ValidationError({ email: ['This password reset token is invalid.'] });

  await db('users').where('id', user.id).update({
    password: bcrypt.hashSync(data.password, config.bcryptRounds),
    updated_at: new Date(),
  });

  await db('password_reset_tokens').where('email', data.email).delete();
  await db('api_tokens').where('user_id', user.id).delete();

  return res.json({
    message: 'Password has been reset. Please login again.',
    status: 'passwords.reset',
  });
}

module.exports = {
  register,
  login,
  me,
  logout,
  logoutAll,
  changePassword,
  forgotPassword,
  resetPassword,
};
