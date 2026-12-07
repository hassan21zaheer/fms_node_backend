const crypto = require('crypto');
const dns = require('dns/promises');
const db = require('../db/knex');
const config = require('../config');
const { HttpError } = require('../middleware/errors');

function normalize(domain) {
  let value = String(domain ?? '').toLowerCase().trim();
  value = value.replace(/^https?:\/\//, '');
  value = value.replace(/\/+$/, '');
  value = value.split('/')[0];
  value = value.split(':')[0];
  return value;
}

async function startConnect(organization, domain) {
  const normalized = normalize(domain);

  const taken = await db('organizations').where('domain', normalized).whereNot('id', organization.id).first();
  if (taken) throw new HttpError(422, 'Domain is already connected to another organization.');

  const token = `fms-verify-${crypto.randomBytes(16).toString('hex').slice(0, 24)}`;

  await db('organizations').where('id', organization.id).update({
    domain: normalized,
    domain_verification_token: token,
    domain_verified_at: null,
    public_base_url: `https://${normalized}`,
    updated_at: new Date(),
  });

  return db('organizations').where('id', organization.id).first();
}

async function verify(organization) {
  if (!organization.domain || !organization.domain_verification_token) {
    throw new HttpError(422, 'No domain pending verification.');
  }

  if (['local', 'testing'].includes(config.env)) {
    await db('organizations').where('id', organization.id).update({ domain_verified_at: new Date(), updated_at: new Date() });
    return db('organizations').where('id', organization.id).first();
  }

  let matched = false;
  try {
    const records = await dns.resolveTxt(organization.domain);
    matched = records.some((chunks) => chunks.join('').includes(organization.domain_verification_token));
  } catch {
    matched = false;
  }

  if (!matched) {
    throw new HttpError(422, `TXT record not found. Add TXT value: ${organization.domain_verification_token}`);
  }

  await db('organizations').where('id', organization.id).update({ domain_verified_at: new Date(), updated_at: new Date() });
  return db('organizations').where('id', organization.id).first();
}

async function disconnect(organization) {
  await db('organizations').where('id', organization.id).update({
    domain: null,
    domain_verification_token: null,
    domain_verified_at: null,
    updated_at: new Date(),
  });

  return db('organizations').where('id', organization.id).first();
}

async function findByHost(host) {
  if (!host) return null;
  const normalized = normalize(host);

  return db('organizations')
    .where('status', 'active')
    .where('domain', normalized)
    .whereNotNull('domain_verified_at')
    .whereNull('deleted_at')
    .first();
}

module.exports = { normalize, startConnect, verify, disconnect, findByHost };
