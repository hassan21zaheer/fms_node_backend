// Central row -> JSON casting that mirrors the Eloquent model casts.

const { toIso } = require('../support/dates');
const { toFixedString } = require('../support/numbers');
const json = require('../support/json');

const DATETIME = new Set([
  'created_at', 'updated_at', 'deleted_at', 'email_verified_at', 'last_login_at', 'last_used_at',
  'expires_at', 'last_scan_at', 'submitted_at', 'resolved_at', 'sent_at', 'scanned_at', 'read_at',
  'plan_expires_at', 'domain_verified_at',
]);

const BOOLEAN = new Set([
  'is_active', 'allow_anonymous', 'rtl_enabled', 'is_required', 'is_critical', 'follow_up_on_low',
  'is_hidden', 'is_required_override', 'follow_up_on_low_override', 'is_flagged', 'is_critical_snapshot',
  'flag_on_overall', 'flag_on_critical_question', 'flag_on_category', 'email_on_flagged',
  'whatsapp_enabled', 'weekly_summary_enabled', 'success',
]);

const DECIMAL = new Set([
  'price_monthly', 'weight', 'score_value', 'weight_override', 'overall_score', 'score_snapshot',
  'weight_snapshot', 'flag_threshold', 'critical_threshold', 'flag_category_threshold',
]);

const JSON_COLUMNS = new Set([
  'features', 'customer_fields', 'extra_fields', 'rating_bands', 'category_scores', 'flag_reasons',
  'customer_extra', 'notify_emails', 'data',
]);

const INTEGER = new Set([
  'branch_limit', 'location_limit', 'sort_order', 'sort_order_override', 'low_score_threshold',
  'low_score_threshold_override', 'scans_count', 'duplicate_window_minutes',
]);

const bool = (value) => value === true || value === 1 || value === '1';

function serializeRow(row, { omit = [] } = {}) {
  if (!row) return row;
  const out = {};

  for (const [key, value] of Object.entries(row)) {
    if (omit.includes(key)) continue;
    if (value === null || value === undefined) {
      out[key] = value === undefined ? null : value;
      continue;
    }

    if (DATETIME.has(key)) out[key] = toIso(value);
    else if (BOOLEAN.has(key)) out[key] = bool(value);
    else if (DECIMAL.has(key)) out[key] = toFixedString(value);
    else if (JSON_COLUMNS.has(key)) out[key] = json.decode(value, null);
    else if (INTEGER.has(key)) out[key] = Number(value);
    else out[key] = value;
  }

  return out;
}

function serializeRows(rows, options) {
  return rows.map((row) => serializeRow(row, options));
}

module.exports = { serializeRow, serializeRows };
