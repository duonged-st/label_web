const express = require('express');
const bcrypt = require('bcryptjs');
const { randomUUID } = require('node:crypto');
const { revokeSession } = require('../utils/sessions');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const { jwtSecret } = require('../config/security');
const { validateAccountCredentials } = require('../utils/accountSecurity');
const { verifyToken } = require('../middleware/authmiddleware');
const { createLoginRateLimiter, createRegisterRateLimiter } = require('../middleware/rateLimit');
const { record } = require('../utils/activity');
const { sanitizeLogText, formatSafeError } = require('../utils/safeLog');
const Presence = require('../models/ActivityPresence');

const formatHcmTimestamp = (date = new Date()) => {
  const formatter = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
    fractionalSecondDigits: 3
  });

  return formatter.format(date).replace(' ', 'T');
};

const getClientIp = (req) => {
  const forwarded = req.headers['x-forwarded-for'];
  if (forwarded) {
    const first = String(forwarded).split(',')[0].trim();
    if (first) return sanitizeLogText(first, 64);
  }
  return sanitizeLogText(req.ip || req.connection?.remoteAddress || 'unknown', 64);
};

const logAuthEvent = ({ type, username = 'unknown', role = 'unknown', reason = '', req }) => {
  const at = formatHcmTimestamp();
  const ip = getClientIp(req);
  const safeType = sanitizeLogText(type, 40);
  const safeUser = sanitizeLogText(username || 'unknown', 64) || 'unknown';
  const safeRole = sanitizeLogText(role || 'unknown', 32) || 'unknown';
  const safeReason = reason ? ` reason=${sanitizeLogText(reason, 64)}` : '';
  const logLine = `[AUTH][${safeType}] user=${safeUser} role=${safeRole}${safeReason} ip=${ip} at=${at}`;
  console.log(logLine);
};

function createAuthRouter(options = {}) {
  const router = express.Router();
  const loginLimiter = options.loginLimiter || createLoginRateLimiter();
  const registerLimiter = options.registerLimiter || createRegisterRateLimiter();

  router.post('/login', loginLimiter, async (req, res) => {
    const username = String(req.body?.username || '').trim();
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (!username || !password) {
      return res.status(400).json({ message: 'Sai tên đăng nhập hoặc mật khẩu!' });
    }

    try {
      const user = await User.findOne({ username }, '+passwordVersion');
      if (!user) {
        logAuthEvent({ type: 'LOGIN_FAILED', username, role: 'unknown', reason: 'invalid_credentials', req });
        return res.status(400).json({ message: 'Sai tên đăng nhập hoặc mật khẩu!' });
      }
      const isMatch = await bcrypt.compare(password, user.password);
      if (!isMatch || user.locked) {
        logAuthEvent({ type: 'LOGIN_FAILED', username: user.username, role: user.role, reason: 'invalid_credentials', req });
        return res.status(400).json({ message: 'Sai tên đăng nhập hoặc mật khẩu!' });
      }
      const normalizeRole = String(user.role).toLowerCase();
      const token = jwt.sign(
        { userId: user._id, role: normalizeRole, passwordVersion: user.passwordVersion ?? 0 },
        jwtSecret,
        { algorithm: 'HS256', jwtid: randomUUID(), expiresIn: process.env.JWT_EXPIRES_IN || '1h' }
      );
      void record(user, 'login');
      logAuthEvent({ type: 'LOGIN_SUCCESS', username: user.username, role: normalizeRole, req });
      res.json({ message: 'Đăng nhập thành công', token, role: normalizeRole, username: user.username });
    } catch (error) {
      console.error('Chi tiết lỗi đăng nhập:', formatSafeError(error));
      res.status(500).json({ message: 'Lỗi server' });
    }
  });

  router.post('/auth-activity', verifyToken, async (req, res) => {
    const event = req.body?.event;
    if (!['LOGOUT_CLICK', 'BROWSER_CLOSE'].includes(event)) return res.sendStatus(400);
    const logout = event === 'LOGOUT_CLICK';
    const { username, role, userId } = req.user;
    logAuthEvent({ type: event, username, role, req });
    if (logout) {
      await revokeSession(userId, req.user.session);
      await Presence.updateMany({ userId, loggedOut: false }, { $set: { loggedOut: true } })
        .catch(() => console.warn('Không cập nhật được trạng thái đăng xuất.'));
    }
    await record(req.user, logout ? 'logout' : 'leave', { source: 'browser' });
    res.sendStatus(204);
  });

  router.post('/register', registerLimiter, async (req, res) => {
    const hasPrivilegedFields = ['role', 'allowedProjects', 'projectPermissions']
      .some((field) => Object.prototype.hasOwnProperty.call(req.body || {}, field));

    if (hasPrivilegedFields) {
      return res.status(400).json({
        message: 'Đăng ký công khai không được phép tự cấp vai trò hoặc quyền dự án.'
      });
    }

    const { username, password, error } = validateAccountCredentials(req.body);
    if (error) {
      return res.status(400).json({ message: error });
    }

    try {
      const existingUser = await User.findOne({ username }).select('_id');
      if (existingUser) {
        return res.status(400).json({ message: 'Tên đăng nhập đã tồn tại!' });
      }

      const salt = await bcrypt.genSalt(10);
      const hashedPassword = await bcrypt.hash(password, salt);

      const user = new User({
        username,
        password: hashedPassword,
        role: 'user',
        allowedProjects: [],
        projectPermissions: []
      });

      await user.save();
      logAuthEvent({ type: 'REGISTER_SUCCESS', username: user.username, role: 'user', req });
      return res.status(201).json({ message: 'Tạo tài khoản thành công!', role: 'user' });
    } catch (registerError) {
      if (registerError?.code === 11000) {
        return res.status(400).json({ message: 'Tên đăng nhập đã tồn tại!' });
      }
      console.error('Chi tiết lỗi đăng ký:', formatSafeError(registerError));
      return res.status(500).json({ message: 'Lỗi server' });
    }
  });

  return router;
}

const defaultRouter = createAuthRouter();
defaultRouter.createAuthRouter = createAuthRouter;

module.exports = defaultRouter;
