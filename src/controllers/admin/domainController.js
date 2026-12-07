const db = require('../../db/knex');
const domainService = require('../../services/domainService');
const { validate } = require('../../support/validators');
const { HttpError } = require('../../middleware/errors');
const { isOwner, userOf } = require('../../support/orgScope');
const { serializeRow } = require('../../serializers/entity');
const { toIso } = require('../../support/dates');

async function organizationFor(req) {
  const user = userOf(req);
  const requested = req.query.organization_id ?? req.body?.organization_id;

  if (isOwner(req) && requested) {
    const organization = await db('organizations').where('id', Number(requested)).whereNull('deleted_at').first();
    if (!organization) throw new HttpError(404, 'Not Found');
    return organization;
  }

  if (!user.organization_id) throw new HttpError(403, 'Forbidden');

  const organization = await db('organizations').where('id', user.organization_id).first();
  if (!organization) throw new HttpError(404, 'Not Found');
  return organization;
}

async function show(req, res) {
  const organization = await organizationFor(req);

  return res.json({
    data: {
      domain: organization.domain,
      domain_verified_at: toIso(organization.domain_verified_at),
      domain_verification_token: organization.domain_verification_token,
      public_base_url: organization.public_base_url,
      instructions: organization.domain_verification_token
        ? `Add a TXT DNS record on your domain with value: ${organization.domain_verification_token}`
        : null,
    },
  });
}

async function connect(req, res) {
  const organization = await organizationFor(req);

  const data = await validate(req.body, { domain: ['required', 'string', 'max:120'] });

  const fresh = await domainService.startConnect(organization, data.domain);

  return res.json({
    data: serializeRow(fresh),
    instructions: `Add TXT DNS record: ${fresh.domain_verification_token} then call verify.`,
  });
}

async function verify(req, res) {
  const organization = await organizationFor(req);
  const fresh = await domainService.verify(organization);

  return res.json({ message: 'Domain verified.', data: serializeRow(fresh) });
}

async function disconnect(req, res) {
  const organization = await organizationFor(req);
  const fresh = await domainService.disconnect(organization);

  return res.json({ message: 'Domain disconnected.', data: serializeRow(fresh) });
}

module.exports = { show, connect, verify, disconnect };
