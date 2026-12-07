// Drops every table, re-runs all migrations and seeds. DEVELOPMENT ONLY.
require('dotenv').config();
if (process.env.NODE_ENV === 'production') { console.error('Refusing to run db:fresh in production.'); process.exit(1); }
const knex = require('knex')(require('../knexfile'));

(async () => {
  await knex.raw('SET FOREIGN_KEY_CHECKS = 0');
  const [rows] = await knex.raw('SHOW TABLES');
  for (const row of rows) await knex.raw('DROP TABLE IF EXISTS ??', [Object.values(row)[0]]);
  await knex.raw('SET FOREIGN_KEY_CHECKS = 1');
  await knex.migrate.latest();
  await knex.seed.run();
  console.log('Fresh database ready.');
  await knex.destroy();
})().catch((e) => { console.error(e); process.exit(1); });
