const crypto = require('crypto');
const config = require('../config');
const { HttpError } = require('../middleware/errors');

const TTL_MS = 10 * 60 * 1000;
const store = new Map();

function enabled() {
  return config.captchaEnabled;
}

function randomInt(min, max) {
  return min + crypto.randomInt(max - min + 1);
}

function cleanup() {
  const now = Date.now();
  for (const [id, entry] of store) {
    if (entry.expiresAt <= now) store.delete(id);
  }
}

function challenge() {
  cleanup();
  const a = randomInt(1, 9);
  const b = randomInt(1, 9);
  const id = crypto.randomUUID();

  store.set(id, { answer: String(a + b), expiresAt: Date.now() + TTL_MS });

  return {
    captcha_id: id,
    question: `What is ${a} + ${b}?`,
    expires_in: 600,
  };
}

function assertValid(captchaId, answer) {
  if (!enabled()) return;

  if (!captchaId || answer === null || answer === undefined || answer === '') {
    throw new HttpError(422, 'Captcha is required.');
  }

  const entry = store.get(captchaId);
  store.delete(captchaId);

  if (!entry || entry.expiresAt <= Date.now()) {
    throw new HttpError(422, 'Captcha expired or invalid. Please refresh.');
  }

  if (String(answer).trim() !== entry.answer) {
    throw new HttpError(422, 'Captcha answer is incorrect.');
  }
}

module.exports = { enabled, challenge, assertValid };
