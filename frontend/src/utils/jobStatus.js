export const stages = {
  assigned: 'Đã giao', submitted: 'Chờ duyệt', changes_requested: 'Cần sửa',
  approved: 'Đã duyệt', cancelled: 'Đã hủy', stale: 'Cần gửi lại'
};

export function stageOf(job) {
  return job.stale && ['submitted', 'approved'].includes(job.status) ? 'stale' : job.status;
}

export function needsRevision(job) {
  return job.isOwner && ['changes_requested', 'stale'].includes(stageOf(job));
}

export function needsReview(job) {
  return job.assignedReviewer && job.canReview && stageOf(job) === 'submitted' && !job.blocked;
}
