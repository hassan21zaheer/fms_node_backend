// Creates the MySQL database if it does not exist yet.
require('dotenv').config();
const mysql = require('mysql2/promise');

(async () => {
  const name = process.env.DB_DATABASE || 'fms';
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USERNAME || 'root',
    password: process.env.DB_PASSWORD || '',
  });
  await conn.query(`CREATE DATABASE IF NOT EXISTS \`${name}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  console.log(`Database "${name}" is ready.`);
  await conn.end();
})().catch((e) => { console.error(e.message); process.exit(1); });
