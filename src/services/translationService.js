const db = require('../db/knex');

const RTL_LOCALES = ['ar', 'ur', 'he', 'fa', 'ps'];

function isRtl(locale, organization) {
  if (organization && Boolean(organization.rtl_enabled)) return true;
  return RTL_LOCALES.includes(String(locale || '').toLowerCase());
}

async function upsert(organizationId, type, id, locale, field, value) {
  const key = {
    organization_id: organizationId,
    translatable_type: type,
    translatable_id: id,
    locale: String(locale).toLowerCase(),
    field,
  };

  const existing = await db('translations').where(key).first();
  if (existing) {
    await db('translations').where('id', existing.id).update({ value, updated_at: new Date() });
    return db('translations').where('id', existing.id).first();
  }

  const now = new Date();
  const [id_created] = await db('translations').insert({ ...key, value, created_at: now, updated_at: now });
  return db('translations').where('id', id_created).first();
}

async function mapForOrganization(organizationId, locale) {
  const rows = await db('translations')
    .where('organization_id', organizationId)
    .where('locale', String(locale).toLowerCase());

  const map = new Map();
  for (const row of rows) {
    const key = `${row.translatable_type}:${row.translatable_id}`;
    map.set(key, [...(map.get(key) || []), row]);
  }
  return map;
}

const translationFor = (map, key, field) => {
  const rows = map.get(key) || [];
  return rows.find((row) => row.field === field) || null;
};

async function applyToFormPayload(organization, payload, locale) {
  const resolved = String(locale || organization.default_locale || organization.language || 'en').toLowerCase();
  payload.locale = resolved;
  payload.rtl = isRtl(resolved, organization);

  const defaultLocale = String(organization.default_locale || 'en').toLowerCase();
  if (resolved === defaultLocale) return payload;

  const map = await mapForOrganization(organization.id, resolved);

  for (const field of ['welcome_text', 'thank_you_text', 'privacy_note']) {
    const translation = translationFor(map, `organization:${organization.id}`, field);
    if (translation && payload.organization) payload.organization[field] = translation.value;
  }

  if (payload.form && Array.isArray(payload.form.categories)) {
    payload.form.categories = payload.form.categories.map((category) => {
      const translation = translationFor(map, `form_category:${category.id}`, 'name');
      return translation ? { ...category, name: translation.value } : category;
    });
  }

  if (payload.form && Array.isArray(payload.form.questions)) {
    payload.form.questions = payload.form.questions.map((question) => {
      const text = translationFor(map, `question:${question.id}`, 'text');
      const options = (question.options || []).map((option) => {
        const label = translationFor(map, `question_option:${option.id}`, 'label');
        return label ? { ...option, label: label.value } : option;
      });

      return { ...question, text: text ? text.value : question.text, options };
    });
  }

  return payload;
}

function typeFromModel(model) {
  const types = {
    question: 'question',
    question_option: 'question_option',
    form_category: 'form_category',
    organization: 'organization',
  };

  return types[model] || model;
}

module.exports = { RTL_LOCALES, isRtl, upsert, mapForOrganization, applyToFormPayload, typeFromModel };
