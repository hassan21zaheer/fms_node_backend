function decode(value, fallback = null) {
  if (value === null || value === undefined || value === '') return fallback;
  if (typeof value !== 'string') return value;
  try {
    const parsed = JSON.parse(value);
    return parsed === null ? fallback : parsed;
  } catch {
    return fallback;
  }
}

function encode(value) {
  if (value === null || value === undefined) return null;
  return JSON.stringify(value);
}

module.exports = { decode, encode };
