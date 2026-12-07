const db = require('../../db/knex');
const { validate } = require('../../support/validators');
const { HttpError, ValidationError } = require('../../middleware/errors');
const { isOwner, userOf, resolveOrganizationId, assertSameOrganization } = require('../../support/orgScope');
const { serializeRow } = require('../../serializers/entity');
const { userPayload } = require('../../serializers/feedback');
const { pageParams, paginate } = require('../../support/paginator');
const { toIso } = require('../../support/dates');
const { toFixedString } = require('../../support/numbers');
const csv = require('../../support/csv');
const communication = require('../../services/customerCommunicationService');

const filled = (value) => value !== undefined && value !== null && String(value).trim() !== '';
const boolParam = (value) => ['1', 'true', 'on', 'yes'].includes(String(value ?? '').toLowerCase());

const pick = (row, columns) => {
  if (!row) return null;
  const out = {};
  for (const column of columns) out[column] = row[column];
  return serializeRow(out);
};

function normalizePhone(phone) {
  const clean = String(phone ?? '').trim().replace(/[\s\-()]/g, '');
  return clean === '' ? null : clean;
}

function normalizeEmail(email) {
  const clean = String(email ?? '').trim().toLowerCase();
  return clean === '' ? null : clean;
}

/**
 * Correlated COUNT/AVG/MAX over the customer's submissions, narrowed the same way the list is.
 */
function aggregate(expression, alias, { branchScope, branchFilter }) {
  const conditions = ['s.customer_id = customers.id'];
  const bindings = [];

  if (branchScope) {
    conditions.push('s.branch_id = ?');
    bindings.push(branchScope);
  }
  if (branchFilter) {
    conditions.push('s.branch_id = ?');
    bindings.push(branchFilter);
  }

  return db.raw(`(SELECT ${expression} FROM submissions s WHERE ${conditions.join(' AND ')}) as ${alias}`, bindings);
}

function branchScopeOf(user) {
  return user.branch_id && user.role !== 'owner' ? Number(user.branch_id) : null;
}

function visibleCustomers(req) {
  const user = userOf(req);
  const query = db('customers');

  if (!isOwner(req)) query.where('customers.organization_id', user.organization_id);
  if (isOwner(req) && filled(req.query.organization_id)) query.where('customers.organization_id', Number(req.query.organization_id));

  const branchScope = branchScopeOf(user);
  if (branchScope) {
    query.where(function () {
      this.where('customers.branch_id', branchScope).orWhereRaw(
        'EXISTS (SELECT 1 FROM submissions s WHERE s.customer_id = customers.id AND s.branch_id = ?)',
        [branchScope]
      );
    });
  }

  return query;
}

function listQuery(req) {
  const user = userOf(req);
  const branchScope = branchScopeOf(user);
  const branchFilter = filled(req.query.branch_id) ? Number(req.query.branch_id) : null;

  const query = visibleCustomers(req)
    .select(
      'customers.*',
      aggregate('COUNT(*)', 'feedback_count', { branchScope, branchFilter }),
      aggregate('SUM(CASE WHEN s.is_flagged = 1 THEN 1 ELSE 0 END)', 'flagged_count', { branchScope, branchFilter }),
      aggregate('AVG(s.overall_score)', 'average_score', { branchScope, branchFilter }),
      aggregate('MAX(s.submitted_at)', 'last_feedback_at', { branchScope, branchFilter })
    );

  if (branchFilter) {
    query.whereRaw(
      'EXISTS (SELECT 1 FROM submissions s WHERE s.customer_id = customers.id AND s.branch_id = ?)',
      [branchFilter]
    );
  }

  if (filled(req.query.search)) {
    const search = `%${String(req.query.search)}%`;
    query.where(function () {
      this.where('customers.name', 'like', search)
        .orWhere('customers.phone', 'like', search)
        .orWhere('customers.email', 'like', search);
    });
  }

  if (boolParam(req.query.flagged)) {
    const conditions = ['s.customer_id = customers.id', 's.is_flagged = 1'];
    const bindings = [];
    if (branchScope) {
      conditions.push('s.branch_id = ?');
      bindings.push(branchScope);
    }
    if (branchFilter) {
      conditions.push('s.branch_id = ?');
      bindings.push(branchFilter);
    }
    query.whereRaw(`EXISTS (SELECT 1 FROM submissions s WHERE ${conditions.join(' AND ')})`, bindings);
  }

  if (boolParam(req.query.has_email)) query.whereNotNull('customers.email').where('customers.email', '!=', '');
  if (boolParam(req.query.has_phone)) query.whereNotNull('customers.phone').where('customers.phone', '!=', '');
  if (filled(req.query.source)) query.where('customers.source', String(req.query.source));

  query.orderBy('customers.id', 'desc');

  return query;
}

function present(row) {
  return {
    ...serializeRow(row),
    feedback_count: Number(row.feedback_count ?? 0),
    flagged_count: Number(row.flagged_count ?? 0),
    average_score: row.average_score === null || row.average_score === undefined ? null : toFixedString(row.average_score),
    last_feedback_at: toIso(row.last_feedback_at),
  };
}

async function index(req, res) {
  const { page, perPage } = pageParams(req, { perPage: 20 });
  const clamped = Math.min(Math.max(perPage, 1), 200);

  const result = await paginate(listQuery(req), {
    page,
    perPage: clamped,
    path: '/customers',
    query: req.query,
    map: present,
  });

  return res.json(result);
}

async function exportCsv(req, res) {
  const rows = await listQuery(req);

  const content = csv.build(
    ['id', 'name', 'phone', 'email', 'source', 'feedback_count', 'average_score', 'flagged_count', 'last_feedback_at', 'notes'],
    rows.map((row) => [
      row.id,
      row.name,
      row.phone,
      row.email,
      row.source,
      Number(row.feedback_count ?? 0),
      row.average_score === null || row.average_score === undefined ? '' : Math.round(Number(row.average_score)),
      Number(row.flagged_count ?? 0),
      csv.dateTimeString(row.last_feedback_at),
      row.notes,
    ])
  );

  return csv.send(res, `customers-${csv.timestamp()}.csv`, content);
}

/** Limits a submissions query to the user's own branch (no limit for owners or org-wide admins). */
function applySubmissionScope(query, user) {
  const branchScope = branchScopeOf(user);
  if (branchScope) query.where('branch_id', branchScope);
  return query;
}

async function authorizeCustomer(req, customer) {
  const user = userOf(req);
  if (!isOwner(req) && Number(user.organization_id) !== Number(customer.organization_id)) {
    throw new HttpError(403, 'Forbidden');
  }

  const branchScope = branchScopeOf(user);
  if (branchScope) {
    const visible = Number(customer.branch_id) === branchScope
      || Boolean(await db('submissions').where('customer_id', customer.id).where('branch_id', branchScope).first());
    if (!visible) throw new HttpError(403, 'Forbidden');
  }
}

async function show(req, res) {
  const customer = await db('customers').where('id', req.params.customer).first();
  if (!customer) throw new HttpError(404, 'Not Found');

  await authorizeCustomer(req, customer);

  const user = userOf(req);

  const submissions = await applySubmissionScope(
    db('submissions').where('customer_id', customer.id),
    user
  )
    .orderBy('submitted_at', 'desc')
    .limit(50);

  const submissionIds = submissions.map((row) => row.id);

  const [cases, stats, messages] = await Promise.all([
    submissionIds.length
      ? db('feedback_cases').whereIn('submission_id', submissionIds).orderBy('id', 'desc')
        .select('id', 'submission_id', 'status', 'priority', 'created_at', 'resolved_at')
      : Promise.resolve([]),
    applySubmissionScope(db('submissions').where('customer_id', customer.id), user)
      .select(
        db.raw('COUNT(*) as feedback_count'),
        db.raw('AVG(overall_score) as average_score'),
        db.raw('MIN(overall_score) as lowest_score'),
        db.raw('SUM(CASE WHEN is_flagged = 1 THEN 1 ELSE 0 END) as flagged_count'),
        db.raw('MAX(submitted_at) as last_feedback_at')
      )
      .first(),
    db('customer_messages').where('customer_id', customer.id).orderBy('id', 'desc').limit(50),
  ]);

  const branchIds = [...new Set(submissions.map((row) => row.branch_id).filter((id) => id !== null))];
  const locationIds = [...new Set(submissions.map((row) => row.location_id).filter((id) => id !== null))];
  const messageUserIds = [...new Set(messages.map((message) => message.user_id).filter((id) => id !== null))];

  const [branches, locations, messageUsers, customerBranch] = await Promise.all([
    branchIds.length ? db('branches').whereIn('id', branchIds).select('id', 'name') : Promise.resolve([]),
    locationIds.length ? db('locations').whereIn('id', locationIds).select('id', 'name') : Promise.resolve([]),
    messageUserIds.length ? db('users').whereIn('id', messageUserIds).select('id', 'name') : Promise.resolve([]),
    customer.branch_id ? db('branches').where('id', customer.branch_id).select('id', 'name').first() : Promise.resolve(null),
  ]);

  const branchMap = new Map(branches.map((row) => [Number(row.id), row]));
  const locationMap = new Map(locations.map((row) => [Number(row.id), row]));
  const userMap = new Map(messageUsers.map((row) => [Number(row.id), row]));

  return res.json({
    data: {
      id: Number(customer.id),
      organization_id: Number(customer.organization_id),
      branch_id: customer.branch_id === null ? null : Number(customer.branch_id),
      name: customer.name,
      phone: customer.phone,
      email: customer.email,
      notes: customer.notes,
      source: customer.source,
      created_at: toIso(customer.created_at),
      branch: pick(customerBranch, ['id', 'name']),
      stats: {
        feedback_count: Number(stats?.feedback_count ?? 0),
        average_score: stats?.average_score === null || stats?.average_score === undefined
          ? null
          : Math.round(Number(stats.average_score)),
        lowest_score: stats?.lowest_score === null || stats?.lowest_score === undefined
          ? null
          : Math.round(Number(stats.lowest_score)),
        flagged_count: Number(stats?.flagged_count ?? 0),
        last_feedback_at: toIso(stats?.last_feedback_at),
      },
      submissions: submissions.map((row) => ({
        ...serializeRow(row),
        branch: pick(branchMap.get(Number(row.branch_id)), ['id', 'name']),
        location: pick(locationMap.get(Number(row.location_id)), ['id', 'name']),
      })),
      cases: cases.map((row) => serializeRow(row)),
      messages: messages.map((message) => ({
        ...serializeRow(message),
        user: pick(userMap.get(Number(message.user_id)), ['id', 'name']),
      })),
    },
  });
}

async function validatedCustomer(req, organizationId, ignoreId = null) {
  const data = await validate(req.body, {
    name: ['nullable', 'string', 'max:120'],
    phone: ['nullable', 'string', 'max:40', 'regex:^[0-9+()\\-\\s]{5,40}$'],
    email: ['nullable', 'email', 'max:120'],
    notes: ['nullable', 'string', 'max:2000'],
  });

  const clean = {
    name: filled(data.name) ? String(data.name).trim() : null,
    phone: normalizePhone(data.phone),
    email: normalizeEmail(data.email),
    notes: filled(data.notes) ? String(data.notes).trim() : null,
  };

  if (!clean.name && !clean.phone && !clean.email) {
    throw new ValidationError({ name: ['Add at least a name, phone number or email.'] });
  }

  for (const field of ['phone', 'email']) {
    if (!clean[field]) continue;

    const query = db('customers').where('organization_id', organizationId).where(field, clean[field]);
    if (ignoreId) query.where('id', '!=', ignoreId);
    const existing = await query.first();

    if (existing) {
      const who = existing.name || 'another customer';
      throw new ValidationError({ [field]: [`A customer with this ${field} already exists (${who}).`] });
    }
  }

  return clean;
}

async function store(req, res) {
  const user = userOf(req);
  const organizationId = resolveOrganizationId(req, req.body.organization_id ? Number(req.body.organization_id) : null);
  const data = await validatedCustomer(req, organizationId);

  const now = new Date();
  const [id] = await db('customers').insert({
    ...data,
    organization_id: organizationId,
    branch_id: isOwner(req) ? null : user.branch_id,
    source: 'manual',
    created_at: now,
    updated_at: now,
  });

  const customer = await db('customers').where('id', id).first();

  return res.status(201).json({ data: serializeRow(customer) });
}

async function update(req, res) {
  const customer = await db('customers').where('id', req.params.customer).first();
  if (!customer) throw new HttpError(404, 'Not Found');

  await authorizeCustomer(req, customer);

  const data = await validatedCustomer(req, Number(customer.organization_id), customer.id);

  await db('customers').where('id', customer.id).update({ ...data, updated_at: new Date() });

  const fresh = await db('customers').where('id', customer.id).first();

  return res.json({ data: serializeRow(fresh) });
}

async function destroy(req, res) {
  const user = userOf(req);
  if (!['owner', 'superadmin'].includes(user.role)) throw new HttpError(403, 'Forbidden');

  const customer = await db('customers').where('id', req.params.customer).first();
  if (!customer) throw new HttpError(404, 'Not Found');

  assertSameOrganization(req, customer);

  await db('customers').where('id', customer.id).delete();

  return res.json({ message: 'Customer deleted' });
}

async function messages(req, res) {
  const customer = await db('customers').where('id', req.params.customer).first();
  if (!customer) throw new HttpError(404, 'Not Found');

  await authorizeCustomer(req, customer);

  const { page, perPage } = pageParams(req, { perPage: 20 });

  const result = await paginate(
    db('customer_messages').where('customer_id', customer.id).orderBy('id', 'desc'),
    { page, perPage: Math.min(Math.max(perPage, 1), 200), path: `/customers/${customer.id}/messages`, query: req.query }
  );

  const userIds = [...new Set(result.data.map((message) => message.user_id).filter((id) => id !== null))];
  const users = userIds.length ? await db('users').whereIn('id', userIds).select('id', 'name') : [];
  const userMap = new Map(users.map((row) => [Number(row.id), row]));

  result.data = result.data.map((message) => ({
    ...serializeRow(message),
    user: pick(userMap.get(Number(message.user_id)), ['id', 'name']),
  }));

  return res.json({ data: result });
}

async function sendEmail(req, res) {
  const customer = await db('customers').where('id', req.params.customer).first();
  if (!customer) throw new HttpError(404, 'Not Found');

  await authorizeCustomer(req, customer);

  const data = await validate(req.body, {
    subject: ['required', 'string', 'max:180'],
    body: ['required', 'string'],
    submission_id: ['nullable', 'integer', 'exists:submissions,id'],
  });

  const message = await communication.sendEmail(
    customer,
    userOf(req),
    data.subject,
    data.body,
    data.submission_id ?? null
  );

  return res.status(201).json({ data: serializeRow(message) });
}

async function sendWhatsApp(req, res) {
  const customer = await db('customers').where('id', req.params.customer).first();
  if (!customer) throw new HttpError(404, 'Not Found');

  await authorizeCustomer(req, customer);

  const data = await validate(req.body, {
    body: ['required', 'string'],
    submission_id: ['nullable', 'integer', 'exists:submissions,id'],
  });

  const message = await communication.prepareWhatsApp(
    customer,
    userOf(req),
    data.body,
    data.submission_id ?? null
  );

  return res.status(201).json({
    data: serializeRow(message),
    whatsapp_link: message.external_link,
  });
}

module.exports = {
  index,
  exportCsv,
  show,
  store,
  update,
  destroy,
  messages,
  sendEmail,
  sendWhatsApp,
  listQuery,
  authorizeCustomer,
};
