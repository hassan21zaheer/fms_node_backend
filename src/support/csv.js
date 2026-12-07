// Minimal stand-in for PHP's fputcsv(): quote fields containing the delimiter, quotes, newlines,
// tabs or spaces, doubling embedded quotes.

const BOM = '\uFEFF';

function field(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'boolean') return value ? '1' : '';
  const text = String(value);
  if (/[",\n\r\t ]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function build(headers, rows, { bom = true } = {}) {
  const lines = [headers, ...rows].map((row) => row.map(field).join(','));
  return (bom ? BOM : '') + `${lines.join('\n')}\n`;
}

/** '20261118-153012' like Carbon's format('Ymd-His'). */
function timestamp(date = new Date()) {
  const pad = (value) => String(value).padStart(2, '0');
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

// Laravel's toDateTimeString(): 'YYYY-MM-DD HH:MM:SS'.
function dateTimeString(value) {
  if (!value) return '';
  const text = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(text)) return text.slice(0, 19);
  if (/^\d{4}-\d{2}-\d{2}T/.test(text)) return text.slice(0, 19).replace('T', ' ');
  return text;
}

function send(res, filename, content, { contentType = 'text/csv; charset=UTF-8' } = {}) {
  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Disposition', `attachment; filename=${filename}`);
  return res.send(content);
}

module.exports = { build, send, timestamp, dateTimeString };
