const crypto = require('crypto');

// Port of Laravel's Str::slug() defaults.
function slugify(value, fallback = 'item') {
  const text = String(value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

  return text || fallback;
}

function randomSuffix(length = 4) {
  return crypto.randomBytes(8).toString('hex').slice(0, length).toLowerCase();
}

module.exports = { slugify, randomSuffix };
