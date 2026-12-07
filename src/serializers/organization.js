const { serializeRow } = require('./entity');

function organizationPayload(row, { plan, planLoaded = false } = {}) {
  if (!row) return null;
  const out = serializeRow(row);
  if (planLoaded) out.plan = plan ? serializeRow(plan) : null;
  return out;
}

function planPayload(row) {
  return row ? serializeRow(row) : null;
}

module.exports = { organizationPayload, planPayload };
