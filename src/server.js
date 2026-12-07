const fs = require('fs');
const app = require('./app');
const config = require('./config');
const db = require('./db/knex');

async function start() {
  fs.mkdirSync(config.storageDir, { recursive: true });
  fs.mkdirSync(`${config.storageDir}/qr`, { recursive: true });
  fs.mkdirSync(`${config.storageDir}/logos`, { recursive: true });
  fs.mkdirSync(config.logDir, { recursive: true });

  try {
    await db.raw('select 1');
    console.log('Database connection OK');
  } catch (error) {
    console.error('Database connection failed:', error.message);
    console.error('Check DB_HOST / DB_DATABASE / DB_USERNAME / DB_PASSWORD in backend-node/.env');
  }

  const server = app.listen(config.port, () => {
    console.log(`FMS API listening on http://127.0.0.1:${config.port}`);
  });

  const shutdown = async (signal) => {
    console.log(`\n${signal} received, shutting down.`);
    server.close(async () => {
      await db.destroy();
      process.exit(0);
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

start();
