const { HttpError } = require('./errors');
const { userOf, isOwner } = require('../support/orgScope');

function can(user, permission) {
  if (!user) return false;
  if (user.role === 'owner') return true;
  return (user.permissions || []).includes(permission);
}

/** Multiple permissions separated with "|" mean "any of these", matching Laravel's middleware. */
function requirePermission(expression) {
  const names = String(expression).split('|').map((name) => name.trim()).filter(Boolean);

  return (req, res, next) => {
    const user = userOf(req);
    if (names.some((name) => can(user, name))) return next();
    return next(new HttpError(403, 'This action is unauthorized.'));
  };
}

function requireOwner() {
  return (req, res, next) => {
    if (isOwner(req)) return next();
    return next(new HttpError(403, 'This action is unauthorized.'));
  };
}

module.exports = { requirePermission, requireOwner, can };
