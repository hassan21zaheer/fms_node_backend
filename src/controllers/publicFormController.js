// Port of App\Http\Controllers\Api\PublicFormController.
const db = require('../db/knex');
const { validate } = require('../support/validators');
const json = require('../support/json');
const { serializeRow } = require('../serializers/entity');
const storageService = require('../services/storageService');
const captchaService = require('../services/captchaService');
const feedbackSubmissionService = require('../services/feedbackSubmissionService');
const translationService = require('../services/translationService');

const messagesFor = (form, organization) => ({
  welcome_title: form.welcome_title || form.name,
  welcome_text: form.welcome_text || organization.welcome_text || 'We value your feedback.',
  thank_you_title: form.thank_you_title || 'Thank you',
  thank_you_text: form.thank_you_text || organization.thank_you_text || 'Thank you for your feedback!',
});

function formPayload(form) {
  const categories = (form.categories || []).map((category) => serializeRow(category));
  const categoryMap = new Map(categories.map((category) => [Number(category.id), category]));

  return {
    id: form.id,
    name: form.name,
    categories,
    questions: (form.questions || []).map((question) => ({
      id: question.id,
      text: question.text,
      type: question.type,
      is_required: Boolean(question.is_required),
      sort_order: Number(question.sort_order),
      weight: question.weight,
      form_category_id: question.form_category_id,
      follow_up_on_low: Boolean(question.follow_up_on_low),
      low_score_threshold: Number(question.low_score_threshold),
      has_branch_override: Boolean(question.has_branch_override),
      options: (question.options || []).map((option) => ({
        id: option.id,
        label: option.label,
        score_value: option.score_value,
        sort_order: Number(option.sort_order),
      })),
    })),
  };
}

async function show(req, res) {
  const { org, branch: branchSlug, location: locationSlug } = req.params;
  const ctx = await feedbackSubmissionService.resolveContext(org, branchSlug, locationSlug);
  const { organization, branch, location, form } = ctx;

  const captcha = captchaService.enabled() ? captchaService.challenge() : null;

  // Count every open of the guest form as a scan of this location's QR code.
  const now = new Date();
  await db('locations')
    .where('id', location.id)
    .update({ scans_count: db.raw('scans_count + 1'), last_scan_at: now });

  await db('location_scans').insert({
    organization_id: location.organization_id,
    branch_id: location.branch_id,
    location_id: location.id,
    scanned_at: now,
  });

  let payload = {
    organization: {
      name: organization.name,
      slug: organization.slug,
      logo_path: organization.logo_path,
      logo_url: organization.logo_path ? storageService.url(organization.logo_path) : null,
      primary_color: organization.primary_color,
      secondary_color: organization.secondary_color,
      welcome_text: organization.welcome_text,
      thank_you_text: organization.thank_you_text,
      language: organization.language,
      default_locale: organization.default_locale,
      rtl_enabled: Boolean(organization.rtl_enabled),
      privacy_note: organization.privacy_note,
      allow_anonymous: Boolean(organization.allow_anonymous),
    },
    branch: {
      name: branch.name,
      slug: branch.slug,
    },
    location: {
      name: location.name,
      slug: location.slug,
      type: location.type,
    },
    customer_fields: feedbackSubmissionService.customerFieldsFor(form, ctx.settings),
    extra_fields: json.decode(form.extra_fields, []) || [],
    messages: messagesFor(form, organization),
    form_resolution: {
      mode: form.resolution_mode ?? null,
      applied_overrides_count: form.applied_overrides_count ?? 0,
    },
    captcha: captcha ? { enabled: true, ...captcha } : { enabled: false },
    form: formPayload(form),
  };

  const locale = req.query.locale || organization.default_locale || organization.language;
  payload = await translationService.applyToFormPayload(organization, payload, locale);

  // The wording guests see falls back to the organization's text, so carry its translation over.
  if (!form.welcome_text && payload.organization.welcome_text) {
    payload.messages.welcome_text = payload.organization.welcome_text;
  }
  if (!form.thank_you_text && payload.organization.thank_you_text) {
    payload.messages.thank_you_text = payload.organization.thank_you_text;
  }

  return res.json(payload);
}

async function submit(req, res) {
  const payload = await validate(req.body, {
    customer_name: ['nullable', 'string', 'max:120'],
    customer_phone: ['nullable', 'string', 'max:40'],
    customer_email: ['nullable', 'email', 'max:120'],
    customer_extra: ['nullable', 'array'],
    'customer_extra.*': ['nullable', 'string', 'max:255'],
    captcha_id: ['nullable', 'string'],
    captcha_answer: ['nullable', 'string'],
    answers: ['required', 'array', 'min:1'],
    'answers.*.question_id': ['required', 'integer'],
    'answers.*.option_id': ['nullable', 'integer'],
    'answers.*.value': ['nullable'],
    'answers.*.free_text': ['nullable', 'string'],
  });

  captchaService.assertValid(payload.captcha_id ?? null, payload.captcha_answer ?? null);

  const { org, branch: branchSlug, location: locationSlug } = req.params;
  const ctx = await feedbackSubmissionService.resolveContext(org, branchSlug, locationSlug);

  const submission = await feedbackSubmissionService.submit(
    ctx.organization,
    ctx.branch,
    ctx.location,
    ctx.form,
    ctx.settings,
    payload,
    req.ip,
    req.headers['user-agent'] || null
  );

  const messages = messagesFor(ctx.form, ctx.organization);

  return res.status(201).json({
    message: messages.thank_you_text,
    title: messages.thank_you_title,
    submission_id: submission.id,
    overall_score: submission.overall_score,
    rating_band: submission.rating_band,
    is_flagged: Boolean(submission.is_flagged),
  });
}

module.exports = { show, submit };
