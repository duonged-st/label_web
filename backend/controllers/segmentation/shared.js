const sendError = (res, error) => {
  const status = error.status || (error.name === 'CastError' ? 400 : error.code === 11000 ? 409 : 500);
  if (status === 500) console.error('Lỗi segmentation:', error);
  const payload = {
    message: error.status
      ? error.message
      : status === 409
        ? 'Annotation hoặc quyết định duyệt đã thay đổi. Tải lại trước khi thao tác.'
        : status === 400
          ? 'ID không hợp lệ.'
          : 'Không thể xử lý annotation.'
  };
  if (error.code && typeof error.code === 'string') payload.code = error.code;
  if (error.currentVersion !== undefined) payload.currentVersion = error.currentVersion;
  if (error.requestedVersion !== undefined) payload.requestedVersion = error.requestedVersion;
  res.status(status).json(payload);
};

const trackActivity = (req) => (info) => {
  req.activityImage = info;
};

const setHeaders = (res, headers) => {
  for (const [key, value] of Object.entries(headers || {})) {
    res.setHeader(key, value);
  }
};

module.exports = {
  sendError,
  trackActivity,
  setHeaders
};
