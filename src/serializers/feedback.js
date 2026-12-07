const { serializeRow } = require('./entity');

const USER_OMIT = ['password', 'remember_token'];

function userPayload(row, { columns = null, omitPassword = true } = {}) {
  if (!row) return null;
  const source = columns ? Object.fromEntries(columns.map((column) => [column, row[column]])) : row;
  return serializeRow(source, omitPassword ? { omit: USER_OMIT } : {});
}

function relation(row, transform) {
  if (row === undefined) return undefined;
  return row ? transform(row) : null;
}

function answerPayload(row) {
  return serializeRow(row);
}

function notePayload(row) {
  const { user, ...rest } = row;
  const payload = serializeRow(rest);
  if (user !== undefined) payload.user = userPayload(user, { columns: ['id', 'name'] });
  return payload;
}

function feedbackCasePayload(row, { notes = false } = {}) {
  if (!row) return null;
  const { notes: noteRows, assignee, submission, branch, ...rest } = row;
  const payload = serializeRow(rest);

  if (assignee !== undefined) payload.assignee = userPayload(assignee, { columns: ['id', 'name'] });
  if (branch !== undefined) payload.branch = branch ? serializeRow(branch) : null;
  if (submission !== undefined) payload.submission = submission ? submissionPayload(submission) : null;
  if (notes || Array.isArray(noteRows)) payload.notes = (noteRows || []).map(notePayload);

  return payload;
}

function submissionPayload(row) {
  if (!row) return null;
  const { answers, branch, location, customer, feedback_case, feedbackCase, ...rest } = row;
  const payload = serializeRow(rest);

  if (Array.isArray(answers)) payload.answers = answers.map(answerPayload);
  if (branch !== undefined) payload.branch = branch ? serializeRow(branch) : null;
  if (location !== undefined) payload.location = location ? serializeRow(location) : null;
  if (customer !== undefined) payload.customer = customer ? serializeRow(customer) : null;

  const relatedCase = feedback_case !== undefined ? feedback_case : feedbackCase;
  if (relatedCase !== undefined) payload.feedback_case = feedbackCasePayload(relatedCase);

  return payload;
}

function caseRow(row) {
  if (!row) return null;
  const { submission, assignee, branch, notes, ...rest } = row;
  const payload = serializeRow(rest);

  if (assignee !== undefined) payload.assignee = userPayload(assignee, { columns: ['id', 'name'] });
  if (branch !== undefined) payload.branch = branch ? serializeRow(branch) : null;
  if (notes !== undefined) payload.notes = (notes || []).map(notePayload);
  if (submission !== undefined) payload.submission = submission ? submissionPayload(submission) : null;

  return payload;
}

module.exports = {
  userPayload,
  answerPayload,
  notePayload,
  feedbackCasePayload,
  submissionPayload,
  caseRow,
};
