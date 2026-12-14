const jwt = require('jsonwebtoken');
const User = require('../models/User');
const { normalizeRole, hasProjectAccess, getProjectPermissionEntry } = require('../utils/projectAccess');
const { jwtSecret } = require('../config/security');

const verifyToken = (req, res, next) => {
  const authHeader = req.header('Authorization');
  const token = authHeader && authHeader.split(' ')[1];
  if (!token) {
    return res.status(401).json({ message: 'Từ chối truy cập! Vui lòng đăng nhập.' });
  }
  try {
    const decoded = jwt.verify(token, jwtSecret);

    User.findById(decoded.userId)
      .select('username role allowedProjects projectPermissions labelingShuffleSeed')
      .then((user) => {
        if (!user) {
          return res.status(403).json({ message: 'Người dùng không còn tồn tại!' });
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
        console.error('Lỗi tải thông tin user từ token:', error);
        return res.status(500).json({ message: 'Lỗi server khi xác thực người dùng' });
      });
  } catch (error) {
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
