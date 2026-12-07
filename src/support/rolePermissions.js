// Port of app/Support/RolePermissions.php

const ROLES = ['owner', 'superadmin', 'admin', 'staff'];
const PLATFORM_ONLY = ['manage organizations', 'manage plans'];
const STRUCTURE_ONLY = ['manage branches'];

const catalog = {
  'manage organizations': { group: 'Platform', label: 'Manage organizations', description: 'Create, suspend and delete organizations.' },
  'manage plans': { group: 'Platform', label: 'Manage plans', description: 'Create and edit subscription plans and renewals.' },
  'manage branches': { group: 'Branches & locations', label: 'Manage branches', description: 'Add, edit and deactivate branches.' },
  'manage locations': { group: 'Branches & locations', label: 'Manage locations & QR', description: 'Add locations, connect forms and generate QR codes.' },
  'manage forms': { group: 'Forms & scoring', label: 'Manage forms', description: 'Build forms, questions, categories and wording.' },
  'manage scoring': { group: 'Forms & scoring', label: 'Manage scoring', description: 'Change weights, rating bands and flag rules.' },
  'view feedback': { group: 'Feedback & cases', label: 'View feedback', description: 'Read feedback records and export them.' },
  'manage cases': { group: 'Feedback & cases', label: 'Manage cases', description: 'Work cases: change status, add notes.' },
  'contact customers': { group: 'Customers', label: 'Contact customers', description: 'Send email or WhatsApp messages to customers.' },
  'manage customers': { group: 'Customers', label: 'Add & edit customers', description: 'Create and edit customer records.' },
  'view reports': { group: 'Reports & settings', label: 'View reports', description: 'Open reports and download exports.' },
  'manage settings': { group: 'Reports & settings', label: 'Manage settings', description: 'Branding, guest wording and domain settings.' },
  'manage users': { group: 'Team', label: 'Manage team', description: 'Add members, change roles and reset passwords.' },
};

const all = Object.keys(catalog);

function defaults(role) {
  switch (role) {
    case 'owner': return [...all];
    case 'superadmin': return all.filter((p) => !PLATFORM_ONLY.includes(p));
    case 'admin':
      return ['manage customers', 'manage locations', 'manage forms', 'manage scoring', 'manage users',
        'view feedback', 'manage cases', 'contact customers', 'view reports', 'manage settings'];
    case 'staff': return ['view feedback', 'manage cases', 'contact customers'];
    default: return [];
  }
}

function required(role) {
  switch (role) {
    case 'owner': return [...all];
    case 'superadmin': return ['view feedback', 'manage users', 'manage branches'];
    case 'admin': return ['view feedback', 'manage users'];
    default: return ['view feedback'];
  }
}

function assignable(role) {
  switch (role) {
    case 'owner': return [...all];
    case 'superadmin': return all.filter((p) => !PLATFORM_ONLY.includes(p));
    default: return all.filter((p) => !PLATFORM_ONLY.includes(p) && !STRUCTURE_ONLY.includes(p));
  }
}

function label(role) {
  return { owner: 'Owner', superadmin: 'Superadmin', admin: 'Branch Admin' }[role] || 'Staff / Manager';
}

module.exports = { ROLES, catalog, defaults, required, assignable, label };
