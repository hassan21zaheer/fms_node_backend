const db = require('../../db/knex');
const { userOf } = require('../../support/orgScope');
const { serializeRow } = require('../../serializers/entity');
const { toIso } = require('../../support/dates');
const { toFixedString, round } = require('../../support/numbers');
const InsightsService = require('../../services/insightsService');

const filled = (value) => value !== undefined && value !== null && String(value).trim() !== '';

const pick = (row, columns) => {
  if (!row) return null;
  const out = {};
  for (const column of columns) out[column] = row[column];
  return serializeRow(out);
};

async function index(req, res) {
  const user = userOf(req);
  const role = user.role || 'staff';
  const owner = role === 'owner';
  const organizationParam = filled(req.query.organization_id) ? Number(req.query.organization_id) : null;

  const submissionQuery = () => {
    const query = db('submissions');
    if (!owner) {
      query.where('organization_id', user.organization_id);
      if (['admin', 'staff'].includes(role) && user.branch_id) query.where('branch_id', user.branch_id);
    } else if (organizationParam) {
      query.where('organization_id', organizationParam);
    }
    return query;
  };

  const casesQuery = () => {
    const query = db('feedback_cases');
    if (!owner) query.where('organization_id', user.organization_id);
    if (owner && organizationParam) query.where('organization_id', organizationParam);
    if (user.branch_id && !owner) query.where('branch_id', user.branch_id);
    return query;
  };

  const [totalRow, flaggedRow, avgRow, openCasesRow, bands, recentFeedbackRows, recentCaseRows] = await Promise.all([
    submissionQuery().count({ total: '*' }).first(),
    submissionQuery().where('is_flagged', true).count({ total: '*' }).first(),
    submissionQuery().avg({ average_score: 'overall_score' }).first(),
    casesQuery().whereIn('status', ['open', 'in_progress']).count({ total: '*' }).first(),
    submissionQuery().select('rating_band').count({ total: '*' }).groupBy('rating_band'),
    submissionQuery()
      .orderBy('submitted_at', 'desc')
      .orderBy('id', 'desc')
      .limit(6)
      .select('id', 'branch_id', 'location_id', 'customer_name', 'overall_score', 'rating_band', 'is_flagged', 'submitted_at'),
    casesQuery()
      .orderBy('id', 'desc')
      .limit(6)
      .select('id', 'branch_id', 'submission_id', 'status', 'assigned_to', 'created_at', 'resolved_at'),
  ]);

  let unassignedQuery = casesQuery().whereIn('status', ['open', 'in_progress']).whereNull('assigned_to');
  if (filled(req.query.branch_id)) unassignedQuery.where('branch_id', Number(req.query.branch_id));

  const waitingBrand = db.raw(
    "COUNT(DISTINCT COALESCE(NULLIF(customer_phone, ''), NULLIF(customer_email, ''), customer_name)) as guests"
  );

  let waitingQuery = submissionQuery()
    .whereIn('id', casesQuery().whereIn('status', ['open', 'in_progress']).select('submission_id'));
  if (filled(req.query.branch_id)) waitingQuery.where('branch_id', Number(req.query.branch_id));
  waitingQuery.select(waitingBrand);

  const [unassignedRow, waitingRow] = await Promise.all([
    unassignedQuery.count({ total: '*' }).first(),
    waitingQuery.first(),
  ]);

  const bandsPayload = {};
  for (const band of bands) {
    const key = band.rating_band;
    bandsPayload[key === null ? '' : key] = Number(band.total);
  }

  const [recentFeedback, recentCases] = await Promise.all([
    attachFeedbackRelations(recentFeedbackRows),
    attachCaseRelations(recentCaseRows),
  ]);

  const payload = {
    role,
    scope: {
      organization_id: user.organization_id === null || user.organization_id === undefined ? null : Number(user.organization_id),
      branch_id: user.branch_id === null || user.branch_id === undefined ? null : Number(user.branch_id),
      organization_name: user.organization?.name ?? null,
      branch_name: user.branch?.name ?? null,
    },
    stats: {
      total_responses: Number(totalRow?.total ?? 0),
      average_score: avgRow?.average_score === null || avgRow?.average_score === undefined
        ? null
        : round(Number(avgRow.average_score), 2),
      flagged_count: Number(flaggedRow?.total ?? 0),
      open_cases: Number(openCasesRow?.total ?? 0),
      unassigned_cases: Number(unassignedRow?.total ?? 0),
      waiting_customers: Number(waitingRow?.guests ?? 0),
    },
    rating_bands: Object.keys(bandsPayload).length > 0 ? bandsPayload : [],
    recent_feedback: recentFeedback,
    recent_cases: recentCases,
  };

  if (owner) {
    payload.platform = await platformPayload();
  }

  const scopeOrganizationId = (() => {
    if (owner) return organizationParam || null;
    if (['admin', 'superadmin'].includes(role) && !user.branch_id) return Number(user.organization_id) || null;
    return null;
  })();

  if (owner && scopeOrganizationId) {
    payload.scope.organization_id = scopeOrganizationId;
    const organization = await db('organizations').where('id', scopeOrganizationId).select('name').first();
    payload.scope.organization_name = organization?.name ?? null;
  }

  if (scopeOrganizationId) {
    const branches = await branchComparison(scopeOrganizationId);
    payload.branch_comparison = branches;
    payload.case_resolution = await InsightsService.caseResolutionMetrics(scopeOrganizationId);
    payload.recommendations = await InsightsService.recommendations(scopeOrganizationId);
  }

  if (['superadmin', 'admin', 'staff'].includes(role) && user.organization_id) {
    payload.case_resolution = await InsightsService.caseResolutionMetrics(
      Number(user.organization_id),
      user.branch_id ? Number(user.branch_id) : null
    );

    if (['superadmin', 'admin'].includes(role)) {
      payload.recommendations = await InsightsService.recommendations(
        Number(user.organization_id),
        user.branch_id ? Number(user.branch_id) : null
      );
    }
  }

  payload.trend = await trend(submissionQuery);

  return res.json(payload);
}

async function attachFeedbackRelations(rows) {
  const branchIds = [...new Set(rows.map((row) => row.branch_id).filter((id) => id !== null))];
  const locationIds = [...new Set(rows.map((row) => row.location_id).filter((id) => id !== null))];

  const [branches, locations] = await Promise.all([
    branchIds.length ? db('branches').whereIn('id', branchIds).select('id', 'name') : Promise.resolve([]),
    locationIds.length ? db('locations').whereIn('id', locationIds).select('id', 'name') : Promise.resolve([]),
  ]);

  const branchMap = new Map(branches.map((row) => [Number(row.id), row]));
  const locationMap = new Map(locations.map((row) => [Number(row.id), row]));

  return rows.map((row) => ({
    ...serializeRow(row),
    branch: pick(branchMap.get(Number(row.branch_id)), ['id', 'name']),
    location: pick(locationMap.get(Number(row.location_id)), ['id', 'name']),
  }));
}

async function attachCaseRelations(rows) {
  const branchIds = [...new Set(rows.map((row) => row.branch_id).filter((id) => id !== null))];
  const submissionIds = [...new Set(rows.map((row) => row.submission_id).filter((id) => id !== null))];

  const [branches, submissions] = await Promise.all([
    branchIds.length ? db('branches').whereIn('id', branchIds).select('id', 'name') : Promise.resolve([]),
    submissionIds.length
      ? db('submissions').whereIn('id', submissionIds).select('id', 'overall_score', 'customer_name')
      : Promise.resolve([]),
  ]);

  const branchMap = new Map(branches.map((row) => [Number(row.id), row]));
  const submissionMap = new Map(submissions.map((row) => [Number(row.id), row]));

  return rows.map((row) => ({
    ...serializeRow(row),
    branch: pick(branchMap.get(Number(row.branch_id)), ['id', 'name']),
    submission: pick(submissionMap.get(Number(row.submission_id)), ['id', 'overall_score', 'customer_name']),
  }));
}

async function branchComparison(organizationId) {
  const [branches, responses, flagged] = await Promise.all([
    db('branches').where('organization_id', organizationId).orderBy('name').select('id', 'name', 'city', 'is_active'),
    db('submissions').where('organization_id', organizationId)
      .select('branch_id').count({ total: '*' }).avg({ average_score: 'overall_score' }).groupBy('branch_id'),
    db('submissions').where('organization_id', organizationId).where('is_flagged', true)
      .select('branch_id').count({ total: '*' }).groupBy('branch_id'),
  ]);

  const responseMap = new Map(responses.map((row) => [Number(row.branch_id), row]));
  const flaggedMap = new Map(flagged.map((row) => [Number(row.branch_id), Number(row.total)]));

  return branches.map((branch) => {
    const aggregate = responseMap.get(Number(branch.id));

    return {
      id: Number(branch.id),
      name: branch.name,
      city: branch.city,
      is_active: branch.is_active === true || branch.is_active === 1 || branch.is_active === '1',
      responses_count: Number(aggregate?.total ?? 0),
      flagged_count: flaggedMap.get(Number(branch.id)) ?? 0,
      average_score: round(Number(aggregate?.average_score ?? 0), 2),
    };
  });
}

async function platformPayload() {
  const [organizationsCount, activeCount, suspendedCount, usersCount, organizations] = await Promise.all([
    db('organizations').count({ total: '*' }).first(),
    db('organizations').where('status', 'active').count({ total: '*' }).first(),
    db('organizations').where('status', 'suspended').count({ total: '*' }).first(),
    db('users').whereNotNull('organization_id').count({ total: '*' }).first(),
    db('organizations')
      .orderBy('id', 'desc')
      .limit(8)
      .select('id', 'name', 'slug', 'status', 'plan_id', 'branch_limit', 'created_at'),
  ]);

  const ids = organizations.map((row) => row.id);
  const planIds = [...new Set(organizations.map((row) => row.plan_id).filter((id) => id !== null))];

  const [plans, branchCounts] = await Promise.all([
    planIds.length ? db('plans').whereIn('id', planIds).select('id', 'name') : Promise.resolve([]),
    ids.length ? db('branches').whereIn('organization_id', ids).select('organization_id').count({ total: '*' }).groupBy('organization_id') : Promise.resolve([]),
  ]);

  const planMap = new Map(plans.map((plan) => [Number(plan.id), plan]));
  const branchMap = new Map(branchCounts.map((row) => [Number(row.organization_id), Number(row.total)]));

  return {
    organizations_count: Number(organizationsCount?.total ?? 0),
    active_organizations: Number(activeCount?.total ?? 0),
    suspended_organizations: Number(suspendedCount?.total ?? 0),
    users_count: Number(usersCount?.total ?? 0),
    organizations: organizations.map((row) => ({
      ...serializeRow(row),
      plan: pick(planMap.get(Number(row.plan_id)), ['id', 'name']),
      branches_count: branchMap.get(Number(row.id)) ?? 0,
    })),
  };
}

async function trend(buildQuery) {
  const from = new Date();
  from.setUTCDate(from.getUTCDate() - 13);
  from.setUTCHours(0, 0, 0, 0);

  const rows = await buildQuery()
    .where('submitted_at', '>=', from)
    .select(
      db.raw('DATE(submitted_at) as day'),
      db.raw('COUNT(*) as responses'),
      db.raw('AVG(overall_score) as average_score')
    )
    .groupBy('day')
    .orderBy('day');

  return rows.map((row) => ({
    day: row.day,
    responses: Number(row.responses ?? 0),
    average_score: row.average_score === null || row.average_score === undefined
      ? null
      : round(Number(row.average_score), 2),
  }));
}

module.exports = { index };
