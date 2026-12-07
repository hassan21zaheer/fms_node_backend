// Port of App\Http\Controllers\Api\Admin\ReportController.
const db = require('../../db/knex');
const { userOf, isOwner, isBranchBound } = require('../../support/orgScope');
const { round } = require('../../support/numbers');
const { dateOnly } = require('../../support/dates');
const csv = require('../../support/csv');
const insightsService = require('../../services/insightsService');
const pdfService = require('../../services/pdfService');

const filled = (value) => value !== undefined && value !== null && value !== '';

function baseQuery(req) {
  const user = userOf(req);
  const query = db('submissions');

  if (!isOwner(req)) query.where('submissions.organization_id', user.organization_id);
  if (isBranchBound(req)) query.where('submissions.branch_id', user.branch_id);
  if (filled(req.query.branch_id) && req.query.branch_id !== 'all') {
    query.where('submissions.branch_id', Number(req.query.branch_id));
  }
  if (filled(req.query.location_id)) query.where('submissions.location_id', Number(req.query.location_id));
  if (filled(req.query.from)) query.whereRaw('DATE(submissions.submitted_at) >= ?', [dateOnly(req.query.from)]);
  if (filled(req.query.to)) query.whereRaw('DATE(submissions.submitted_at) <= ?', [dateOnly(req.query.to)]);

  return query;
}

function scopeIds(req) {
  const user = userOf(req);

  const organizationId = isOwner(req)
    ? Number(req.query.organization_id) || null
    : Number(user.organization_id);

  const branchId = filled(req.query.branch_id) && req.query.branch_id !== 'all'
    ? Number(req.query.branch_id)
    : isBranchBound(req)
      ? Number(user.branch_id)
      : null;

  return { organizationId, branchId };
}

async function buildSummary(req) {
  const query = baseQuery(req);
  const { organizationId, branchId } = scopeIds(req);

  const first = await query.clone().first('organization_id');
  const resolvedOrganizationId = organizationId || (first ? Number(first.organization_id) : null);

  const [totalRow, averageRow, flaggedRow] = await Promise.all([
    query.clone().count({ total: '*' }).first(),
    query.clone().avg({ average: 'overall_score' }).first(),
    query.clone().where('is_flagged', 1).count({ total: '*' }).first(),
  ]);

  const overall = {
    total_responses: Number(totalRow?.total ?? 0),
    average_score: round(Number(averageRow?.average ?? 0), 2),
    flagged_count: Number(flaggedRow?.total ?? 0),
  };

  const byBranch = await query.clone()
    .join('branches', 'branches.id', '=', 'submissions.branch_id')
    .select(db.raw('branches.id, branches.name, COUNT(*) as responses, AVG(submissions.overall_score) as average_score'))
    .groupBy('branches.id', 'branches.name')
    .orderBy('average_score', 'desc');

  const byLocation = await query.clone()
    .join('locations', 'locations.id', '=', 'submissions.location_id')
    .select(db.raw('locations.id, locations.name, locations.type, COUNT(*) as responses, AVG(submissions.overall_score) as average_score'))
    .groupBy('locations.id', 'locations.name', 'locations.type')
    .orderBy('responses', 'desc');

  const trend = await query.clone()
    .select(db.raw('DATE(submissions.submitted_at) as day, COUNT(*) as responses, AVG(submissions.overall_score) as average_score'))
    .groupBy('day')
    .orderBy('day');

  const submissionIds = query.clone().select('submissions.id');

  const questionBreakdown = await db('submission_answers')
    .whereIn('submission_id', submissionIds)
    .whereNotNull('score_snapshot')
    .select(db.raw(
      'question_text_snapshot, category_name_snapshot, AVG(score_snapshot) as average_score, COUNT(*) as answers'
    ))
    .groupBy('question_text_snapshot', 'category_name_snapshot')
    .orderBy('average_score');

  return {
    overall,
    by_branch: byBranch,
    by_location: byLocation,
    trend,
    question_breakdown: questionBreakdown,
    case_resolution: resolvedOrganizationId
      ? await insightsService.caseResolutionMetrics(resolvedOrganizationId, branchId)
      : null,
    recommendations: resolvedOrganizationId
      ? await insightsService.recommendations(resolvedOrganizationId, branchId)
      : [],
  };
}

async function summary(req, res) {
  return res.json(await buildSummary(req));
}

async function exportCsv(req, res) {
  const rows = await baseQuery(req).orderBy('submitted_at', 'desc');

  const submissionIds = rows.map((row) => row.id);
  const answers = submissionIds.length
    ? await db('submission_answers').whereIn('submission_id', submissionIds).orderBy('id')
    : [];

  const branchIds = [...new Set(rows.map((row) => Number(row.branch_id)))];
  const locationIds = [...new Set(rows.map((row) => Number(row.location_id)))];
  const [branches, locations] = await Promise.all([
    branchIds.length ? await db('branches').whereIn('id', branchIds).select('id', 'name') : [],
    locationIds.length ? await db('locations').whereIn('id', locationIds).select('id', 'name') : [],
  ]);
  const branchMap = new Map(branches.map((row) => [Number(row.id), row.name]));
  const locationMap = new Map(locations.map((row) => [Number(row.id), row.name]));

  const answersBySubmission = new Map();
  for (const answer of answers) {
    const key = Number(answer.submission_id);
    const list = answersBySubmission.get(key) || [];
    list.push(answer);
    answersBySubmission.set(key, list);
  }

  const headers = [
    'id', 'submitted_at', 'branch', 'location', 'customer_name', 'customer_phone',
    'customer_email', 'overall_score', 'rating_band', 'is_flagged', 'answers',
  ];

  const csvRows = rows.map((row) => {
    const answerText = (answersBySubmission.get(Number(row.id)) || [])
      .map((answer) => {
        const value = answer.option_label_snapshot || answer.free_text_value || answer.score_snapshot;
        return `${answer.question_text_snapshot}: ${value ?? ''}`;
      })
      .join(' | ');

    return [
      row.id,
      csv.dateTimeString(row.submitted_at),
      branchMap.get(Number(row.branch_id)) ?? null,
      locationMap.get(Number(row.location_id)) ?? null,
      row.customer_name,
      row.customer_phone,
      row.customer_email,
      row.overall_score,
      row.rating_band,
      row.is_flagged ? 'yes' : 'no',
      answerText,
    ];
  });

  const filename = `feedback-export-${csv.timestamp()}.csv`;
  return csv.send(res, filename, csv.build(headers, csvRows, { bom: false }));
}

async function exportPdf(req, res) {
  const summaryPayload = await buildSummary(req);
  const buffer = await pdfService.reportSummary(summaryPayload, new Date());

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename=feedback-report-${csv.timestamp()}.pdf`);
  return res.send(buffer);
}

module.exports = { summary, exportCsv, exportPdf };
