const db = require('../../db/knex');
const config = require('../../config');
const { HttpError } = require('../../middleware/errors');
const { userOf, isOwner, assertSameOrganization, assertBranchAccess } = require('../../support/orgScope');
const { serializeRow } = require('../../serializers/entity');
const storage = require('../../services/storageService');
const qrCodes = require('../../services/qrCodeService');
const pdf = require('../../services/pdfService');

async function loadLocation(id) {
  const location = await db('locations').where('id', id).first();
  if (!location) throw new HttpError(404, 'Not Found');
  return location;
}

function qrUrl(path) {
  return path ? `${config.appUrl}/storage/${String(path).replace(/^\/+/, '')}` : null;
}

async function generate(req, res) {
  const location = await loadLocation(req.params.location);
  assertSameOrganization(req, location);
  assertBranchAccess(req, location.branch_id);

  const fresh = await qrCodes.generateAndStore(location);
  const [branch, form] = await Promise.all([
    fresh.branch_id ? db('branches').where('id', fresh.branch_id).select('id', 'name', 'slug').first() : null,
    fresh.form_id ? db('forms').where('id', fresh.form_id).select('id', 'name', 'is_active').first() : null,
  ]);

  return res.json({
    data: {
      ...serializeRow(fresh),
      branch: branch ? serializeRow(branch) : null,
      form: form ? serializeRow(form) : null,
    },
    public_url: await qrCodes.publicUrl({ ...fresh, branch }),
    download_url: `${config.appUrl}/api/v1/locations/${fresh.id}/qr/download`,
    qr_url: qrUrl(fresh.qr_code_path),
    form: form ? { id: form.id, name: form.name, is_active: Boolean(form.is_active) } : null,
  });
}

async function sheet(req, res) {
  const user = userOf(req);

  const query = db('locations').select('locations.*').orderBy('branch_id').orderBy('name');
  if (!isOwner(req)) query.where('organization_id', user.organization_id);
  if (isOwner(req) && req.query.organization_id) query.where('organization_id', Number(req.query.organization_id));
  if (user.branch_id && !isOwner(req)) query.where('branch_id', user.branch_id);
  if (req.query.branch_id) query.where('branch_id', Number(req.query.branch_id));

  const locations = await query;
  if (locations.length === 0) throw new HttpError(422, 'There are no locations to print.');

  const branchIds = [...new Set(locations.map((location) => location.branch_id).filter(Boolean))];
  const branches = branchIds.length ? await db('branches').whereIn('id', branchIds).select('id', 'name', 'slug') : [];
  const branchMap = new Map(branches.map((branch) => [Number(branch.id), branch]));

  const items = [];
  for (const location of locations) {
    let current = { ...location, branch: branchMap.get(Number(location.branch_id)) || null };

    if (!current.qr_code_path || !storage.exists(current.qr_code_path)) {
      current = { ...(await qrCodes.generateAndStore(current)), branch: current.branch };
    }

    const file = storage.read(current.qr_code_path);
    items.push({
      name: current.name,
      branch: current.branch ? current.branch.name : null,
      url: await qrCodes.publicUrl(current),
      image: file ? `data:image/png;base64,${file.toString('base64')}` : null,
    });
  }

  const buffer = await pdf.qrSheet(items, new Date().toISOString());

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', 'attachment; filename="location-qr-codes.pdf"');
  return res.send(buffer);
}

async function download(req, res) {
  let location = await loadLocation(req.params.location);
  assertSameOrganization(req, location);
  assertBranchAccess(req, location.branch_id);

  if (!location.qr_code_path || !storage.exists(location.qr_code_path)) {
    location = await qrCodes.generateAndStore(location);
  }

  const absolute = storage.absolute(location.qr_code_path);
  if (!absolute) throw new HttpError(404, 'Not Found');

  return res.download(absolute, `${location.slug}-qr.png`);
}

module.exports = { generate, sheet, download };
