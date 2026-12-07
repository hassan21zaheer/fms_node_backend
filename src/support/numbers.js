// Laravel casts decimal columns to fixed 2-decimal strings in JSON output.

const toFixedString = (value, places = 2) => {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  if (Number.isNaN(number)) return null;
  return number.toFixed(places);
};

const toNumber = (value, fallback = 0) => {
  if (value === null || value === undefined || value === '') return fallback;
  const number = Number(value);
  return Number.isNaN(number) ? fallback : number;
};

const round = (value, places = 2) => {
  const factor = 10 ** places;
  return Math.round((Number(value) + Number.EPSILON) * factor) / factor;
};

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

module.exports = { toFixedString, toNumber, round, clamp };
