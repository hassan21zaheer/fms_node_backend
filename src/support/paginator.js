const config = require('../config');

function pageParams(req, { perPage = 15 } = {}) {
  const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
  const requested = Number.parseInt(req.query.per_page, 10) || perPage;
  return { page, perPage: Math.min(1000, Math.max(1, requested)) };
}

function buildQueryString(query = {}, page) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue;
    params.append(key, String(value));
  }
  params.set('page', String(page));
  return params.toString();
}

async function totalOf(builder, countBuilder) {
  if (countBuilder) {
    const row = await countBuilder();
    return Number(row?.total ?? row ?? 0);
  }
  const row = await builder.clone().clearSelect().clearOrder().count({ total: '*' }).first();
  return Number(row?.total ?? 0);
}

/**
 * Laravel-shaped paginator. `builder` is a knex query builder; `map` transforms each row.
 */
async function paginate(builder, { page = 1, perPage = 15, path = '', query = {}, map, countBuilder } = {}) {
  const total = await totalOf(builder, countBuilder);
  const rows = total === 0 ? [] : await builder.limit(perPage).offset((page - 1) * perPage);
  const data = map ? rows.map(map) : rows;

  const lastPage = Math.max(1, Math.ceil(total / perPage));
  const base = `${config.appUrl}/api/v1${path}`;
  const url = (target) => `${base}?${buildQueryString(query, target)}`;

  const links = [{ url: page > 1 ? url(page - 1) : null, label: '&laquo; Previous', active: false }];
  for (let i = 1; i <= lastPage; i += 1) {
    links.push({ url: url(i), label: String(i), active: i === page });
  }
  links.push({ url: page < lastPage ? url(page + 1) : null, label: 'Next &raquo;', active: false });

  return {
    current_page: page,
    data,
    first_page_url: url(1),
    from: total === 0 ? null : (page - 1) * perPage + 1,
    last_page: lastPage,
    last_page_url: url(lastPage),
    links,
    next_page_url: page < lastPage ? url(page + 1) : null,
    path: base,
    per_page: perPage,
    prev_page_url: page > 1 ? url(page - 1) : null,
    to: total === 0 ? null : Math.min(page * perPage, total),
    total,
  };
}

module.exports = { pageParams, paginate };
