// Port of App\Services\FeedbackSubmissionService.
const db = require('../db/knex');
const { HttpError } = require('../middleware/errors');
const json = require('../support/json');
const { forWhatsApp: whatsappNumber } = require('../support/phone');
const formResolutionService = require('./formResolutionService');
const scoringService = require('./scoringService');
const notificationsService = require('./notificationsService');
const mailer = require('./mailer');

const DEFAULT_CUSTOMER_FIELDS = { name: 'optional', phone: 'optional', email: 'optional' };

const normalizePhone = (phone) => {
  const clean = String(phone ?? '').trim().replace(/[\s\-()]/g, '');
  return clean === '' ? null : clean;
};

const normalizeEmail = (email) => {
  const clean = String(email ?? '').trim().toLowerCase();
  return clean === '' ? null : clean;
};

const blank = (value) => value === null || value === undefined || String(value).trim() === '';

async function settingsFor(organizationId) {
  const existing = await db('scoring_settings').where('organization_id', organizationId).first();
  if (existing) return existing;

  const now = new Date();
  const defaults = scoringService.DEFAULT_BANDS;
  await db('scoring_settings').insert({
    organization_id: organizationId,
    flag_threshold: 60,
    flag_on_overall: 1,
    flag_on_critical_question: 1,
    critical_threshold: 50,
    flag_on_category: 1,
    flag_category_threshold: 50,
    rating_bands: JSON.stringify(defaults),
    customer_fields: JSON.stringify(DEFAULT_CUSTOMER_FIELDS),
    created_at: now,
    updated_at: now,
  });

  return db('scoring_settings').where('organization_id', organizationId).first();
}

async function resolveContext(orgSlug, branchSlug, locationSlug) {
  const organization = await db('organizations')
    .where('slug', orgSlug)
    .where('status', 'active')
    .first();
  if (!organization) throw new HttpError(404, 'Not Found');

  const branch = await db('branches')
    .where('organization_id', organization.id)
    .where('slug', branchSlug)
    .where('is_active', true)
    .first();
  if (!branch) throw new HttpError(404, 'Not Found');

  const location = await db('locations')
    .where('organization_id', organization.id)
    .where('branch_id', branch.id)
    .where('slug', locationSlug)
    .where('is_active', true)
    .first();
  if (!location) throw new HttpError(404, 'Not Found');

  const form = await formResolutionService.resolveForLocation(organization, branch, location);
  const settings = await settingsFor(organization.id);

  return { organization, branch, location, form, settings };
}

function customerFieldsFor(form, settings) {
  return {
    ...DEFAULT_CUSTOMER_FIELDS,
    ...json.decode(settings.customer_fields, {}),
    ...json.decode(form.customer_fields, {}),
  };
}

function collectExtraFields(form, payload, allowAnonymous) {
  const given = payload.customer_extra && typeof payload.customer_extra === 'object' ? payload.customer_extra : {};
  const collected = [];

  for (const field of json.decode(form.extra_fields, []) || []) {
    const key = String(field.key ?? '');
    const label = String(field.label ?? key);
    let value = given[key] ?? null;
    value = ['string', 'number', 'boolean'].includes(typeof value) ? String(value).trim() : '';

    if (value === '') {
      if ((field.mode ?? 'optional') === 'required' && !allowAnonymous) {
        throw new HttpError(422, `${label} is required.`);
      }
      continue;
    }

    if ((field.type ?? 'text') === 'number' && !/^-?\d+(\.\d+)?$/.test(value)) {
      throw new HttpError(422, `${label} must be a number.`);
    }

    if ((field.type ?? 'text') === 'dropdown' && !(field.options || []).map(String).includes(value)) {
      throw new HttpError(422, `${label} has an invalid choice.`);
    }

    collected.push({ key, label, value: value.slice(0, 255) });
  }

  return collected;
}

function validateCustomerFields(fields, payload, allowAnonymous) {
  if (allowAnonymous) return;

  const map = { name: 'customer_name', phone: 'customer_phone', email: 'customer_email' };
  for (const [key, input] of Object.entries(map)) {
    if ((fields[key] ?? 'optional') === 'required' && blank(payload[input])) {
      throw new HttpError(422, `${key.charAt(0).toUpperCase()}${key.slice(1)} is required.`);
    }
  }
}

async function assertNotDuplicate(organization, location, payload, ip) {
  const minutes = Number(organization.duplicate_window_minutes ?? 60);
  if (!(minutes > 0)) return;

  const since = new Date(Date.now() - minutes * 60 * 1000);
  const query = db('submissions')
    .where('organization_id', organization.id)
    .where('location_id', location.id)
    .where('submitted_at', '>=', since);

  const phone = payload.customer_phone ?? null;
  let matched = false;

  if (phone) {
    matched = Boolean(await query.clone().where('customer_phone', phone).first('id'));
  } else if (ip) {
    matched = Boolean(await query.clone().where('ip_address', ip).first('id'));
  }

  if (matched) {
    throw new HttpError(
      422,
      `Duplicate submission detected. Please wait ${minutes} minutes before submitting again.`
    );
  }
}

async function upsertCustomer(organizationId, payload, query = db) {
  const phone = normalizePhone(payload.customer_phone);
  const email = normalizeEmail(payload.customer_email);
  const name = payload.customer_name ?? null;

  if (!phone && !email && !name) return null;

  let existing = null;
  if (phone) {
    existing = await query('customers').where('organization_id', organizationId).where('phone', phone).first();
  }
  if (!existing && email) {
    existing = await query('customers').where('organization_id', organizationId).where('email', email).first();
  }

  const now = new Date();
  if (existing) {
    await query('customers').where('id', existing.id).update({
      name: name || existing.name,
      phone: phone || existing.phone,
      email: email || existing.email,
      updated_at: now,
    });
    return query('customers').where('id', existing.id).first();
  }

  const [id] = await query('customers').insert({
    organization_id: organizationId,
    branch_id: null,
    name,
    phone,
    email,
    source: 'feedback',
    created_at: now,
    updated_at: now,
  });

  return query('customers').where('id', id).first();
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function whatsappLink(submission, organization) {
  const phone = whatsappNumber(submission.customer_phone, organization.default_country_code);
  if (!phone) return null;
  const text = encodeURIComponent('Hello, we received your feedback and would like to help.');
  return `https://wa.me/${phone}?text=${text}`;
}

function flaggedEmailHtml(submission, organization, branch, location) {
  const reasons = Array.isArray(submission.flag_reasons) ? submission.flag_reasons : [];
  const link = whatsappLink(submission, organization);

  return `<!DOCTYPE html>
<html>
<body style="font-family: Arial, sans-serif; color: #111;">
    <h2>Flagged feedback alert</h2>
    <p>
        A low-score submission was received for
        <strong>${escapeHtml(organization.name)}</strong>
        / ${escapeHtml(branch.name)}
        / ${escapeHtml(location.name)}.
    </p>
    <ul>
        <li>Score: ${escapeHtml(submission.overall_score)} (${escapeHtml(submission.rating_band)})</li>
        <li>Customer: ${escapeHtml(submission.customer_name || 'N/A')}</li>
        <li>Phone: ${escapeHtml(submission.customer_phone || 'N/A')}</li>
        <li>Email: ${escapeHtml(submission.customer_email || 'N/A')}</li>
        <li>Submitted at: ${escapeHtml(submission.submitted_at || '')}</li>
    </ul>
    ${reasons.length
      ? `<p><strong>Reasons:</strong></p>\n    <ul>\n${reasons.map((reason) => `        <li>${escapeHtml(reason)}</li>`).join('\n')}\n    </ul>`
      : ''}
    ${link ? `<p><a href="${escapeHtml(link)}">Open WhatsApp follow-up link</a></p>` : ''}
</body>
</html>`;
}

async function sendFlaggedEmails(submission, organization, branch, location) {
  const settings = await db('notification_settings').where('organization_id', organization.id).first();
  if (!settings || !(settings.email_on_flagged === true || settings.email_on_flagged === 1 || settings.email_on_flagged === '1')) {
    return;
  }

  const emails = [...new Set((json.decode(settings.notify_emails, []) || []).filter(Boolean))];
  if (emails.length === 0) return;

  const html = flaggedEmailHtml(submission, organization, branch, location);
  const subject = `Flagged feedback received - ${organization.name}`;

  await Promise.all(emails.map((email) => mailer.send({ to: email, subject, html })));
}

async function notifyTeam(submission, organization, branch) {
  const users = await notificationsService.caseManagers(organization.id, branch.id);
  if (users.length === 0) return;
  await notificationsService.notifyFlaggedTeam(users, submission, branch.name);
}

async function submit(organization, branch, location, form, settings, payload, ip, userAgent) {
  // Store phone numbers and emails in one canonical form so the same person always matches.
  payload.customer_phone = normalizePhone(payload.customer_phone ?? null);
  payload.customer_email = normalizeEmail(payload.customer_email ?? null);

  const customerFields = customerFieldsFor(form, settings);
  validateCustomerFields(customerFields, payload, Boolean(organization.allow_anonymous));
  const customerExtra = collectExtraFields(form, payload, Boolean(organization.allow_anonymous));
  await assertNotDuplicate(organization, location, payload, ip);

  const submission = await db.transaction(async (trx) => {
    const result = await scoringService.evaluate(form, settings, payload.answers || [], true);

    if (!result.answer_rows || result.answer_rows.length === 0) {
      throw new HttpError(422, 'At least one answer is required.');
    }

    const customer = await upsertCustomer(organization.id, payload, trx);
    const now = new Date();

    const [submissionId] = await trx('submissions').insert({
      organization_id: organization.id,
      branch_id: branch.id,
      location_id: location.id,
      form_id: form.id,
      customer_id: customer ? customer.id : null,
      customer_name: payload.customer_name ?? (customer ? customer.name : null),
      customer_phone: payload.customer_phone ?? (customer ? customer.phone : null),
      customer_email: payload.customer_email ?? (customer ? customer.email : null),
      customer_extra: customerExtra.length ? JSON.stringify(customerExtra) : null,
      overall_score: result.overall_score,
      rating_band: result.rating_band,
      category_scores: JSON.stringify(result.category_scores),
      is_flagged: result.is_flagged ? 1 : 0,
      flag_reasons: JSON.stringify(result.flag_reasons),
      ip_address: ip,
      user_agent: userAgent,
      submitted_at: now,
      created_at: now,
      updated_at: now,
    });

    const answerRows = result.answer_rows.map((row) => ({
      submission_id: submissionId,
      ...row,
      created_at: now,
      updated_at: now,
    }));
    await trx('submission_answers').insert(answerRows);

    if (result.is_flagged) {
      await trx('feedback_cases').insert({
        organization_id: organization.id,
        branch_id: branch.id,
        submission_id: submissionId,
        status: 'open',
        priority: result.priority,
        created_at: now,
        updated_at: now,
      });
    }

    return trx('submissions').where('id', submissionId).first();
  });

  if (submission.is_flagged) {
    const decoded = {
      ...submission,
      flag_reasons: json.decode(submission.flag_reasons, []),
    };

    try {
      await sendFlaggedEmails(decoded, organization, branch, location);
    } catch (error) {
      console.error('Could not send flagged feedback email', error.message);
    }

    await notifyTeam(decoded, organization, branch);
  }

  return submission;
}

module.exports = {
  resolveContext,
  submit,
  customerFieldsFor,
  normalizePhone,
  normalizeEmail,
};
