const QRCode = require('qrcode');
const db = require('../db/knex');
const config = require('../config');
const storage = require('./storageService');
const { HttpError } = require('../middleware/errors');

async function relations(location) {
  const [organization, branch] = await Promise.all([
    location.organization || db('organizations').where('id', location.organization_id).first(),
    location.branch || db('branches').where('id', location.branch_id).first(),
  ]);

  return {
    ...location,
    organization,
    branch,
  };
}

function baseUrl(organization) {
  let explicit = organization.public_base_url;
  if (explicit && !String(explicit).startsWith('http')) explicit = `https://${explicit}`;

  return String(explicit || config.frontendUrl || config.appUrl).replace(/\/+$/, '');
}

async function publicUrl(location) {
  const resolved = await relations(location);
  if (!resolved.organization || !resolved.branch) {
    throw new HttpError(422, 'Location is missing organization or branch.');
  }

  return `${baseUrl(resolved.organization)}/f/${resolved.organization.slug}/${resolved.branch.slug}/${resolved.slug}`;
}

async function generateAndStore(location) {
  const resolved = await relations(location);
  const url = await publicUrl(resolved);
  const buffer = await QRCode.toBuffer(url, { type: 'png', width: 400, margin: 10 });

  const path = `qr/${resolved.organization_id}/${resolved.branch_id}-${resolved.slug}.png`;
  await storage.write(path, buffer);
  await db('locations').where('id', resolved.id).update({ qr_code_path: path, updated_at: new Date() });

  return db('locations').where('id', resolved.id).first();
}

async function forLocation(location) {
  return relations(location);
}

module.exports = { publicUrl, generateAndStore, relations, baseUrl };
