const { createHash } = require('node:crypto');
const { resolveAnnotationState } = require('./segmentationState');
const { normalizeId, getEffectiveProjectAccess } = require('./projectAccess');

function allowedPartIds(user, projectOrId) {
  return getEffectiveProjectAccess(user, projectOrId).partIds;
}

function coversImages(user, projectOrId, images) {
  if (!user || !Array.isArray(images) || !images.length) return false;
  const projectId = normalizeId(projectOrId);
  const access = getEffectiveProjectAccess(user, projectOrId);
  if (!access.hasAccess) return false;
  const parts = new Set(access.partIds);
  return images.every((image) => normalizeId(image?.projectId) === projectId &&
    !image.deletionPending && (access.allParts || parts.has(String(image.partId || ''))));
}

function progressFor(job, images, records) {
  const rows = job.imageIds.map(id => {
    const image = images.get(String(id));
    const record = records.get(String(id));
    const labels = record?.finalLabels || [];
    const state = job.mode === 'classification'
      ? (labels.length ? 'annotated' : 'unannotated')
      : resolveAnnotationState(record);
    return {
      imageId: String(id), filename: image?.filename, state: image ? state : 'missing',
      labels, revision: record?.revision ?? 0, recordId: String(record?._id || '')
    };
  });
  const completed = rows.filter(row => ['negative', 'annotated'].includes(row.state)).length;
  const hash = createHash('sha256').update(JSON.stringify(rows)).digest('hex');
  return { rows, completed, hash, stale: Boolean(job.submittedHash && job.submittedHash !== hash) };
}

const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };

function transition(job, actor, action, note, progress) {
  const owner = String(job.assigneeId) === String(actor.userId);
  const manager = actor.role === 'admin';
  const reviewer = manager || (actor.role === 'reviewer' && String(job.reviewerId) === String(actor.userId));
  const complete = progress.completed === job.imageIds.length;
  if (job.status === 'cancelled') fail(409, 'Công việc đã hủy.');
  if (action === 'cancel' && manager) return { status: 'cancelled' };
  if (action === 'submit' && owner) {
    if (!complete) fail(409, 'Cần hoàn thành tất cả ảnh trước khi gửi.');
    if (!['assigned', 'changes_requested'].includes(job.status) && !progress.stale) fail(409, 'Bản này đã được gửi.');
    return { status: 'submitted', note: '', submittedHash: progress.hash, submittedAt: new Date(), reviewedBy: null, reviewedAt: null };
  }
  if (reviewer && !owner && ['approve', 'return'].includes(action)) {
    if (job.status !== 'submitted') fail(409, 'Công việc chưa chờ duyệt.');
    if (action === 'approve' && (!complete || progress.stale)) fail(409, 'Dữ liệu đã thay đổi. Cần gửi duyệt lại.');
    if (action === 'return' && !note) fail(400, 'Vui lòng ghi nội dung cần sửa.');
    return { status: action === 'approve' ? 'approved' : 'changes_requested', note, reviewedAt: new Date(), reviewedBy: actor.userId };
  }
  fail(403, 'Bạn không có quyền thực hiện thao tác này.');
}

module.exports = { coversImages, allowedPartIds, progressFor, transition, fail };
