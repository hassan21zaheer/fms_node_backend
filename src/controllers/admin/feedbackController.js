const db = require('../../db/knex');
const { validate } = require('../../support/validators');
const { HttpError } = require('../../middleware/errors');
const { isOwner, userOf } = require('../../support/orgScope');
const { serializeRow } = require('../../serializers/entity');
const { submissionPayload } = require('../../serializers/feedback');
const { pageParams, paginate } = require('../../support/paginator');
const { toFixedString } = require('../../support/numbers');
const json = require('../../support/json');
const csv = require('../../support/csv');
const pdf = require('../../services/pdfService');
const ScoringService = require('../../services/scoringService');

const CSV_HEADERS = [
  'id', 'submitted_at', 'branch', 'location', 'customer_name', 'customer_phone',
  'customer_email', 'extra_details', 'overall_score', 'rating_band', 'is_flagged', 'case_status', 'answers',
];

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

function filteredQuery(req) {
  const user = userOf(req);
  const query = db('submissions');

  if (!isOwner(req)) query.where('organization_id', user.organization_id);
  if (isOwner(req) && filled(req.query.organization_id)) query.where('organization_id', Number(req.query.organization_id));
  if (user.branch_id && !isOwner(req)) query.where('branch_id', user.branch_id);
  if (filled(req.query.branch_id)) query.where('branch_id', Number(req.query.branch_id));
  if (filled(req.query.location_id)) query.where('location_id', Number(req.query.location_id));
  if (filled(req.query.flagged)) query.where('is_flagged', boolParam(req.query.flagged) ? 1 : 0);
  if (filled(req.query.rating_band)) query.where('rating_band', String(req.query.rating_band));
  if (filled(req.query.from)) query.whereRaw('DATE(submitted_at) >= ?', [String(req.query.from).slice(0, 10)]);
  if (filled(req.query.to)) query.whereRaw('DATE(submitted_at) <= ?', [String(req.query.to).slice(0, 10)]);
  if (filled(req.query.score_min)) query.where('overall_score', '>=', Number(req.query.score_min));
  if (filled(req.query.score_below)) query.where('overall_score', '<', Number(req.query.score_below));
  if (filled(req.query.search)) applySearch(query, String(req.query.search).trim());

  const sort = req.query.sort;
  if (sort === 'score_high') query.orderBy('overall_score', 'desc').orderBy('id', 'desc');
  else if (sort === 'score_low') query.orderBy('overall_score').orderBy('id', 'desc');
  else query.orderBy('submitted_at', 'desc').orderBy('id', 'desc');

  return query;
}

/** Matches the guest's details, the place, or a feedback number such as FB-000012. */
function applySearch(query, search) {
  const like = `%${escapeLike(search)}%`;
  const match = /^(?:fb-?)?0*(\d+)$/i.exec(search);
  const number = match ? Number(match[1]) : null;

  query.where(function () {
    this.where('customer_name', 'like', like)
      .orWhere('customer_phone', 'like', like)
      .orWhere('customer_email', 'like', like)
      .orWhereIn('location_id', db('locations').select('id').where('name', 'like', like))
      .orWhereIn('branch_id', db('branches').select('id').where('name', 'like', like));

    if (number !== null) this.orWhere('id', number);
  });
}

async function listRelations(rows) {
  const branchIds = [...new Set(rows.map((row) => row.branch_id).filter((id) => id !== null))];
  const locationIds = [...new Set(rows.map((row) => row.location_id).filter((id) => id !== null))];
  const customerIds = [...new Set(rows.map((row) => row.customer_id).filter((id) => id !== null))];
  const submissionIds = rows.map((row) => row.id);

  const [branches, locations, customers, cases] = await Promise.all([
    branchIds.length ? db('branches').whereIn('id', branchIds).select('id', 'name') : Promise.resolve([]),
    locationIds.length ? db('locations').whereIn('id', locationIds).select('id', 'name', 'type') : Promise.resolve([]),
    customerIds.length ? db('customers').whereIn('id', customerIds).select('id', 'name', 'phone', 'email') : Promise.resolve([]),
    submissionIds.length
      ? db('feedback_cases').whereIn('submission_id', submissionIds).select('id', 'submission_id', 'status', 'priority')
      : Promise.resolve([]),
  ]);

  const branchMap = new Map(branches.map((row) => [Number(row.id), row]));
  const locationMap = new Map(locations.map((row) => [Number(row.id), row]));
  const customerMap = new Map(customers.map((row) => [Number(row.id), row]));
  const caseMap = new Map(cases.map((row) => [Number(row.submission_id), row]));

  return rows.map((row) => ({
    ...serializeRow(row),
    branch: pick(branchMap.get(Number(row.branch_id)), ['id', 'name']),
    location: pick(locationMap.get(Number(row.location_id)), ['id', 'name', 'type']),
    customer: pick(customerMap.get(Number(row.customer_id)), ['id', 'name', 'phone', 'email']),
    feedback_case: pick(caseMap.get(Number(row.id)), ['id', 'submission_id', 'status', 'priority']),
  }));
}

async function index(req, res) {
  const { page, perPage } = pageParams(req, { perPage: 20 });
  const clamped = Math.min(Math.max(perPage, 1), 200);
  const query = filteredQuery(req);

  const result = await paginate(query, {
    page,
    perPage: clamped,
    path: '/feedback',
    query: req.query,
  });

  result.data = await listRelations(result.data);

  return res.json(result);
}

async function authorizeSubmission(req, submission) {
  const user = userOf(req);
  if (!isOwner(req) && Number(user.organization_id) !== Number(submission.organization_id)) {
    throw new HttpError(403, 'Forbidden');
  }
  if (user.branch_id && !isOwner(req) && Number(user.branch_id) !== Number(submission.branch_id)) {
    throw new HttpError(403, 'Forbidden');
  }
}

async function detailPayload(submission) {
  const [answers, branch, location, customer, relatedCase] = await Promise.all([
    db('submission_answers').where('submission_id', submission.id).orderBy('id'),
    submission.branch_id ? db('branches').where('id', submission.branch_id).first() : Promise.resolve(null),
    submission.location_id ? db('locations').where('id', submission.location_id).first() : Promise.resolve(null),
    submission.customer_id ? db('customers').where('id', submission.customer_id).first() : Promise.resolve(null),
    db('feedback_cases').where('submission_id', submission.id).first(),
  ]);

  let caseWithNotes = null;
  if (relatedCase) {
    const notes = await db('case_notes').where('feedback_case_id', relatedCase.id).orderBy('id');
    const userIds = [...new Set(notes.map((note) => note.user_id).filter((id) => id !== null))];
    const users = userIds.length ? await db('users').whereIn('id', userIds).select('id', 'name') : [];
    const userMap = new Map(users.map((user) => [Number(user.id), user]));
    caseWithNotes = {
      ...relatedCase,
      notes: notes.map((note) => ({ ...note, user: userMap.get(Number(note.user_id)) ?? null })),
    };
  }

  return submissionPayload({
    ...submission,
    answers,
    branch,
    location,
    customer,
    feedback_case: caseWithNotes,
  });
}

async function show(req, res) {
  const submission = await db('submissions').where('id', req.params.submission).first();
  if (!submission) throw new HttpError(404, 'Not Found');

  await authorizeSubmission(req, submission);

  return res.json({ data: await detailPayload(submission) });
}

async function escalate(req, res) {
  const submission = await db('submissions').where('id', req.params.submission).first();
  if (!submission) throw new HttpError(404, 'Not Found');

  await authorizeSubmission(req, submission);

  const existing = await db('feedback_cases').where('submission_id', submission.id).first();
  if (existing) throw new HttpError(422, 'This feedback already has a case.');

  const data = await validate(req.body, {
    priority: ['nullable', 'in:urgent,high,medium'],
  });

  const score = submission.overall_score !== null && submission.overall_score !== undefined
    ? Math.round(Number(submission.overall_score))
    : null;
  const priority = data.priority || ScoringService.priorityFor(score);

  const trx = await db.transaction();
  let caseId;
  try {
    const reasons = [...(json.decode(submission.flag_reasons, null) ?? []), `Escalated manually by ${userOf(req).name}`];
    const unique = [...new Set(reasons)];

    await trx('submissions').where('id', submission.id).update({
      is_flagged: 1,
      flag_reasons: JSON.stringify(unique),
      updated_at: new Date(),
    });

    [caseId] = await trx('feedback_cases').insert({
      organization_id: submission.organization_id,
      branch_id: submission.branch_id,
      submission_id: submission.id,
      status: 'open',
      priority,
      created_at: new Date(),
      updated_at: new Date(),
    });

    await trx.commit();
  } catch (error) {
    await trx.rollback();
    throw error;
  }

  const [feedbackCase, location, branch] = await Promise.all([
    db('feedback_cases').where('id', caseId).first(),
    submission.location_id ? db('locations').where('id', submission.location_id).select('id', 'name').first() : Promise.resolve(null),
    submission.branch_id ? db('branches').where('id', submission.branch_id).select('id', 'name').first() : Promise.resolve(null),
  ]);

  return res.status(201).json({
    data: {
      ...serializeRow(feedbackCase),
      submission: { id: Number(submission.id), location: pick(location, ['id', 'name']) },
      branch: pick(branch, ['id', 'name']),
    },
  });
}

function answerValue(answer) {
  return answer.option_label_snapshot || answer.free_text_value || answer.score_snapshot;
}

function answersSummary(answers) {
  return (answers || [])
    .map((answer) => `${answer.question_text_snapshot}: ${answerValue(answer)}`)
    .join(' | ');
}

function extraSummary(extra) {
  return (json.decode(extra, null) ?? [])
    .map((field) => `${field?.label ?? ''}: ${field?.value ?? ''}`)
    .join(' | ');
}

function csvRow(row, answers) {
  return [
    row.id,
    csv.dateTimeString(row.submitted_at),
    row.branch?.name ?? '',
    row.location?.name ?? '',
    row.customer_name,
    row.customer_phone,
    row.customer_email,
    extraSummary(row.customer_extra),
    toFixedString(row.overall_score),
    row.rating_band,
    row.is_flagged ? 'yes' : 'no',
    row.feedback_case?.status ?? '',
    answersSummary(answers),
  ];
}

async function exportRows(req) {
  const submissions = await filteredQuery(req).select('*');

  const branchIds = [...new Set(submissions.map((row) => row.branch_id).filter((id) => id !== null))];
  const locationIds = [...new Set(submissions.map((row) => row.location_id).filter((id) => id !== null))];
  const submissionIds = submissions.map((row) => row.id);

  const [branches, locations, answers, cases] = await Promise.all([
    branchIds.length ? db('branches').whereIn('id', branchIds).select('id', 'name') : Promise.resolve([]),
    locationIds.length ? db('locations').whereIn('id', locationIds).select('id', 'name') : Promise.resolve([]),
    submissionIds.length ? db('submission_answers').whereIn('submission_id', submissionIds).orderBy('id') : Promise.resolve([]),
    submissionIds.length
      ? db('feedback_cases').whereIn('submission_id', submissionIds).select('id', 'submission_id', 'status')
      : Promise.resolve([]),
  ]);

  const branchMap = new Map(branches.map((row) => [Number(row.id), row]));
  const locationMap = new Map(locations.map((row) => [Number(row.id), row]));
  const caseMap = new Map(cases.map((row) => [Number(row.submission_id), row]));
  const answerMap = new Map();
  for (const answer of answers) {
    const key = Number(answer.submission_id);
    const list = answerMap.get(key) || [];
    list.push(answer);
    answerMap.set(key, list);
  }

  return submissions.map((row) => {
    const serialized = serializeRow(row);
    return {
      ...serialized,
      branch: pick(branchMap.get(Number(row.branch_id)), ['id', 'name']),
      location: pick(locationMap.get(Number(row.location_id)), ['id', 'name']),
      feedback_case: pick(caseMap.get(Number(row.id)), ['id', 'submission_id', 'status']),
      answers: (answerMap.get(Number(row.id)) || []).map((answer) => serializeRow(answer)),
    };
  });
}

async function exportCsv(req, res) {
  const rows = await exportRows(req);
  const content = csv.build(CSV_HEADERS, rows.map((row) => csvRow(row, row.answers)));

  return csv.send(res, `feedback-records-${csv.timestamp()}.csv`, content);
}

async function exportPdf(req, res) {
  const rows = await exportRows(req);
  const buffer = await pdf.feedbackTable(rows, csv.dateTimeString(new Date()));

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename=feedback-records-${csv.timestamp()}.pdf`);
  return res.send(buffer);
}

async function exportRecordCsv(req, res) {
  const submission = await db('submissions').where('id', req.params.submission).first();
  if (!submission) throw new HttpError(404, 'Not Found');

  await authorizeSubmission(req, submission);

  const [branch, location, answers, relatedCase] = await Promise.all([
    submission.branch_id ? db('branches').where('id', submission.branch_id).select('id', 'name').first() : Promise.resolve(null),
    submission.location_id ? db('locations').where('id', submission.location_id).select('id', 'name').first() : Promise.resolve(null),
    db('submission_answers').where('submission_id', submission.id).orderBy('id'),
    db('feedback_cases').where('submission_id', submission.id).select('id', 'submission_id', 'status').first(),
  ]);

  const row = {
    ...serializeRow(submission),
    branch: pick(branch, ['id', 'name']),
    location: pick(location, ['id', 'name']),
    feedback_case: pick(relatedCase, ['id', 'submission_id', 'status']),
  };

  const content = csv.build(CSV_HEADERS, [csvRow(row, answers)]);
  return csv.send(res, `feedback-record-${submission.id}.csv`, content);
}

async function exportRecordPdf(req, res) {
  const submission = await db('submissions').where('id', req.params.submission).first();
  if (!submission) throw new HttpError(404, 'Not Found');

  await authorizeSubmission(req, submission);

  const payload = await detailPayload(submission);
  const buffer = await pdf.feedbackRecord(payload, csv.dateTimeString(new Date()));

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename=feedback-record-${submission.id}.pdf`);
  return res.send(buffer);
}

module.exports = {
  index,
  show,
  escalate,
  exportCsv,
  exportPdf,
  exportRecordCsv,
  exportRecordPdf,
  filteredQuery,
  authorizeSubmission,
  pick,
};
