const db = require('../../db/knex');
const { validate } = require('../../support/validators');
const { HttpError } = require('../../middleware/errors');
const { isOwner, userOf } = require('../../support/orgScope');
const { serializeRow } = require('../../serializers/entity');
const { caseRow, userPayload, submissionPayload } = require('../../serializers/feedback');
const { pageParams, paginate } = require('../../support/paginator');
const notifications = require('../../services/notificationsService');

const filled = (value) => value !== undefined && value !== null && String(value).trim() !== '';
const boolParam = (value) => ['1', 'true', 'on', 'yes'].includes(String(value ?? '').toLowerCase());

const pick = (row, columns) => {
  if (!row) return null;
  const out = {};
  for (const column of columns) out[column] = row[column];
  return serializeRow(out);
};

function escapeLike(value) {
  return String(value).replace(/[%_]/g, (match) => `\\${match}`);
}

/** Cases the signed-in user may see: all for an owner (or the chosen organization), otherwise their own scope. */
function visibleCases(req) {
  const user = userOf(req);
  const query = db('feedback_cases');

  if (!isOwner(req)) query.where('organization_id', user.organization_id);
  if (isOwner(req) && filled(req.query.organization_id)) query.where('organization_id', Number(req.query.organization_id));
  if (user.branch_id && !isOwner(req)) query.where('branch_id', user.branch_id);
  if (filled(req.query.branch_id)) query.where('branch_id', Number(req.query.branch_id));

  return query;
}

/** Matches the guest's details, the place, or a case number such as CASE-1012. */
function applySearch(query, search) {
  const like = `%${escapeLike(search)}%`;
  const match = /^(?:case-?)?(\d{4,})$/i.exec(search);
  const caseId = match ? Number(match[1]) - 1000 : null;

  query.where(function () {
    this.whereIn('submission_id', db('submissions').select('id').where(function () {
      this.where('customer_name', 'like', like)
        .orWhere('customer_phone', 'like', like)
        .orWhere('customer_email', 'like', like)
        .orWhereIn('location_id', db('locations').select('id').where('name', 'like', like));
    })).orWhereIn('branch_id', db('branches').select('id').where('name', 'like', like));

    if (caseId !== null && caseId > 0) this.orWhere('id', caseId);
  });
}

async function index(req, res) {
  const { page, perPage } = pageParams(req, { perPage: 20 });
  const clamped = Math.min(Math.max(perPage, 1), 200);

  const query = visibleCases(req);
  if (filled(req.query.status)) query.where('status', String(req.query.status));
  if (filled(req.query.priority)) query.where('priority', String(req.query.priority));
  if (boolParam(req.query.unassigned)) query.whereNull('assigned_to');
  if (filled(req.query.search)) applySearch(query, String(req.query.search).trim());
  query.orderBy('id', 'desc');

  const [result, statusRows] = await Promise.all([
    paginate(query, { page, perPage: clamped, path: '/cases', query: req.query }),
    visibleCases(req).select('status').count({ total: '*' }).groupBy('status'),
  ]);

  const counts = { open: 0, in_progress: 0, resolved: 0 };
  for (const row of statusRows) counts[row.status] = Number(row.total);

  result.data = await listRelations(result.data);
  result.counts = counts;

  return res.json(result);
}

async function listRelations(rows) {
  const submissionIds = rows.map((row) => row.submission_id);
  const assigneeIds = [...new Set(rows.map((row) => row.assigned_to).filter((id) => id !== null))];
  const branchIds = [...new Set(rows.map((row) => row.branch_id).filter((id) => id !== null))];

  const [submissions, assignees, branches] = await Promise.all([
    submissionIds.length
      ? db('submissions').whereIn('id', submissionIds)
        .select('id', 'overall_score', 'rating_band', 'customer_name', 'customer_phone', 'customer_email', 'location_id', 'flag_reasons', 'submitted_at')
      : Promise.resolve([]),
    assigneeIds.length ? db('users').whereIn('id', assigneeIds).select('id', 'name') : Promise.resolve([]),
    branchIds.length ? db('branches').whereIn('id', branchIds).select('id', 'name') : Promise.resolve([]),
  ]);

  const locationIds = [...new Set(submissions.map((row) => row.location_id).filter((id) => id !== null))];
  const locations = locationIds.length ? await db('locations').whereIn('id', locationIds).select('id', 'name') : [];

  const submissionMap = new Map(submissions.map((row) => [Number(row.id), row]));
  const assigneeMap = new Map(assignees.map((row) => [Number(row.id), row]));
  const branchMap = new Map(branches.map((row) => [Number(row.id), row]));
  const locationMap = new Map(locations.map((row) => [Number(row.id), row]));

  return rows.map((row) => {
    const submission = submissionMap.get(Number(row.submission_id));

    return {
      ...serializeRow(row),
      submission: submission
        ? {
          ...serializeRow(submission),
          location: pick(locationMap.get(Number(submission.location_id)), ['id', 'name']),
        }
        : null,
      assignee: pick(assigneeMap.get(Number(row.assigned_to)), ['id', 'name']),
      branch: pick(branchMap.get(Number(row.branch_id)), ['id', 'name']),
    };
  });
}

async function assignees(req, res) {
  const user = userOf(req);

  const query = db('users').where('is_active', true).whereNotNull('organization_id');
  if (!isOwner(req)) query.where('organization_id', user.organization_id);
  if (isOwner(req) && filled(req.query.organization_id)) query.where('organization_id', Number(req.query.organization_id));
  if (user.branch_id && !isOwner(req)) {
    query.where(function () {
      this.where('branch_id', user.branch_id).orWhereNull('branch_id');
    });
  }
  query.orderBy('name');

  const people = await query;
  const branchIds = [...new Set(people.map((person) => person.branch_id).filter((id) => id !== null))];
  const branches = branchIds.length ? await db('branches').whereIn('id', branchIds).select('id', 'name') : [];
  const branchMap = new Map(branches.map((branch) => [Number(branch.id), branch.name]));

  return res.json({
    data: people.map((person) => ({
      id: Number(person.id),
      name: person.name,
      email: person.email,
      role: person.role ?? null,
      branch_name: branchMap.get(Number(person.branch_id)) ?? null,
    })),
  });
}

async function authorizeCase(req, feedbackCase) {
  const user = userOf(req);
  if (!isOwner(req) && Number(user.organization_id) !== Number(feedbackCase.organization_id)) {
    throw new HttpError(403, 'Forbidden');
  }
  if (user.branch_id && !isOwner(req) && Number(user.branch_id) !== Number(feedbackCase.branch_id)) {
    throw new HttpError(403, 'Forbidden');
  }
}

async function loadCaseRelations(feedbackCase, { submissionAnswers = false } = {}) {
  const [submission, notes, assignee, branch] = await Promise.all([
    db('submissions').where('id', feedbackCase.submission_id).first(),
    db('case_notes').where('feedback_case_id', feedbackCase.id).orderBy('id'),
    feedbackCase.assigned_to ? db('users').where('id', feedbackCase.assigned_to).first() : Promise.resolve(null),
    feedbackCase.branch_id ? db('branches').where('id', feedbackCase.branch_id).first() : Promise.resolve(null),
  ]);

  const userIds = [...new Set(notes.map((note) => note.user_id).filter((id) => id !== null))];
  const users = userIds.length ? await db('users').whereIn('id', userIds).select('id', 'name') : [];
  const userMap = new Map(users.map((user) => [Number(user.id), user]));

  let submissionPayloadValue = submission;
  if (submission && submissionAnswers) {
    const answers = await db('submission_answers').where('submission_id', submission.id).orderBy('id');
    submissionPayloadValue = { ...submission, answers };
  }

  return {
    ...feedbackCase,
    submission: submissionPayloadValue,
    notes: notes.map((note) => ({ ...note, user: userMap.get(Number(note.user_id)) ?? null })),
    assignee,
    branch,
  };
}

async function show(req, res) {
  const feedbackCase = await db('feedback_cases').where('id', req.params.feedback_case).first();
  if (!feedbackCase) throw new HttpError(404, 'Not Found');

  await authorizeCase(req, feedbackCase);

  const loaded = await loadCaseRelations(feedbackCase, { submissionAnswers: true });

  return res.json({ data: caseRow(loaded) });
}

async function update(req, res) {
  const feedbackCase = await db('feedback_cases').where('id', req.params.feedback_case).first();
  if (!feedbackCase) throw new HttpError(404, 'Not Found');

  await authorizeCase(req, feedbackCase);

  const data = await validate(req.body, {
    status: ['sometimes', 'in:open,in_progress,resolved'],
    assigned_to: ['nullable', 'integer', 'exists:users,id'],
    resolution: ['nullable', 'string'],
  });

  if (data.assigned_to) {
    const assignable = await db('users')
      .where('id', data.assigned_to)
      .where('organization_id', feedbackCase.organization_id)
      .where('is_active', true)
      .first();
    if (!assignable) throw new HttpError(422, 'That person cannot be assigned to this case.');
  }

  const changes = {};
  if ('status' in data) changes.status = data.status;
  if ('assigned_to' in data) changes.assigned_to = data.assigned_to;
  if ('resolution' in data) changes.resolution = data.resolution;

  if (data.status === 'resolved') changes.resolved_at = new Date();
  else if (data.status) changes.resolved_at = null;
  changes.updated_at = new Date();

  const previousAssignee = feedbackCase.assigned_to;
  await db('feedback_cases').where('id', feedbackCase.id).update(changes);

  if (
    data.assigned_to &&
    Number(data.assigned_to) !== Number(previousAssignee) &&
    Number(data.assigned_to) !== Number(userOf(req).id)
  ) {
    const assignee = await db('users').where('id', data.assigned_to).first();
    if (assignee) {
      await notifications.notifyCaseAssigned(assignee.id, { ...feedbackCase, ...changes }, userOf(req).name);
    }
  }

  const fresh = await db('feedback_cases').where('id', feedbackCase.id).first();
  const [assignee, submission] = await Promise.all([
    fresh.assigned_to ? db('users').where('id', fresh.assigned_to).first() : Promise.resolve(null),
    db('submissions').where('id', fresh.submission_id).first(),
  ]);

  return res.json({
    data: {
      ...serializeRow(fresh),
      assignee: userPayload(assignee),
      submission: submissionPayload(submission),
    },
  });
}

async function addNote(req, res) {
  const feedbackCase = await db('feedback_cases').where('id', req.params.feedback_case).first();
  if (!feedbackCase) throw new HttpError(404, 'Not Found');

  await authorizeCase(req, feedbackCase);

  const data = await validate(req.body, {
    note: ['required', 'string'],
  });

  const [id] = await db('case_notes').insert({
    feedback_case_id: feedbackCase.id,
    user_id: userOf(req).id,
    note: data.note,
    created_at: new Date(),
    updated_at: new Date(),
  });

  const [note, author] = await Promise.all([
    db('case_notes').where('id', id).first(),
    db('users').where('id', userOf(req).id).select('id', 'name').first(),
  ]);

  return res.status(201).json({ data: { ...serializeRow(note), user: pick(author, ['id', 'name']) } });
}

module.exports = {
  index,
  assignees,
  show,
  update,
  addNote,
  visibleCases,
  authorizeCase,
};
