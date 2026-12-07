const crypto = require('crypto');
const db = require('../db/knex');

const TYPE_CASE_ASSIGNED = 'App\\Notifications\\CaseAssignedAlert';
const TYPE_FLAGGED = 'App\\Notifications\\FlaggedFeedbackAlert';

async function insertFor(userId, type, payload) {
  const now = new Date();
  await db('notifications').insert({
    id: crypto.randomUUID(),
    type,
    user_id: userId,
    data: JSON.stringify(payload),
    created_at: now,
    updated_at: now,
  });
}

async function notifyCaseAssigned(userId, feedbackCase, assignedBy) {
  await insertFor(userId, TYPE_CASE_ASSIGNED, {
    kind: 'case_assigned',
    title: 'A case was assigned to you',
    body: `${assignedBy} assigned you CASE-${feedbackCase.id} (${feedbackCase.priority} priority).`,
    page: 'cases',
    case_id: feedbackCase.id,
  });
}

async function notifyFlaggedTeam(users, submission, branchName) {
  const score = submission.overall_score;
  const reasons = Array.isArray(submission.flag_reasons) ? submission.flag_reasons : [];
  const body = `${submission.customer_name || 'A guest'} scored ${
    score !== null && score !== undefined ? `${Math.round(Number(score))}%` : 'low'
  }. ${reasons.join(', ')}`.trim();

  const payload = {
    kind: 'flagged_feedback',
    title: `Flagged feedback${branchName ? ` at ${branchName}` : ''}`,
    body,
    page: 'feedback',
    submission_id: submission.id,
  };

  for (const user of users) {
    await insertFor(user.id, TYPE_FLAGGED, payload);
  }
}

/**
 * Active members of the organization who can handle cases, optionally narrowed to a branch.
 */
async function caseManagers(organizationId, branchId) {
  const roleNames = (await db('permissions')
    .join('role_has_permissions', 'role_has_permissions.permission_id', 'permissions.id')
    .where('permissions.name', 'manage cases')
    .pluck('role_has_permissions.role_id')).map((role) => role);

  const roles = await db('roles').whereIn('id', roleNames).pluck('name');
  if (roles.length === 0) return [];

  return db('users')
    .where('organization_id', organizationId)
    .where('is_active', true)
    .whereIn('role', roles)
    .where((builder) => builder.whereNull('branch_id').orWhere('branch_id', branchId));
}

module.exports = { notifyCaseAssigned, notifyFlaggedTeam, caseManagers, insertFor };
