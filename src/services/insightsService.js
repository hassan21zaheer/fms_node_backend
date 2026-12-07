const db = require('../db/knex');
const { round } = require('../support/numbers');

async function caseResolutionMetrics(organizationId, branchId = null) {
  const base = () => {
    const query = db('feedback_cases').where('organization_id', organizationId);
    if (branchId) query.where('branch_id', branchId);
    return query;
  };

  const resolved = () => base().where('status', 'resolved').whereNotNull('resolved_at');

  const [rows, openCount, resolvedCount, totalRow] = await Promise.all([
    resolved().select('created_at', 'resolved_at'),
    base().whereIn('status', ['open', 'in_progress']).count({ total: '*' }).first(),
    resolved().count({ total: '*' }).first(),
    base().count({ total: '*' }).first(),
  ]);

  const total = Number(totalRow?.total ?? 0);
  const resolvedTotal = Number(resolvedCount?.total ?? 0);

  return {
    total_cases: total,
    open_cases: Number(openCount?.total ?? 0),
    resolved_cases: resolvedTotal,
    avg_resolution_hours: averageResolutionHours(rows),
    resolution_rate: total > 0 ? round((resolvedTotal / total) * 100, 2) : null,
  };
}

/** Average hours from opening to resolving, worked out in JS so it behaves the same on every database. */
function averageResolutionHours(cases) {
  const minutes = [];
  for (const row of cases) {
    if (row.resolved_at === null || row.resolved_at === undefined) continue;
    const created = toDate(row.created_at);
    const resolved = toDate(row.resolved_at);
    if (!created || !resolved) continue;
    minutes.push(Math.abs(resolved.getTime() - created.getTime()) / 60000);
  }

  if (minutes.length === 0) return null;
  return round(minutes.reduce((sum, value) => sum + value, 0) / minutes.length / 60, 1);
}

function toDate(value) {
  if (!value) return null;
  if (value instanceof Date) return value;
  const text = String(value).trim().replace(' ', 'T');
  const date = new Date(`${text}Z`);
  return Number.isNaN(date.getTime()) ? null : date;
}

async function categoryAverages(organizationId, branchId, from, to) {
  const submissionQuery = db('submissions')
    .where('organization_id', organizationId)
    .whereBetween('submitted_at', [from, to]);
  if (branchId) submissionQuery.where('branch_id', branchId);

  const rows = await db('submission_answers')
    .whereIn('submission_id', submissionQuery.select('id'))
    .whereNotNull('score_snapshot')
    .whereNotNull('category_name_snapshot')
    .select('category_name_snapshot')
    .avg({ average_score: 'score_snapshot' })
    .groupBy('category_name_snapshot');

  const averages = {};
  for (const row of rows) {
    averages[row.category_name_snapshot] = round(Number(row.average_score ?? 0), 2);
  }
  return averages;
}

async function recommendations(organizationId, branchId = null) {
  const now = new Date();
  const day = 86400000;
  const currentFrom = new Date(now.getTime() - 30 * day);
  currentFrom.setUTCHours(0, 0, 0, 0);
  const previousFrom = new Date(now.getTime() - 60 * day);
  previousFrom.setUTCHours(0, 0, 0, 0);
  const previousTo = new Date(now.getTime() - 30 * day);

  const [current, previous] = await Promise.all([
    categoryAverages(organizationId, branchId, currentFrom, now),
    categoryAverages(organizationId, branchId, previousFrom, previousTo),
  ]);

  const recs = [];
  for (const [category, score] of Object.entries(current)) {
    if (category === '' || category === null) continue;

    const prev = previous[category] === undefined ? null : previous[category];

    if (prev === null || prev <= 0) {
      if (score < 60) {
        recs.push({
          type: 'low_score',
          category,
          message: `${category} is scoring low at ${score}.`,
          current_score: score,
          previous_score: prev,
          change_percent: null,
        });
      }
      continue;
    }

    const change = round(((score - prev) / prev) * 100, 1);
    if (change <= -10) {
      recs.push({
        type: 'drop',
        category,
        message: `${category} dropped ${change}% over the last 30 days.`,
        current_score: score,
        previous_score: prev,
        change_percent: change,
      });
    } else if (change >= 10) {
      recs.push({
        type: 'improvement',
        category,
        message: `${category} improved ${change}% over the last 30 days.`,
        current_score: score,
        previous_score: prev,
        change_percent: change,
      });
    }
  }

  recs.sort((a, b) => (a.change_percent ?? 0) - (b.change_percent ?? 0));
  return recs;
}

module.exports = { caseResolutionMetrics, averageResolutionHours, recommendations };
