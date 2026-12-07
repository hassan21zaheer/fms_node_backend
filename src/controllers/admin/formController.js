const db = require('../../db/knex');
const { validate } = require('../../support/validators');
const { HttpError } = require('../../middleware/errors');
const { isOwner, userOf } = require('../../support/orgScope');
const { serializeRow } = require('../../serializers/entity');
const { formPayload } = require('../../serializers/form');
const { slugify } = require('../../support/slug');
const json = require('../../support/json');
const PlanLimits = require('../../services/planLimits');
const qrCodes = require('../../services/qrCodeService');
const { settingsFor } = require('./settingsController');

const QUESTION_TYPES = 'star,emoji,single_choice,multi_choice,yes_no,nps,text';

function authorizeForm(req, form) {
  const user = userOf(req);
  if (user.role === 'owner' || Number(user.organization_id) === Number(form.organization_id)) return;
  throw new HttpError(403, 'Forbidden');
}

async function loadForm(id) {
  const form = await db('forms').where('id', id).first();
  if (!form) throw new HttpError(404, 'Not Found');
  return form;
}

function groupBy(rows, key) {
  const map = new Map();
  for (const row of rows) {
    const value = Number(row[key]);
    map.set(value, [...(map.get(value) || []), row]);
  }
  return map;
}

async function formRelations(form, { includeOrganization = false } = {}) {
  const [categories, questions, locations] = await Promise.all([
    db('form_categories').where('form_id', form.id).orderBy('sort_order'),
    db('questions').where('form_id', form.id).orderBy('sort_order'),
    db('locations')
      .where('form_id', form.id)
      .select('id', 'organization_id', 'form_id', 'branch_id', 'name', 'slug', 'type', 'qr_code_path', 'is_active'),
  ]);

  const questionIds = questions.map((question) => question.id);
  const options = questionIds.length
    ? await db('question_options').whereIn('question_id', questionIds).orderBy('sort_order')
    : [];
  const optionsByQuestion = groupBy(options, 'question_id');

  const branchIds = [...new Set(locations.map((location) => location.branch_id).filter(Boolean))];
  const organizationIds = [...new Set(locations.map((location) => location.organization_id).filter(Boolean))];

  const [branches, organizations] = await Promise.all([
    branchIds.length ? db('branches').whereIn('id', branchIds).select('id', 'name', 'slug') : [],
    includeOrganization && organizationIds.length
      ? db('organizations').whereIn('id', organizationIds).select('id', 'slug', 'public_base_url', 'domain')
      : [],
  ]);
  const branchMap = new Map(branches.map((branch) => [Number(branch.id), branch]));
  const organizationMap = new Map(organizations.map((organization) => [Number(organization.id), organization]));

  return {
    categories,
    questions: questions.map((question) => ({
      ...question,
      options: optionsByQuestion.get(Number(question.id)) || [],
    })),
    locations: locations.map((location) => ({
      ...location,
      branch: branchMap.get(Number(location.branch_id)) || null,
      ...(includeOrganization ? { organization: organizationMap.get(Number(location.organization_id)) || null } : {}),
    })),
  };
}

async function organizationDefaults(form) {
  const organization = await db('organizations').where('id', form.organization_id).first();
  const settings = await settingsFor(form.organization_id);

  return {
    customer_fields: {
      ...ScoringCustomerDefaults(),
      ...(json.decode(settings.customer_fields, {}) || {}),
    },
    welcome_text: organization ? organization.welcome_text : null,
    thank_you_text: organization ? organization.thank_you_text : null,
  };
}

function ScoringCustomerDefaults() {
  return { name: 'optional', phone: 'optional', email: 'optional' };
}

async function guestLinks(locations) {
  const links = [];
  for (const location of locations) {
    links.push({
      location_id: location.id,
      label: `${location.branch ? location.branch.name : 'Branch'} · ${location.name}`,
      public_url: await qrCodes.publicUrl(location),
    });
  }
  return links;
}

async function index(req, res) {
  const user = userOf(req);

  const query = db('forms')
    .select('forms.*')
    .select(db.raw('(select count(*) from questions where questions.form_id = forms.id) as questions_count'))
    .select(db.raw('(select count(*) from locations where locations.form_id = forms.id) as locations_count'))
    .orderBy('id', 'desc');

  if (!isOwner(req)) query.where('organization_id', user.organization_id);

  const forms = await query;

  return res.json({ data: forms.map((form) => formPayload(form)) });
}

async function show(req, res) {
  const form = await loadForm(req.params.form);
  authorizeForm(req, form);

  const relations = await formRelations(form, { includeOrganization: true });
  const ready = Boolean(form.is_active) && relations.questions.some((question) => Boolean(question.is_active));

  return res.json({
    data: formPayload(form, relations),
    guest_links: await guestLinks(relations.locations),
    defaults: await organizationDefaults(form),
    ready,
  });
}

async function store(req, res) {
  const user = userOf(req);
  let organizationId = user.organization_id;

  if (!organizationId && !isOwner(req)) throw new HttpError(403, 'Forbidden');
  if (isOwner(req)) organizationId = req.body.organization_id;

  if (organizationId) {
    const organization = await db('organizations').where('id', Number(organizationId)).first();
    if (!organization) throw new HttpError(404, 'Not Found');
    await PlanLimits.assertPlanActive(organization);
  }

  const data = await validate(req.body, {
    organization_id: [isOwner(req) ? 'required' : 'nullable', 'integer'],
    branch_id: ['nullable', 'integer', 'exists:branches,id'],
    name: ['required', 'string', 'max:120'],
    is_active: ['boolean'],
    with_starter: ['boolean'],
    connect_all_locations: ['boolean'],
    categories: ['array'],
    'categories.*.name': ['required_with:categories', 'string', 'max:120'],
    'categories.*.sort_order': ['integer'],
    'categories.*.icon': ['nullable', 'string', 'max:40'],
    'categories.*.color': ['nullable', 'string', 'max:20'],
    questions: ['array'],
    'questions.*.text': ['required_with:questions', 'string'],
    'questions.*.type': ['required_with:questions', `in:${QUESTION_TYPES}`],
    'questions.*.is_required': ['boolean'],
    'questions.*.sort_order': ['integer'],
    'questions.*.weight': ['numeric', 'min:0', 'max:5'],
    'questions.*.is_critical': ['boolean'],
    'questions.*.follow_up_on_low': ['boolean'],
    'questions.*.low_score_threshold': ['integer'],
    'questions.*.category_name': ['nullable', 'string'],
    'questions.*.options': ['array'],
    'questions.*.options.*.label': ['required_with:questions.*.options', 'string'],
    'questions.*.options.*.score_value': ['numeric'],
    'questions.*.options.*.sort_order': ['integer'],
  }, { 'questions.*.type.in': 'The selected question type is invalid.' });

  const hasQuestions = Array.isArray(data.questions) && data.questions.length > 0;
  const withStarter = data.with_starter === undefined ? true : Boolean(data.with_starter);
  const payload = !hasQuestions && withStarter ? { ...data, ...starterPayload() } : data;

  const form = await db.transaction(async (trx) => {
    const now = new Date();
    const [formId] = await trx('forms').insert({
      organization_id: organizationId,
      branch_id: payload.branch_id ?? null,
      name: payload.name,
      is_active: payload.is_active === undefined ? 1 : payload.is_active ? 1 : 0,
      created_at: now,
      updated_at: now,
    });

    await syncNested(trx, formId, organizationId, payload);

    if (payload.connect_all_locations) {
      await connectLocations({ ...payload, id: formId, organization_id: organizationId }, null, trx);
    }

    return trx('forms').where('id', formId).first();
  });

  const relations = await formRelations(form);
  return res.status(201).json({
    data: formPayload(form, relations),
    ready: Boolean(form.is_active) && relations.questions.length > 0,
  });
}

async function update(req, res) {
  const form = await loadForm(req.params.form);
  authorizeForm(req, form);

  const data = await validate(req.body, {
    name: ['sometimes', 'string', 'max:120'],
    branch_id: ['nullable', 'integer', 'exists:branches,id'],
    is_active: ['boolean'],
    customer_fields: ['nullable', 'array'],
    'customer_fields.name': ['sometimes', 'in:required,optional,hidden'],
    'customer_fields.phone': ['sometimes', 'in:required,optional,hidden'],
    'customer_fields.email': ['sometimes', 'in:required,optional,hidden'],
    extra_fields: ['nullable', 'array', 'max:10'],
    'extra_fields.*.label': ['required', 'string', 'max:60'],
    'extra_fields.*.type': ['required', 'in:text,number,dropdown'],
    'extra_fields.*.mode': ['required', 'in:required,optional'],
    'extra_fields.*.options': ['nullable', 'array', 'max:20'],
    'extra_fields.*.options.*': ['string', 'max:80'],
    welcome_title: ['nullable', 'string', 'max:120'],
    welcome_text: ['nullable', 'string', 'max:500'],
    thank_you_title: ['nullable', 'string', 'max:120'],
    thank_you_text: ['nullable', 'string', 'max:500'],
  });

  if (Object.prototype.hasOwnProperty.call(data, 'extra_fields')) {
    data.extra_fields = normalizeExtraFields(data.extra_fields || []);
  }

  const patch = { ...data, updated_at: new Date() };
  for (const key of ['is_active']) {
    if (Object.prototype.hasOwnProperty.call(patch, key)) patch[key] = patch[key] ? 1 : 0;
  }
  for (const key of ['customer_fields', 'extra_fields']) {
    if (Object.prototype.hasOwnProperty.call(patch, key) && patch[key] !== null && typeof patch[key] !== 'string') {
      patch[key] = JSON.stringify(patch[key]);
    }
  }

  await db('forms').where('id', form.id).update(patch);

  return res.json({ data: serializeRow(await db('forms').where('id', form.id).first()) });
}

async function goLive(req, res) {
  const form = await loadForm(req.params.form);
  authorizeForm(req, form);

  const data = await validate(req.body, {
    location_ids: ['nullable', 'array'],
    'location_ids.*': ['integer', 'exists:locations,id'],
    generate_qr: ['boolean'],
  });

  const hasActiveQuestion = await db('questions').where('form_id', form.id).where('is_active', true).first();
  if (!hasActiveQuestion) throw new HttpError(422, 'Add at least one question before going live.');

  await db('forms').where('id', form.id).update({ is_active: 1, updated_at: new Date() });

  const locations = await connectLocations(form, data.location_ids ?? null);

  if (data.generate_qr === undefined || data.generate_qr) {
    for (const location of locations) {
      await qrCodes.generateAndStore(location);
    }
  }

  const fresh = await loadForm(form.id);
  const relations = await formRelations(fresh, { includeOrganization: true });

  const links = [];
  for (const location of relations.locations) {
    links.push({
      location_id: location.id,
      label: `${location.branch ? location.branch.name : 'Branch'} · ${location.name}`,
      public_url: await qrCodes.publicUrl(location),
      qr_ready: Boolean(location.qr_code_path),
    });
  }

  return res.json({
    data: formPayload(fresh, relations),
    guest_links: links,
    message: 'Form is live and connected to QR locations.',
    ready: true,
  });
}

function normalizeExtraFields(fields) {
  const used = [];
  const normalized = [];

  for (const field of fields) {
    const base = slugify(String(field.label), 'field').replace(/-/g, '_') || 'field';
    let key = base;
    for (let i = 2; used.includes(key); i++) key = `${base}_${i}`;
    used.push(key);

    const options = (Array.isArray(field.options) ? field.options : [])
      .map((option) => String(option).trim())
      .filter(Boolean);

    if (field.type === 'dropdown' && options.length < 2) {
      throw new HttpError(422, `Dropdown "${field.label}" needs at least two choices.`);
    }

    normalized.push({
      key,
      label: String(field.label).trim(),
      type: field.type,
      mode: field.mode,
      options: field.type === 'dropdown' ? options : [],
    });
  }

  return normalized;
}

function starterPayload() {
  const choice = [
    { label: 'Excellent', score_value: 100 },
    { label: 'Good', score_value: 75 },
    { label: 'Average', score_value: 50 },
    { label: 'Poor', score_value: 25 },
    { label: 'Bad', score_value: 0 },
  ];

  return {
    categories: [
      { name: 'Experience', sort_order: 1 },
      { name: 'Service', sort_order: 2 },
    ],
    questions: [
      {
        text: 'How was your overall experience?',
        type: 'single_choice',
        category_name: 'Experience',
        is_required: true,
        weight: 1.5,
        is_critical: true,
        follow_up_on_low: true,
        low_score_threshold: 40,
        options: choice,
      },
      {
        text: 'How would you rate our staff?',
        type: 'star',
        category_name: 'Service',
        is_required: true,
        weight: 1,
        is_critical: false,
        follow_up_on_low: false,
      },
      {
        text: 'Would you recommend us?',
        type: 'yes_no',
        category_name: 'Experience',
        is_required: true,
        weight: 1,
        is_critical: false,
        follow_up_on_low: false,
      },
      {
        text: 'Anything else we should know?',
        type: 'text',
        category_name: 'Service',
        is_required: false,
        weight: 0,
        is_critical: false,
        follow_up_on_low: false,
      },
    ],
  };
}

async function syncNested(trx, formId, organizationId, data) {
  const categoryMap = {};

  for (const [index, category] of (data.categories || []).entries()) {
    const now = new Date();
    const [categoryId] = await trx('form_categories').insert({
      organization_id: organizationId,
      form_id: formId,
      name: category.name,
      icon: category.icon ?? null,
      color: category.color ?? null,
      sort_order: category.sort_order ?? index,
      is_active: 1,
      created_at: now,
      updated_at: now,
    });
    categoryMap[category.name] = categoryId;
  }

  for (const [index, question] of (data.questions || []).entries()) {
    const now = new Date();
    const categoryId = question.category_name ? categoryMap[question.category_name] ?? null : null;

    const [questionId] = await trx('questions').insert({
      organization_id: organizationId,
      form_id: formId,
      form_category_id: categoryId,
      text: question.text,
      type: question.type,
      is_required: question.is_required === undefined ? 1 : question.is_required ? 1 : 0,
      sort_order: question.sort_order ?? index,
      weight: question.weight ?? 1,
      is_critical: question.is_critical ? 1 : 0,
      follow_up_on_low: question.follow_up_on_low ? 1 : 0,
      low_score_threshold: question.low_score_threshold ?? 40,
      is_active: 1,
      created_at: now,
      updated_at: now,
    });

    for (const [optIndex, option] of (question.options || []).entries()) {
      await trx('question_options').insert({
        question_id: questionId,
        label: option.label,
        score_value: option.score_value ?? 0,
        sort_order: option.sort_order ?? optIndex,
        created_at: now,
        updated_at: now,
      });
    }
  }
}

async function connectLocations(form, locationIds, trx = db) {
  const query = trx('locations').where('organization_id', form.organization_id);
  if (form.branch_id) query.where('branch_id', Number(form.branch_id));
  if (locationIds !== null && locationIds !== undefined) query.whereIn('id', locationIds.map(Number));

  const locations = await query.select('*');
  if (locations.length === 0) return [];

  await trx('locations')
    .whereIn('id', locations.map((location) => location.id))
    .update({ form_id: form.id, updated_at: new Date() });

  return locations.map((location) => ({ ...location, form_id: form.id }));
}

module.exports = { index, show, store, update, goLive, authorizeForm, connectLocations };
