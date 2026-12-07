const crypto = require('crypto');
const path = require('path');
const db = require('../../db/knex');
const storage = require('../../services/storageService');
const { validate } = require('../../support/validators');
const { HttpError, ValidationError } = require('../../middleware/errors');
const { isOwner, userOf } = require('../../support/orgScope');
const { serializeRow } = require('../../serializers/entity');

const EXTENSIONS = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/bmp': 'bmp',
  'image/svg+xml': 'svg',
};

async function store(req, res) {
  const user = userOf(req);

  if (!user.organization_id && !isOwner(req)) throw new HttpError(403, 'Forbidden');

  const data = await validate(req.body, {
    organization_id: [isOwner(req) ? 'required' : 'nullable', 'integer', 'exists:organizations,id'],
  });

  const organizationId = isOwner(req) ? Number(data.organization_id) : Number(user.organization_id);
  const organization = await db('organizations').where('id', organizationId).first();
  if (!organization) throw new HttpError(404, 'Not Found');

  if (!req.file) {
    throw new ValidationError({ logo: ['The logo field is required.'] });
  }
  if (!String(req.file.mimetype || '').startsWith('image/')) {
    throw new ValidationError({ logo: ['The logo field must be an image.'] });
  }

  const extension = EXTENSIONS[req.file.mimetype] || (path.extname(req.file.originalname || '').replace('.', '') || 'png');
  const filename = `${crypto.randomBytes(20).toString('hex')}.${extension}`;
  const relative = `logos/${organization.id}/${filename}`;

  await storage.write(relative, req.file.buffer);
  if (organization.logo_path) await storage.remove(organization.logo_path);

  await db('organizations').where('id', organization.id).update({ logo_path: relative, updated_at: new Date() });

  const fresh = await db('organizations').where('id', organization.id).first();

  return res.status(201).json({
    data: serializeRow(fresh),
    logo_url: storage.url(relative),
  });
}

async function destroy(req, res) {
  const user = userOf(req);

  if (!user.organization_id && !isOwner(req)) throw new HttpError(403, 'Forbidden');

  const requested = req.query.organization_id ?? req.body?.organization_id;
  const organizationId = isOwner(req) ? Number(requested) : Number(user.organization_id);

  if (!organizationId) throw new HttpError(422, 'organization_id is required.');

  const organization = await db('organizations').where('id', organizationId).first();
  if (!organization) throw new HttpError(404, 'Not Found');

  if (organization.logo_path) {
    await storage.remove(organization.logo_path);
    await db('organizations').where('id', organization.id).update({ logo_path: null, updated_at: new Date() });
  }

  const fresh = await db('organizations').where('id', organization.id).first();

  return res.json({ message: 'Logo removed', data: serializeRow(fresh) });
}

module.exports = { store, destroy };
