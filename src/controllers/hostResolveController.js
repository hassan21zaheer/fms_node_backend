// Port of App\Http\Controllers\Api\HostResolveController.
const storageService = require('../services/storageService');
const domainService = require('../services/domainService');

async function resolve(req, res) {
  const host = req.query.host || req.get('host') || '';
  const organization = await domainService.findByHost(host);

  if (!organization) {
    return res.json({ resolved: false, host, organization: null });
  }

  return res.json({
    resolved: true,
    host,
    organization: {
      id: organization.id,
      name: organization.name,
      slug: organization.slug,
      logo_url: organization.logo_path ? storageService.url(organization.logo_path) : null,
      primary_color: organization.primary_color,
      secondary_color: organization.secondary_color,
      welcome_text: organization.welcome_text,
      language: organization.language,
    },
  });
}

module.exports = { resolve };
