const db = require('../../db/knex');
const { validate } = require('../../support/validators');
const { HttpError } = require('../../middleware/errors');
const { isOwner, userOf } = require('../../support/orgScope');
const { serializeRow } = require('../../serializers/entity');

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

async function organizationFor(req) {
  const user = userOf(req);
  const requested = req.query.organization_id ?? req.body?.organization_id;

  if (isOwner(req) && requested) {
    const organization = await db('organizations').where('id', Number(requested)).whereNull('deleted_at').first();
    if (!organization) throw new HttpError(404, 'Not Found');
    return organization;
  }

  if (!user.organization_id) throw new HttpError(403, 'Forbidden');

  const organization = await db('organizations').where('id', user.organization_id).first();
  if (!organization) throw new HttpError(404, 'Not Found');
  return organization;
}

async function settingsFor(organizationId) {
  let settings = await db('scoring_settings').where('organization_id', organizationId).first();
  if (!settings) {
    const now = new Date();
    await db('scoring_settings').insert({ organization_id: organizationId, ...scoringDefaults(), created_at: now, updated_at: now });
    settings = await db('scoring_settings').where('organization_id', organizationId).first();
  }
  return settings;
}

async function show(req, res) {
  const organization = await organizationFor(req);

  const [scoring, notifications] = await Promise.all([
    db('scoring_settings').where('organization_id', organization.id).first(),
    db('notification_settings').where('organization_id', organization.id).first(),
  ]);

  return res.json({
    organization: serializeRow(organization),
    scoring: scoring ? serializeRow(scoring) : null,
    notifications: notifications ? serializeRow(notifications) : null,
  });
}

async function updateOrganization(req, res) {
  const organization = await organizationFor(req);

  const data = await validate(req.body, {
    name: ['sometimes', 'string', 'max:120'],
    tagline: ['nullable', 'string', 'max:160'],
    support_email: ['nullable', 'email', 'max:120'],
    support_phone: ['nullable', 'string', 'max:40'],
    default_country_code: ['nullable', 'string', 'regex:^\\+?\\d{1,4}$'],
    address: ['nullable', 'string', 'max:255'],
    logo_path: ['nullable', 'string', 'max:255'],
    primary_color: ['nullable', 'string', 'max:20'],
    secondary_color: ['nullable', 'string', 'max:20'],
    domain: ['nullable', 'string', 'max:120'],
    welcome_text: ['nullable', 'string', 'max:255'],
    thank_you_text: ['nullable', 'string', 'max:255'],
    language: ['nullable', 'string', 'max:10'],
    default_locale: ['nullable', 'string', 'max:10'],
    rtl_enabled: ['boolean'],
    privacy_note: ['nullable', 'string'],
    allow_anonymous: ['boolean'],
    duplicate_window_minutes: ['integer', 'min:0', 'max:10080'],
    public_base_url: ['nullable', 'url', 'max:255'],
  });

  if (Object.prototype.hasOwnProperty.call(data, 'default_country_code')) {
    const value = String(data.default_country_code ?? '').replace(/^\+/, '');
    data.default_country_code = value || '92';
  }

  const patch = { ...data, updated_at: new Date() };
  for (const key of ['rtl_enabled', 'allow_anonymous']) {
    if (Object.prototype.hasOwnProperty.call(patch, key)) patch[key] = patch[key] ? 1 : 0;
  }

  await db('organizations').where('id', organization.id).update(patch);

  const fresh = await db('organizations').where('id', organization.id).first();

  return res.json({ data: serializeRow(fresh) });
}

async function updateScoring(req, res) {
  const organization = await organizationFor(req);

  await validate(req.body, { customer_fields: ['required', 'array'] });

  const settings = await settingsFor(organization.id);

  await db('scoring_settings').where('id', settings.id).update({
    customer_fields: JSON.stringify(req.body.customer_fields),
    updated_at: new Date(),
  });

  const fresh = await db('scoring_settings').where('id', settings.id).first();

  return res.json({ data: serializeRow(fresh) });
}

async function updateNotifications(req, res) {
  const organization = await organizationFor(req);

  const data = await validate(req.body, {
    email_on_flagged: ['boolean'],
    notify_emails: ['array'],
    'notify_emails.*': ['email'],
    whatsapp_enabled: ['boolean'],
    weekly_summary_enabled: ['boolean'],
    weekly_summary_day: ['nullable', 'in:monday,tuesday,wednesday,thursday,friday,saturday,sunday'],
  });

  if (Array.isArray(data.notify_emails)) {
    data.notify_emails = JSON.stringify(data.notify_emails);
  }

  const patch = { ...data, updated_at: new Date() };
  for (const key of ['email_on_flagged', 'whatsapp_enabled', 'weekly_summary_enabled']) {
    if (Object.prototype.hasOwnProperty.call(patch, key)) patch[key] = patch[key] ? 1 : 0;
  }

  const existing = await db('notification_settings').where('organization_id', organization.id).first();
  let settings;

  if (existing) {
    await db('notification_settings').where('id', existing.id).update(patch);
    settings = await db('notification_settings').where('id', existing.id).first();
  } else {
    const now = new Date();
    const [id] = await db('notification_settings').insert({
      organization_id: organization.id,
      ...patch,
      created_at: now,
    });
    settings = await db('notification_settings').where('id', id).first();
  }

  return res.json({ data: serializeRow(settings) });
}

module.exports = {
  organizationFor,
  settingsFor,
  scoringDefaults,
  show,
  updateOrganization,
  updateScoring,
  updateNotifications,
};
