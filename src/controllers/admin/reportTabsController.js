// Port of App\Http\Controllers\Api\Admin\ReportTabsController.
const db = require('../../db/knex');
const json = require('../../support/json');
const { userOf, isOwner, isBranchBound, optionalOrganizationId } = require('../../support/orgScope');
const { round } = require('../../support/numbers');
const { parse, dateOnly } = require('../../support/dates');
const insightsService = require('../../services/insightsService');
const scoringService = require('../../services/scoringService');

const DAY = 86400000;

const filled = (value) => value !== undefined && value !== null && value !== '';

const startOfDay = (date) => {
  const copy = new Date(date.getTime());
  copy.setUTCHours(0, 0, 0, 0);
  return copy;
};

const endOfDay = (date) => {
  const copy = new Date(date.getTime());
  copy.setUTCHours(23, 59, 59, 999);
  return copy;
};

function period(req) {
  const to = filled(req.query.to) ? endOfDay(parse(req.query.to) || new Date()) : endOfDay(new Date());
  let from = filled(req.query.from)
    ? startOfDay(parse(req.query.from) || new Date())
    : startOfDay(new Date(to.getTime() - 29 * DAY));

  if (from > to) {
    const nextFrom = startOfDay(to);
    const nextTo = endOfDay(from);
    from = nextFrom;
    return [from, nextTo];
  }

  return [from, to];
}

function periodPayload(from, to) {
  return { from: dateOnly(from), to: dateOnly(to), days: Math.floor((to.getTime() - from.getTime()) / DAY) + 1 };
}

function organizationId(req) {
  return optionalOrganizationId(req);
}

function branchScope(req) {
  if (isBranchBound(req)) return Number(userOf(req).branch_id);
  return filled(req.query.branch_id) && req.query.branch_id !== 'all' ? Number(req.query.branch_id) : null;
}

function submissionsQuery(req, from, to) {
  const orgId = organizationId(req);
  const branchId = branchScope(req);

  const query = db('submissions');
  if (orgId) query.where('submissions.organization_id', orgId);
  if (branchId) query.where('submissions.branch_id', branchId);
  if (filled(req.query.location_id)) query.where('submissions.location_id', Number(req.query.location_id));
  query.whereBetween('submissions.submitted_at', [from, to]);
  return query;
}

function scanCount(req, from, to) {
  const orgId = organizationId(req);
  const branchId = branchScope(req);

  const query = db('location_scans');
  if (orgId) query.where('organization_id', orgId);
  if (branchId) query.where('branch_id', branchId);
  if (filled(req.query.location_id)) query.where('location_id', Number(req.query.location_id));
  query.whereBetween('scanned_at', [from, to]);
  return query.count({ total: '*' }).first().then((row) => Number(row?.total ?? 0));
}

function casesQuery(req) {
  const orgId = organizationId(req);
  const branchId = branchScope(req);

  const query = db('feedback_cases');
  if (orgId) query.where('feedback_cases.organization_id', orgId);
  if (branchId) query.where('feedback_cases.branch_id', branchId);
  return query;
}

function visibleBranches(req) {
  const orgId = organizationId(req);
  const query = db('branches');
  if (orgId) query.where('organization_id', orgId);
  if (userOf(req).branch_id && !isOwner(req)) query.where('id', Number(userOf(req).branch_id));
  return query;
}

async function stats(query) {
  const row = await query
    .select(db.raw(
      'COUNT(*) as responses, AVG(submissions.overall_score) as average_score, ' +
      'SUM(CASE WHEN submissions.is_flagged = 1 THEN 1 ELSE 0 END) as flagged'
    ))
    .first();

  return {
    responses: Number(row?.responses ?? 0),
    average_score: row && row.average_score !== null && row.average_score !== undefined
      ? Math.round(Number(row.average_score))
      : null,
    flagged: Number(row?.flagged ?? 0),
  };
}

function compare(value, previous) {
  return {
    value,
    previous,
    change_percent: value !== null && value !== undefined && previous ? round(((value - previous) / previous) * 100, 1) : null,
  };
}

function responseRate(responses, scans) {
  return scans > 0 ? Math.min(100, round((responses / scans) * 100, 1)) : null;
}

async function categoryRows(req, from, to) {
  const ids = submissionsQuery(req, from, to).select('submissions.id');

  const rows = await db('submission_answers')
    .whereIn('submission_id', ids)
    .whereNotNull('score_snapshot')
    .whereNotNull('category_name_snapshot')
    .select(db.raw(
      'category_name_snapshot as category, ' +
      'SUM(score_snapshot * weight_snapshot) / NULLIF(SUM(weight_snapshot), 0) as average_score, ' +
      'COUNT(*) as answers, COUNT(DISTINCT submission_id) as responses, MIN(score_snapshot) as lowest'
    ))
    .groupBy('category_name_snapshot');

  return rows
    .filter((row) => row.average_score !== null && row.average_score !== undefined)
    .map((row) => ({
      category: row.category,
      average_score: Math.round(Number(row.average_score)),
      answers: Number(row.answers),
      responses: Number(row.responses),
      lowest: Math.round(Number(row.lowest)),
    }))
    .sort((a, b) => a.average_score - b.average_score);
}

async function filters(req, res) {
  const branches = await visibleBranches(req)
    .orderBy('name')
    .select('id', 'name', 'organization_id');

  return res.json({ branches });
}

async function overview(req, res) {
  const [from, to] = period(req);
  const days = Math.floor((to.getTime() - from.getTime()) / DAY) + 1;
  const previousTo = new Date(from.getTime() - 1000);
  const previousFrom = new Date(from.getTime() - days * DAY);

  const current = await stats(submissionsQuery(req, from, to));
  const previous = await stats(submissionsQuery(req, previousFrom, previousTo));
  const scans = await scanCount(req, from, to);
  const previousScans = await scanCount(req, previousFrom, previousTo);

  const casesInPeriod = casesQuery(req).whereBetween('feedback_cases.created_at', [from, to]);
  const resolved = await casesInPeriod.clone()
    .where('status', 'resolved')
    .whereNotNull('resolved_at')
    .select('created_at', 'resolved_at');

  const trendRows = await submissionsQuery(req, from, to)
    .select(db.raw('DATE(submissions.submitted_at) as day, COUNT(*) as responses, AVG(submissions.overall_score) as average_score'))
    .groupBy('day');

  const trend = new Map(trendRows.map((row) => [String(row.day), row]));

  const series = [];
  for (let index = 0; index < days; index += 1) {
    const day = new Date(from.getTime() + index * DAY);
    const key = dateOnly(day);
    const row = trend.get(key);
    series.push({
      day: key,
      responses: row ? Number(row.responses) : 0,
      average_score: row ? Math.round(Number(row.average_score)) : null,
    });
  }

  const bandRows = await submissionsQuery(req, from, to)
    .whereNotNull('submissions.rating_band')
    .select(db.raw('submissions.rating_band as band, COUNT(*) as total'))
    .groupBy('submissions.rating_band');

  const bandCounts = new Map(bandRows.map((row) => [row.band, Number(row.total)]));

  const orgId = organizationId(req);
  let configuredBands = scoringService.DEFAULT_BANDS;
  if (orgId) {
    const settings = await db('scoring_settings').where('organization_id', orgId).first();
    configuredBands = json.decode(settings?.rating_bands, scoringService.DEFAULT_BANDS) || scoringService.DEFAULT_BANDS;
  }

  const bandOrder = [...configuredBands].sort((a, b) => Number(b.min ?? 0) - Number(a.min ?? 0)).map((band) => band.label);
  const bands = bandOrder.map((label) => ({ label, count: bandCounts.get(label) ?? 0 }));
  for (const [label, count] of bandCounts) {
    if (!bandOrder.includes(label)) bands.push({ label, count });
  }

  const openCases = await casesQuery(req).whereIn('status', ['open', 'in_progress']).count({ total: '*' }).first();

  return res.json({
    period: { from: dateOnly(from), to: dateOnly(to), days },
    kpis: {
      responses: compare(current.responses, previous.responses),
      average_score: compare(current.average_score, previous.average_score),
      flagged: {
        ...compare(current.flagged, previous.flagged),
        rate_percent: current.responses > 0 ? round((current.flagged / current.responses) * 100, 1) : null,
      },
      scans: compare(scans, previousScans),
      response_rate_percent: responseRate(current.responses, scans),
      previous_response_rate_percent: responseRate(previous.responses, previousScans),
      open_cases: Number(openCases?.total ?? 0),
      resolved_cases: resolved.length,
      avg_resolution_hours: await insightsService.averageResolutionHours(resolved),
    },
    trend: series,
    bands,
    recommendations: orgId ? await insightsService.recommendations(orgId, branchScope(req)) : [],
  });
}

async function categories(req, res) {
  const [from, to] = period(req);
  const days = Math.floor((to.getTime() - from.getTime()) / DAY) + 1;

  const currentRows = await categoryRows(req, from, to);
  const previousFrom = new Date(from.getTime() - days * DAY);
  const previousTo = new Date(from.getTime() - 1000);
  const previousMap = new Map((await categoryRows(req, previousFrom, previousTo)).map((row) => [row.category, row]));

  const rows = currentRows.map((row) => {
    const previousRow = previousMap.get(row.category);
    return {
      ...row,
      previous_score: previousRow ? previousRow.average_score : null,
      change: previousRow ? row.average_score - previousRow.average_score : null,
    };
  });

  const ids = submissionsQuery(req, from, to).select('submissions.id');
  const questions = await db('submission_answers')
    .whereIn('submission_id', ids)
    .whereNotNull('score_snapshot')
    .select(db.raw(
      'question_text_snapshot as question, category_name_snapshot as category, ' +
      'AVG(score_snapshot) as average_score, COUNT(*) as answers'
    ))
    .groupBy('question_text_snapshot', 'category_name_snapshot')
    .orderBy('average_score')
    .limit(15);

  return res.json({
    period: { from: dateOnly(from), to: dateOnly(to), days },
    categories: rows,
    questions: questions.map((row) => ({
      question: row.question,
      category: row.category,
      average_score: Math.round(Number(row.average_score)),
      answers: Number(row.answers),
    })),
  });
}

async function branches(req, res) {
  const [from, to] = period(req);

  const statsRows = await submissionsQuery(req, from, to)
    .select(db.raw(
      'submissions.branch_id, COUNT(*) as responses, AVG(submissions.overall_score) as average_score, ' +
      'SUM(CASE WHEN submissions.is_flagged = 1 THEN 1 ELSE 0 END) as flagged'
    ))
    .groupBy('submissions.branch_id');
  const statsMap = new Map(statsRows.map((row) => [Number(row.branch_id), row]));

  const cases = await casesQuery(req).select('branch_id', 'status', 'created_at', 'resolved_at').orderBy('id');

  const branchQuery = visibleBranches(req);
  if (filled(req.query.branch_id) && req.query.branch_id !== 'all') branchQuery.where('id', Number(req.query.branch_id));
  const branchRows = await branchQuery.orderBy('name');

  const organizationIds = [...new Set(branchRows.map((branch) => branch.organization_id))];
  const organizations = organizationIds.length
    ? await db('organizations').whereIn('id', organizationIds).select('id', 'name')
    : [];
  const organizationMap = new Map(organizations.map((organization) => [Number(organization.id), organization.name]));

  const rows = branchRows.map((branch) => {
    const stat = statsMap.get(Number(branch.id));
    const branchCases = cases.filter((row) => Number(row.branch_id) === Number(branch.id));
    const resolved = branchCases.filter((row) => {
      if (row.status !== 'resolved' || row.resolved_at === null) return false;
      const resolvedAt = parse(row.resolved_at);
      return resolvedAt !== null && resolvedAt >= from && resolvedAt <= to;
    });
    const responses = stat ? Number(stat.responses) : 0;
    const flagged = stat ? Number(stat.flagged) : 0;

    return {
      id: branch.id,
      name: branch.name,
      city: branch.city,
      organization_name: organizationMap.get(Number(branch.organization_id)) ?? null,
      is_active: Boolean(branch.is_active),
      responses,
      average_score: stat ? Math.round(Number(stat.average_score)) : null,
      flagged,
      flag_rate_percent: responses > 0 ? round((flagged / responses) * 100, 1) : null,
      open_cases: branchCases.filter((row) => ['open', 'in_progress'].includes(row.status)).length,
      resolved_cases: resolved.length,
      avg_resolution_hours: insightsService.averageResolutionHours(resolved),
    };
  });

  rows.sort((a, b) => (b.average_score ?? -1) - (a.average_score ?? -1));

  return res.json({ period: periodPayload(from, to), branches: rows });
}

async function locations(req, res) {
  const [from, to] = period(req);

  const statsRows = await submissionsQuery(req, from, to)
    .select(db.raw(
      'submissions.location_id, COUNT(*) as responses, AVG(submissions.overall_score) as average_score, ' +
      'SUM(CASE WHEN submissions.is_flagged = 1 THEN 1 ELSE 0 END) as flagged, ' +
      'MAX(submissions.submitted_at) as last_feedback_at'
    ))
    .groupBy('submissions.location_id');
  const statsMap = new Map(statsRows.map((row) => [Number(row.location_id), row]));

  const orgId = organizationId(req);
  const branchId = branchScope(req);

  const locationQuery = db('locations');
  if (orgId) locationQuery.where('organization_id', orgId);
  if (branchId) locationQuery.where('branch_id', branchId);
  if (filled(req.query.location_id)) locationQuery.where('id', Number(req.query.location_id));
  const locationRows = await locationQuery.orderBy('name');

  const branchIds = [...new Set(locationRows.map((location) => location.branch_id))];
  const branchRows = branchIds.length
    ? await db('branches').whereIn('id', branchIds).select('id', 'name')
    : [];
  const branchMap = new Map(branchRows.map((branch) => [Number(branch.id), branch.name]));

  const rows = locationRows.map((location) => {
    const stat = statsMap.get(Number(location.id));
    const responses = stat ? Number(stat.responses) : 0;
    const flagged = stat ? Number(stat.flagged) : 0;

    return {
      id: location.id,
      name: location.name,
      type: location.type,
      branch_name: branchMap.get(Number(location.branch_id)) ?? null,
      is_active: Boolean(location.is_active),
      responses,
      average_score: stat ? Math.round(Number(stat.average_score)) : null,
      flagged,
      flag_rate_percent: responses > 0 ? round((flagged / responses) * 100, 1) : null,
      last_feedback_at: stat?.last_feedback_at ?? null,
    };
  });

  rows.sort((a, b) => b.responses - a.responses);

  return res.json({ period: periodPayload(from, to), locations: rows });
}

async function casesSummary(req, res) {
  const [from, to] = period(req);

  const inPeriod = await casesQuery(req).whereBetween('feedback_cases.created_at', [from, to]);
  const resolved = inPeriod.filter((row) => row.status === 'resolved' && row.resolved_at !== null && row.resolved_at !== undefined);

  const unresolved = await casesQuery(req)
    .whereIn('status', ['open', 'in_progress'])
    .select('created_at');
  const now = Date.now();
  const ages = unresolved.map((row) => {
    const created = parse(row.created_at);
    return created ? Math.abs(Math.trunc((now - created.getTime()) / DAY)) : 0;
  });

  const countWhere = (predicate) => ages.filter(predicate).length;
  const aging = [
    { label: 'Under 1 day', count: countWhere((days) => days < 1) },
    { label: '1 to 3 days', count: countWhere((days) => days >= 1 && days < 3) },
    { label: '3 to 7 days', count: countWhere((days) => days >= 3 && days < 7) },
    { label: 'Over 7 days', count: countWhere((days) => days >= 7) },
  ];

  const branchIds = [...new Set(inPeriod.map((row) => Number(row.branch_id)))];
  const branchRows = branchIds.length
    ? await db('branches').whereIn('id', branchIds).select('id', 'name')
    : [];
  const branchMap = new Map(branchRows.map((branch) => [Number(branch.id), branch.name]));

  const grouped = new Map();
  for (const row of inPeriod) {
    const id = Number(row.branch_id);
    if (!grouped.has(id)) grouped.set(id, []);
    grouped.get(id).push(row);
  }

  const byBranch = [];
  for (const [id, group] of grouped) {
    const done = group.filter((row) => row.status === 'resolved' && row.resolved_at !== null && row.resolved_at !== undefined);
    byBranch.push({
      branch_id: id,
      name: branchMap.get(id) ?? 'Unknown',
      total: group.length,
      open: group.filter((row) => row.status === 'open').length,
      in_progress: group.filter((row) => row.status === 'in_progress').length,
      resolved: group.filter((row) => row.status === 'resolved').length,
      avg_resolution_hours: await insightsService.averageResolutionHours(done),
    });
  }
  byBranch.sort((a, b) => b.total - a.total);

  const total = inPeriod.length;
  const resolvedCount = resolved.length;

  return res.json({
    period: periodPayload(from, to),
    total,
    by_status: {
      open: inPeriod.filter((row) => row.status === 'open').length,
      in_progress: inPeriod.filter((row) => row.status === 'in_progress').length,
      resolved: inPeriod.filter((row) => row.status === 'resolved').length,
    },
    by_priority: {
      urgent: inPeriod.filter((row) => row.priority === 'urgent').length,
      high: inPeriod.filter((row) => row.priority === 'high').length,
      medium: inPeriod.filter((row) => row.priority === 'medium').length,
    },
    avg_resolution_hours: await insightsService.averageResolutionHours(resolved),
    resolution_rate_percent: total > 0 ? round((resolvedCount / total) * 100, 1) : null,
    unresolved_now: unresolved.length,
    oldest_unresolved_days: ages.length ? Math.max(...ages) : null,
    aging,
    by_branch: byBranch,
  });
}

module.exports = { filters, overview, categories, branches, locations, casesSummary };
