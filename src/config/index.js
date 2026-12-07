const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../../.env') });

const root = path.resolve(__dirname, '../..');
const bool = (value, fallback = false) => {
  if (value === undefined || value === null || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
};

module.exports = {
  root,
  env: process.env.NODE_ENV || 'development',
  port: Number(process.env.PORT || 8000),
  appUrl: (process.env.APP_URL || 'http://127.0.0.1:8000').replace(/\/+$/, ''),
  frontendUrl: (process.env.FRONTEND_URL || 'http://localhost:3100').replace(/\/+$/, ''),
  captchaEnabled: bool(process.env.FMS_CAPTCHA_ENABLED, true),
  bcryptRounds: 12,
  storageDir: path.join(root, 'storage/app/public'),
  logDir: path.join(root, 'storage/logs'),
  serveSpa: bool(process.env.SERVE_SPA, false),
  spaDir: path.resolve(root, process.env.SPA_DIR || '../frontend/dist'),
  mail: {
    mailer: (process.env.MAIL_MAILER || 'log').toLowerCase(),
    host: process.env.MAIL_HOST || '127.0.0.1',
    port: Number(process.env.MAIL_PORT || 1025),
    username: process.env.MAIL_USERNAME || '',
    password: process.env.MAIL_PASSWORD || '',
    fromAddress: process.env.MAIL_FROM_ADDRESS || 'no-reply@fms.test',
    fromName: process.env.MAIL_FROM_NAME || 'FMS',
  },
};
