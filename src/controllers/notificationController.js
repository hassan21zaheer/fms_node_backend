const db = require('../db/knex');
const json = require('../support/json');
const { toIso } = require('../support/dates');

async function unreadCount(userId) {
  const row = await db('notifications').where('user_id', userId).whereNull('read_at').count({ total: '*' }).first();
  return Number(row?.total ?? 0);
}

async function index(req, res) {
  const userId = req.auth.user.id;

  const rows = await db('notifications').where('user_id', userId).orderBy('created_at', 'desc').limit(20);

  const data = rows.map((row) => {
    const payload = json.decode(row.data, {}) || {};
    return {
      id: row.id,
      kind: payload.kind ?? 'info',
      title: payload.title ?? 'Notification',
      body: payload.body ?? '',
      page: payload.page ?? null,
      case_id: payload.case_id ?? null,
      submission_id: payload.submission_id ?? null,
      read: row.read_at !== null,
      created_at: toIso(row.created_at),
    };
  });

  return res.json({ data, unread_count: await unreadCount(userId) });
}

async function markRead(req, res) {
  const userId = req.auth.user.id;

  await db('notifications')
    .where('id', req.params.notification)
    .where('user_id', userId)
    .whereNull('read_at')
    .update({ read_at: new Date() });

  return res.json({ unread_count: await unreadCount(userId) });
}

async function markAllRead(req, res) {
  await db('notifications')
    .where('user_id', req.auth.user.id)
    .whereNull('read_at')
    .update({ read_at: new Date() });

  return res.json({ unread_count: 0 });
}

module.exports = { index, markRead, markAllRead };
