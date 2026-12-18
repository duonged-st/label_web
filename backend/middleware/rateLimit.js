const { rateLimit } = require('express-rate-limit');

function createLoginRateLimiter(options = {}) {
  const windowMs = options.windowMs ?? (Number(process.env.AUTH_LOGIN_WINDOW_MS) || 15 * 60 * 1000);
  const limit = options.limit ?? (Number(process.env.AUTH_LOGIN_MAX_ATTEMPTS) || 15);

  return rateLimit({
    windowMs,
    limit,
    skipSuccessfulRequests: true,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { message: 'Quá nhiều lần đăng nhập thất bại. Vui lòng thử lại sau ít phút.' }
  });
}

function createRegisterRateLimiter(options = {}) {
  const windowMs = options.windowMs ?? (Number(process.env.AUTH_REGISTER_WINDOW_MS) || 60 * 60 * 1000);
  const limit = options.limit ?? (Number(process.env.AUTH_REGISTER_MAX_ATTEMPTS) || 10);

  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { message: 'Quá nhiều yêu cầu đăng ký từ địa chỉ này. Vui lòng thử lại sau.' }
  });
}

module.exports = {
  createLoginRateLimiter,
  createRegisterRateLimiter
};
