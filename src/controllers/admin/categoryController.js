const db = require('../../db/knex');
const { validate } = require('../../support/validators');
const { HttpError } = require('../../middleware/errors');
const { serializeRow } = require('../../serializers/entity');
const { authorizeForm } = require('./formController');

async function loadForm(id) {
  const form = await db('forms').where('id', id).first();
  if (!form) throw new HttpError(404, 'Not Found');
  return form;
}

async function loadCategory(id) {
  const category = await db('form_categories').where('id', id).first();
  if (!category) throw new HttpError(404, 'Not Found');
  return category;
}

async function index(req, res) {
  const form = await loadForm(req.params.form);
  authorizeForm(req, form);

  const categories = await db('form_categories').where('form_id', form.id).orderBy('sort_order');

  return res.json({ data: categories.map((category) => serializeRow(category)) });
}

async function store(req, res) {
  const form = await loadForm(req.params.form);
  authorizeForm(req, form);

  const data = await validate(req.body, {
    name: ['required', 'string', 'max:120'],
    weight: ['nullable', 'numeric', 'min:0'],
    icon: ['nullable', 'string', 'max:40'],
    color: ['nullable', 'string', 'max:20'],
    sort_order: ['integer'],
    is_active: ['boolean'],
  });

  const now = new Date();
  const [categoryId] = await db('form_categories').insert({
    organization_id: form.organization_id,
    form_id: form.id,
    name: data.name,
    weight: data.weight ?? null,
    icon: data.icon ?? null,
    color: data.color ?? null,
    sort_order: data.sort_order ?? 0,
    is_active: data.is_active === undefined ? 1 : data.is_active ? 1 : 0,
    created_at: now,
    updated_at: now,
  });

  const category = await loadCategory(categoryId);

  return res.status(201).json({ data: serializeRow(category) });
}

async function update(req, res) {
  const category = await loadCategory(req.params.category);
  const form = await loadForm(category.form_id);
  authorizeForm(req, form);

  const data = await validate(req.body, {
    name: ['sometimes', 'string', 'max:120'],
    weight: ['nullable', 'numeric', 'min:0'],
    icon: ['nullable', 'string', 'max:40'],
    color: ['nullable', 'string', 'max:20'],
    sort_order: ['integer'],
    is_active: ['boolean'],
  });

  const patch = { ...data, updated_at: new Date() };
  if (Object.prototype.hasOwnProperty.call(patch, 'is_active')) patch.is_active = patch.is_active ? 1 : 0;

  await db('form_categories').where('id', category.id).update(patch);

  return res.json({ data: serializeRow(await loadCategory(category.id)) });
}

async function destroy(req, res) {
  const category = await loadCategory(req.params.category);
  const form = await loadForm(category.form_id);
  authorizeForm(req, form);

  await db.transaction(async (trx) => {
    await trx('questions').where('form_category_id', category.id).update({ form_category_id: null, updated_at: new Date() });
    await trx('form_categories').where('id', category.id).delete();
  });

  return res.json({ message: 'Category deleted' });
}

module.exports = { index, store, update, destroy };
