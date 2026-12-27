const jwt = require('jsonwebtoken');
const User = require('../models/User');
const { normalizeRole, hasProjectAccess, getProjectPermissionEntry } = require('../utils/projectAccess');
const { jwtSecret } = require('../config/security');
const { formatSafeError } = require('../utils/safeLog');

const verifyToken = (req, res, next) => {
  const authHeader = String(req.header('Authorization') || '');
  const match = /^\s*Bearer\s+(\S+)\s*$/i.exec(authHeader);
  const token = match ? match[1] : null;
  if (!token) {
    return res.status(401).json({ message: 'Từ chối truy cập! Vui lòng đăng nhập.' });
  }
  try {
    const decoded = jwt.verify(token, jwtSecret, { algorithms: ['HS256'] });

    User.findById(decoded.userId)
      .select('username role allowedProjects projectPermissions labelingShuffleSeed +passwordVersion')
      .then((user) => {
        if (!user) {
          return res.status(403).json({ message: 'Người dùng không còn tồn tại!' });
        }

        // Legacy tokens and accounts both start at zero until the first change.
        if ((decoded.passwordVersion ?? 0) !== (user.passwordVersion ?? 0)) {
          return res.status(401).json({ message: 'Mật khẩu đã thay đổi. Vui lòng đăng nhập lại.' });
        }

        req.user = {
          userId: user._id,
          username: user.username,
          role: normalizeRole(user.role),
          allowedProjects: user.allowedProjects || [],
          projectPermissions: user.projectPermissions || [],
          labelingShuffleSeed: user.labelingShuffleSeed || null
        };

        return next();
      })
      .catch((error) => {
        console.error('Lỗi tải thông tin user từ token:', formatSafeError(error));
        return res.status(500).json({ message: 'Lỗi server khi xác thực người dùng' });
      });
  } catch {
    return res.status(403).json({ message: 'Token không hợp lệ hoặc đã hết hạn!' });
  }
};

const verifyAdmin = (req, res, next) => {
  if (req.user?.role !== 'admin') {
    return res.status(403).json({ message: 'Chỉ Admin mới có quyền thực hiện thao tác này!' });
  }
  return next();
};

module.exports = { verifyToken, verifyAdmin, hasProjectAccess, getProjectPermissionEntry, normalizeRole };
