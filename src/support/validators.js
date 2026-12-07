const { ValidationError } = require('../middleware/errors');
const db = require('../db/knex');

const REQUIRED_RULES = new Set(['required', 'required_with', 'required_without', 'required_if', 'required_unless']);

const attribute = (field) => {
  const [head, ...rest] = String(field).split('.');
  return [head.replace(/_/g, ' '), ...rest].join('.');
};

const has = (value) => {
  if (value === undefined || value === null) return false;
  if (typeof value === 'string') return value.trim() !== '';
  if (Array.isArray(value)) return value.length > 0;
  return true;
};

const isNumeric = (value) => value !== '' && value !== null && value !== undefined && !Number.isNaN(Number(value));

// Laravel's `array` rule also accepts associative arrays, which arrive here as plain objects.
const isArrayLike = (value) =>
  Array.isArray(value) || (value !== null && typeof value === 'object' && !(value instanceof Date));

const lengthOf = (value) => {
  if (Array.isArray(value)) return value.length;
  if (value !== null && typeof value === 'object' && !(value instanceof Date)) return Object.keys(value).length;
  return null;
};

const getPath = (source, path) =>
  String(path)
    .split('.')
    .reduce((current, segment) => (current === undefined || current === null ? undefined : current[segment]), source);

const hasPath = (source, path) => {
  let current = source;
  for (const segment of String(path).split('.')) {
    if (current === undefined || current === null || typeof current !== 'object') return false;
    if (!Object.prototype.hasOwnProperty.call(current, segment)) return false;
    current = current[segment];
  }
  return true;
};

const clone = (value) => {
  if (Array.isArray(value)) return value.map(clone);
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clone(item)]));
  }
  return value;
};

const setPath = (target, path, value) => {
  const segments = String(path).split('.');
  let current = target;
  segments.forEach((segment, index) => {
    if (index === segments.length - 1) {
      current[segment] = value;
      return;
    }
    if (current[segment] === undefined || current[segment] === null || typeof current[segment] !== 'object') {
      current[segment] = /^\d+$/.test(segments[index + 1]) ? [] : {};
    }
    current = current[segment];
  });
};

/**
 * Turn a wildcard rule key such as `questions.*.options.*.label` into the concrete paths present in
 * the input, keeping the wildcard values so dependent rules (`required_with:questions.*.options`) work.
 *
 * @returns {Array<{path: string, wildcards: string[]}>}
 */
function expandKey(ruleKey, input) {
  const segments = String(ruleKey).split('.');
  const results = [];

  const walk = (current, index, path, wildcards) => {
    if (index === segments.length) {
      results.push({ path: path.join('.'), wildcards });
      return;
    }

    const segment = segments[index];
    if (segment === '*') {
      if (Array.isArray(current)) {
        current.forEach((_item, position) =>
          walk(current[position], index + 1, [...path, String(position)], [...wildcards, String(position)])
        );
      } else if (current && typeof current === 'object') {
        Object.keys(current).forEach((key) => walk(current[key], index + 1, [...path, key], [...wildcards, key]));
      }
      return;
    }

    const next = current === undefined || current === null ? undefined : current[segment];
    walk(next, index + 1, [...path, segment], wildcards);
  };

  walk(input, 0, [], []);
  return results;
}

function substituteWildcards(pattern, wildcards) {
  let position = 0;
  return String(pattern)
    .split('.')
    .map((segment) => (segment === '*' ? wildcards[position++] ?? '*' : segment))
    .join('.');
}

function parseRule(raw) {
  const [name, ...rest] = String(raw).split(':');
  const parameter = rest.join(':');
  // A regex parameter may itself contain commas (e.g. `{5,40}`), so it is never split.
  if (name === 'regex' || name === 'not_regex') {
    return { name, params: parameter === '' ? [] : [parameter] };
  }
  return { name, params: parameter === '' ? [] : parameter.split(',') };
}

async function passes(rule, value, field, data, numericField = false, wildcards = []) {
  const words = attribute(field);

  switch (rule.name) {
    case 'required':
      return has(value) || `The ${words} field is required.`;
    case 'required_with': {
      const dependency = substituteWildcards(rule.params[0], wildcards);
      return has(getPath(data, dependency)) || `The ${words} field is required when ${attribute(dependency)} is present.`;
    }
    case 'required_without': {
      const dependency = substituteWildcards(rule.params[0], wildcards);
      return !has(getPath(data, dependency)) || `The ${words} field is required when ${attribute(dependency)} is not present.`;
    }
    case 'required_if': {
      const [dependency, expected] = rule.params;
      const matches = String(getPath(data, substituteWildcards(dependency, wildcards))) === String(expected);
      return !matches || has(value) || `The ${words} field is required when ${attribute(dependency)} is ${expected}.`;
    }
    case 'string':
      return typeof value === 'string' || `The ${words} field must be a string.`;
    case 'integer':
      return /^-?\d+$/.test(String(value)) || `The ${words} field must be an integer.`;
    case 'numeric':
      return isNumeric(value) || `The ${words} field must be a number.`;
    case 'boolean':
      return [true, false, 0, 1, '0', '1'].includes(value) || `The ${words} field must be true or false.`;
    case 'array':
      return isArrayLike(value) || `The ${words} field must be an array.`;
    case 'email':
      return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value)) || `The ${words} field must be a valid email address.`;
    case 'url':
      try {
        // eslint-disable-next-line no-new
        new URL(String(value));
        return true;
      } catch {
        return `The ${words} field must be a valid URL.`;
      }
    case 'date':
      return !Number.isNaN(Date.parse(String(value))) || `The ${words} field must be a valid date.`;
    case 'confirmed':
      return String(value) === String(data[`${field}_confirmation`] ?? '') || `The ${words} confirmation does not match.`;
    case 'same': {
      const other = rule.params[0];
      return String(value) === String(getPath(data, other) ?? '') || `The ${words} and ${attribute(other)} must match.`;
    }
    case 'in':
      return rule.params.includes(String(value)) || `The selected ${words} is invalid.`;
    case 'not_in':
      return !rule.params.includes(String(value)) || `The selected ${words} is invalid.`;
    case 'alpha_dash':
      return /^[a-zA-Z0-9_-]+$/.test(String(value)) || `The ${words} field may only contain letters, numbers, dashes and underscores.`;
    case 'regex':
      try {
        return new RegExp(rule.params[0]).test(String(value)) || `The ${words} field format is invalid.`;
      } catch {
        return true;
      }
    case 'digits':
      return new RegExp(`^\\d{${Number(rule.params[0])}}$`).test(String(value)) || `The ${words} field must be ${rule.params[0]} digits.`;
    case 'min':
    case 'max':
    case 'size': {
      const limit = Number(rule.params[0]);
      let length;
      const counted = lengthOf(value);
      if (counted !== null) length = counted;
      else if (numericField || typeof value === 'number') length = Number(value);
      else if (typeof value === 'string') length = value.length;
      else length = 0;

      if (rule.name === 'min' && length < limit) {
        return typeof value === 'string' ? `The ${words} field must be at least ${limit} characters.` : `The ${words} field must be at least ${limit}.`;
      }
      if (rule.name === 'max' && length > limit) {
        return typeof value === 'string' ? `The ${words} field may not be greater than ${limit} characters.` : `The ${words} field may not be greater than ${limit}.`;
      }
      if (rule.name === 'size' && length !== limit) return `The ${words} field must be ${limit} in size.`;
      return true;
    }
    case 'between': {
      const [low, high] = rule.params.map(Number);
      let number;
      const counted = lengthOf(value);
      if (counted !== null) number = counted;
      else if (numericField || typeof value === 'number') number = Number(value);
      else number = String(value).length;
      return (number >= low && number <= high) || `The ${words} field must be between ${low} and ${high}.`;
    }
    case 'exists': {
      const [table, column = 'id'] = rule.params;
      const row = await db(table).where(column, value).first();
      return row ? true : `The selected ${words} is invalid.`;
    }
    case 'unique': {
      const [table, column = 'id', ignoreId, idColumn = 'id'] = rule.params;
      const query = db(table).where(column, value);
      if (ignoreId !== undefined && ignoreId !== '' && ignoreId !== 'null') query.whereNot(idColumn, ignoreId);
      const row = await query.first();
      return row ? `The ${words} has already been taken.` : true;
    }
    case 'nullable':
    case 'sometimes':
    case 'present':
      return true;
    default:
      return true;
  }
}

/**
 * Laravel-style validation over a plain object. Throws ValidationError (422 + errors map).
 *
 * Wildcard keys (`questions.*.options.*.label`) are expanded against the supplied input, so every
 * concrete value is validated and errors report their numeric path (`questions.0.text`). The returned
 * object keeps the top-level keys that carry rules; nested arrays are copied as supplied because the
 * controllers read them directly.
 */
async function validate(data, rules, messages = {}) {
  const input = data && typeof data === 'object' ? data : {};
  const errors = {};
  const output = {};

  for (const ruleKey of Object.keys(rules)) {
    const top = String(ruleKey).split('.')[0];
    if (Object.prototype.hasOwnProperty.call(input, top) && !Object.prototype.hasOwnProperty.call(output, top)) {
      output[top] = clone(input[top]);
    }
  }

  const addError = (path, ruleKey, rule, message) => {
    const custom =
      messages[path] ||
      messages[`${path}.${rule.name}`] ||
      messages[ruleKey] ||
      messages[`${ruleKey}.${rule.name}`];
    errors[path] = errors[path] || [];
    errors[path].push(custom || message);
  };

  for (const [ruleKey, fieldRules] of Object.entries(rules)) {
    const list = Array.isArray(fieldRules) ? fieldRules : [fieldRules];
    const parsed = list.map(parseRule);
    const names = parsed.map((rule) => rule.name);
    const wildcardKey = ruleKey.includes('*');
    const expansions = wildcardKey ? expandKey(ruleKey, input) : [{ path: ruleKey, wildcards: [] }];

    for (const { path, wildcards } of expansions) {
      const present = hasPath(input, path);
      const value = getPath(input, path);

      if (!present && names.includes('sometimes')) continue;

      if (!present) {
        const requiredRule = parsed.find((rule) => REQUIRED_RULES.has(rule.name));
        if (!requiredRule) continue;

        const result = await passes(requiredRule, undefined, path, input, false, wildcards);
        if (result !== true) addError(path, ruleKey, requiredRule, result);
        continue;
      }

      if (names.includes('nullable') && !has(value)) {
        setPath(output, path, null);
        continue;
      }

      const numericField = names.includes('integer') || names.includes('numeric');
      let failed = false;

      for (const rule of parsed) {
        if (['nullable', 'sometimes', 'present'].includes(rule.name)) continue;

        const result = await passes(rule, value, path, input, numericField, wildcards);
        if (result !== true) {
          addError(path, ruleKey, rule, result);
          failed = true;
          break;
        }
      }

      if (!failed && (wildcardKey || path.includes('.'))) {
        setPath(output, path, clone(value));
      }
    }
  }

  if (Object.keys(errors).length > 0) {
    const first = Object.values(errors)[0];
    throw new ValidationError(errors, Array.isArray(first) ? first[0] : String(first));
  }

  return output;
}

module.exports = { validate, has, hasPath, getPath };
