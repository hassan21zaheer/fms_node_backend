const rateLimit = require('express-rate-limit');

const limiter = (limit) =>
  rateLimit({
    windowMs: 60 * 1000,
    limit,
    standardHeaders: false,
    legacyHeaders: false,
    handler: (req, res) => res.status(429).json({ message: 'Too Many Attempts.' }),
  });

module.exports = {
  loginLimiter: limiter(10),
  registerLimiter: limiter(5),
  passwordLimiter: limiter(5),
  captchaLimiter: limiter(30),
  resolveHostLimiter: limiter(60),
  publicFormLimiter: limiter(60),
  submitLimiter: limiter(20),
};
