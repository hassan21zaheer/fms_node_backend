const { serializeRow } = require('./entity');

function optionPayload(row) {
  return serializeRow(row);
}

function categoryPayload(row) {
  return serializeRow(row);
}

function questionPayload(row, { includeCategory = false } = {}) {
  const { options, category, ...rest } = row;
  const payload = serializeRow(rest);

  if (includeCategory) payload.category = category ? serializeRow(category) : null;
  if (Array.isArray(options)) payload.options = options.map(optionPayload);

  return payload;
}

function locationPayload(row) {
  const { branch, organization, ...rest } = row;
  const payload = serializeRow(rest);

  if (branch !== undefined) payload.branch = branch ? serializeRow(branch) : null;
  if (organization !== undefined) payload.organization = organization ? serializeRow(organization) : null;

  return payload;
}

function formPayload(row, { categories, questions, locations } = {}) {
  const { categories: _categories, questions: _questions, locations: _locations, ...rest } = row;
  const payload = serializeRow(rest);

  if (Array.isArray(categories) || Array.isArray(_categories)) {
    payload.categories = (categories || _categories).map(categoryPayload);
  }
  if (Array.isArray(questions) || Array.isArray(_questions)) {
    payload.questions = (questions || _questions).map((question) => questionPayload(question));
  }
  if (Array.isArray(locations) || Array.isArray(_locations)) {
    payload.locations = (locations || _locations).map(locationPayload);
  }

  if (Object.prototype.hasOwnProperty.call(payload, 'questions_count')) {
    payload.questions_count = Number(payload.questions_count || 0);
  }
  if (Object.prototype.hasOwnProperty.call(payload, 'locations_count')) {
    payload.locations_count = Number(payload.locations_count || 0);
  }

  return payload;
}

module.exports = { formPayload, questionPayload, categoryPayload, locationPayload, optionPayload };
