// MySQL runs with dateStrings:true, so timestamps arrive as 'YYYY-MM-DD HH:MM:SS'.
// Laravel serialises them as ISO-8601 UTC with six-digit microseconds.

const pad = (value, size = 2) => String(value).padStart(size, '0');

function toIso(value) {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) {
    const ms = Number.isNaN(value.getTime()) ? 0 : value.getTime();
    const d = new Date(ms);
    return (
      `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}` +
      `T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}.` +
      `${pad(d.getUTCMilliseconds(), 3)}000Z`
    );
  }

  const text = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return `${text}T00:00:00.000000Z`;

  const normalised = text.replace(' ', 'T').replace(/Z$/, '').replace(/(\.\d+)?$/, '');
  return `${normalised}.000000Z`;
}

function nowIso() {
  return toIso(new Date());
}

// '2026-11-18 00:00:00' or ISO -> '2026-11-18'
function dateOnly(value) {
  if (!value) return null;
  const text = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text.slice(0, 10);
  return toIso(value).slice(0, 10);
}

function parse(value) {
  if (!value) return null;
  if (value instanceof Date) return value;
  const text = String(value).trim().replace(' ', 'T');
  const normalised = /^\d{4}-\d{2}-\d{2}$/.test(text) ? `${text}T00:00:00Z` : `${text}Z`;
  const date = new Date(normalised);
  return Number.isNaN(date.getTime()) ? null : date;
}

function isPast(value) {
  const date = parse(value);
  return date !== null && date.getTime() < Date.now();
}

function addMonths(value, months) {
  const date = value instanceof Date ? new Date(value.getTime()) : parse(value) || new Date();
  date.setUTCMonth(date.getUTCMonth() + months);
  return date;
}

// Whole days between now and the given date, signed, like Carbon's diffInDays($date, false).
function diffInDays(value) {
  const date = parse(value);
  if (!date) return null;
  return Math.trunc((date.getTime() - Date.now()) / 86400000);
}

// Laravel's toFormattedDateString(): 'Nov 18, 2026'.
function formattedDate(value) {
  const date = parse(value);
  if (!date) return '';
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

module.exports = { toIso, nowIso, dateOnly, parse, isPast, addMonths, diffInDays, formattedDate };
