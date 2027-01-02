const ActivityLog = require('../models/ActivityLog');
const Presence = require('../models/ActivityPresence');

const actions = {
  login: 'Đăng nhập', logout: 'Đăng xuất', leave: 'Rời trang',
  classify: 'Gán nhãn phân lớp', reclassify: 'Sửa nhãn phân lớp', clear_labels: 'Xóa nhãn phân lớp',
  mask_create: 'Tạo bản gán vùng', mask_edit: 'Sửa bản gán vùng', sam: 'Sử dụng MedSAM',
  final_draft: 'Lưu nháp Final Mask', final_approve: 'Duyệt Final Mask', final_return: 'Yêu cầu sửa mask',
  final_png: 'Xuất Final Mask PNG', final_json: 'Xuất Final Mask JSON',
  upload: 'Tải ảnh lên', delete_image: 'Xóa ảnh', delete_batch: 'Xóa ảnh theo dự án',
  project_create: 'Tạo dự án', project_edit: 'Cập nhật dự án', project_delete: 'Xóa dự án',
  access: 'Đổi quyền theo phần', user_create: 'Tạo tài khoản', user_edit: 'Đổi quyền tài khoản', user_delete: 'Xóa tài khoản',
  user_lock: 'Khóa tài khoản', user_unlock: 'Mở khóa tài khoản', session_revoke: 'Thu hồi phiên đăng nhập',
  password_change: 'Đổi mật khẩu',
  job_create: 'Giao việc', job_submit: 'Gửi duyệt', job_return: 'Trả lại công việc',
  job_approve: 'Duyệt công việc', job_cancel: 'Hủy công việc',
  api_error: 'Lỗi API', image_error: 'Lỗi tải ảnh', save_error: 'Lỗi lưu', client_error: 'Lỗi trình duyệt'
};
const errors = ['api_error', 'image_error', 'save_error', 'client_error'];
const dayStart = now => new Date(Math.floor((Number(now) + 25200000) / 86400000) * 86400000 - 25200000);
const actor = user => ({ userId: user.userId || user._id, username: user.username, role: user.role });

async function heartbeat(user, now = new Date()) {
  const day = dayStart(now);
  const key = { userId: user.userId, day };
  const update = {
    $set: { username: user.username, role: user.role, loggedOut: false },
    $max: { lastSeen: now },
    $addToSet: { minutes: Math.floor((now - day) / 60000) }
  };
  try {
    await Presence.updateOne(key, update, { upsert: true });
  } catch (err) {
    if (err.code !== 11000) throw err;
    await Presence.updateOne(key, update);
  }
}

async function record(user, action, fields = {}) {
  if (!user || !Object.hasOwn(actions, action)) return false;
  try {
    await ActivityLog.create({ ...fields, ...actor(user), action });
    return true;
  } catch {
    // Logging must never invalidate a completed write or trigger its retry.
    console.warn('Không thể ghi nhật ký hoạt động', action);
    return false;
  }
}

function trackActivity(req, res, next) {
  req.audit = (action, fields) => record(req.user, action, fields);
  res.once('finish', () => {
    const route = req.route?.path;
    if (!req.user || res.statusCode < 400 || typeof route !== 'string' ||
        route.startsWith('/activity') || route === '/auth-activity') return;
    const image = route === '/images/:id/file';
    if (image && res.statusCode === 415 && req.query.variant) return;
    const save = route.startsWith('/evaluate') || (req.method === 'PUT' && route.startsWith('/segmentation/'));
    const imageId = image ? req.params?.id : req.params?.imageId;
    req.audit(image ? 'image_error' : save ? 'save_error' : 'api_error', {
      route, method: req.method, status: res.statusCode,
      imageId: /^[a-f0-9]{24}$/i.test(imageId) ? imageId : undefined,
      ...req.activityImage
    });
  });
  next();
}

module.exports = { actions, errors, dayStart, heartbeat, record, trackActivity };
