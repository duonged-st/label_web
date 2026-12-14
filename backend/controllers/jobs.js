const express = require('express');
const { z } = require('zod');
const AnnotationJob = require('../models/AnnotationJob');
const Image = require('../models/Image');
const User = require('../models/User');
const Project = require('../models/Project');
const Evaluation = require('../models/Evaluation');
const Segmentation = require('../models/Segmentation');
const { verifyAdmin } = require('../middleware/authmiddleware');
const { getAccessibleProjectIds } = require('../utils/projectAccess');
const { resolveSegmentationSummaries } = require('../utils/legacySegmentationCache');
const { resolveAnnotationState } = require('../utils/segmentationState');
const { withProjectWriteLock } = require('../utils/projectWriteLock');
const { coversImages, allowedPartIds, progressFor, transition, fail } = require('../utils/jobWorkflow');

const router = express.Router();
const id = z.string().regex(/^[a-f0-9]{24}$/i).transform(value => value.toLowerCase());
const createJob = z.object({
  title: z.string().trim().min(1).max(140), projectId: id, assigneeId: id, reviewerId: id,
  mode: z.enum(['classification', 'segmentation']),
  imageIds: z.array(id).min(1).optional()
});
const decision = z.object({
  version: z.int().nonnegative(), action: z.enum(['submit', 'return', 'approve', 'cancel']),
  note: z.string().trim().max(1000).default('')
});

const respond = handler => async (req, res) => {
  try {
    res.json(await handler(req));
  } catch (error) {
    if (error instanceof z.ZodError) return res.status(400).json({ message: 'Thông tin công việc không hợp lệ.' });
    if (error.status) return res.status(error.status).json({ message: error.message });
    console.error('Annotation jobs', error);
    res.status(500).json({ message: 'Không thể xử lý công việc.' });
  }
};

function scopeFor(actor) {
  if (actor.role === 'admin') return {};
  const parts = getAccessibleProjectIds(actor).map(projectId => ({
    projectId, partId: { $in: allowedPartIds(actor, projectId) }
  }));
  return parts.length ? { $or: parts } : { _id: { $in: [] } };
}

router.get('/workspace', respond(async ({ user, query }) => {
  const admin = user.role === 'admin';
  const projectScope = admin ? {} : { _id: { $in: getAccessibleProjectIds(user) } };
  if (query.view === 'names') {
    return { role: user.role, projects: await Project.find(projectScope).select('name').lean() };
  }
  const [projects, images] = await Promise.all([
    Project.find(projectScope)
      .select('name description labels').sort({ createdAt: -1 }).lean(),
    Image.find({ ...scopeFor(user), deletionPending: { $ne: true } }).select('_id projectId').lean()
  ]);
  const scope = { imageId: { $in: images.map(item => item._id) } };
  if (!admin) scope.userId = user.userId;
  const [evaluations, summaries] = images.length ? await Promise.all([
    Evaluation.distinct('imageId', { ...scope, 'finalLabels.0': { $exists: true } }),
    resolveSegmentationSummaries(Segmentation, scope)
  ]) : [[], []];
  const cls = new Set(evaluations.map(String));
  const seg = new Set(summaries.filter(row => resolveAnnotationState(row) !== 'unannotated').map(row => String(row.imageId)));
  const stats = new Map(projects.map(project => [String(project._id), {
    ...project, total: 0, classification: 0, segmentation: 0
  }]));
  for (const image of images) {
    const item = stats.get(String(image.projectId));
    if (!item) continue;
    item.total++;
    if (cls.has(String(image._id))) item.classification++;
    if (seg.has(String(image._id))) item.segmentation++;
  }
  return { projects: [...stats.values()], role: user.role };
}));

router.post('/jobs', verifyAdmin, respond(async req => {
  const input = createJob.parse(req.body);
  if (input.assigneeId === input.reviewerId) fail(400, 'Người duyệt phải khác người gán nhãn.');
  return withProjectWriteLock(input.projectId, async () => {
    const [assignee, reviewer, project] = await Promise.all([
      User.findById(input.assigneeId).select('role projectPermissions').lean(),
      User.findById(input.reviewerId).select('role projectPermissions').lean(),
      Project.exists({ _id: input.projectId })
    ]);
    if (!project || !assignee || !['admin', 'reviewer'].includes(reviewer?.role)) fail(400, 'Kiểm tra lại dự án và người được giao.');
    const query = { projectId: input.projectId, deletionPending: { $ne: true } };
    if (input.imageIds) query._id = { $in: input.imageIds };
    const images = await Image.find(query).select('projectId partId').sort({ _id: 1 }).lean();
    const permitted = images.filter(image => [assignee, reviewer].every(person => coversImages(person, input.projectId, [image])));
    if (input.imageIds && input.imageIds.length !== permitted.length) fail(400, 'Ảnh không thuộc dự án hoặc nằm ngoài quyền của người gán / duyệt.');
    if (!permitted.length) fail(400, 'Hai người chưa có ảnh chung trong phần được phân quyền.');
    const created = await AnnotationJob.create({ ...input, createdBy: req.user.userId, imageIds: permitted.map(item => item._id) });
    req.audit?.('job_create', { projectId: input.projectId, jobId: created._id, mode: input.mode,
      targetUserId: input.assigneeId, reviewerId: input.reviewerId, count: permitted.length });
    return created;
  });
}));

// Load only current labels and segmentation summaries, never the raw mask data.
async function describeJobs(jobs, actor) {
  if (!jobs.length) return [];
  const ids = jobs.flatMap(job => job.imageIds);
  const people = jobs.flatMap(job => [job.assigneeId, job.reviewerId]);
  const [images, users] = await Promise.all([
    Image.find({ _id: { $in: ids }, deletionPending: { $ne: true } }).select('projectId partId filename').lean(),
    User.find({ _id: { $in: people } }).select('username role projectPermissions').lean()
  ]);
  const byImage = new Map(images.map(image => [String(image._id), image]));
  const byUser = new Map(users.map(user => [String(user._id), user]));
  const visible = jobs.filter(job => actor.role === 'admin' ||
    (String(actor.userId) === String(job.assigneeId) ||
      (actor.role === 'reviewer' && String(actor.userId) === String(job.reviewerId))) &&
      coversImages(actor, job.projectId, job.imageIds.map(id => byImage.get(String(id))).filter(Boolean)) &&
      job.imageIds.every(id => byImage.has(String(id))));
  const scope = mode => {
    const batch = visible.filter(job => job.mode === mode);
    return { imageId: { $in: batch.flatMap(job => job.imageIds) }, userId: { $in: batch.map(job => job.assigneeId) } };
  };
  const cls = scope('classification'), seg = scope('segmentation');
  const [labels, masks] = await Promise.all([
    cls.imageId.$in.length ? Evaluation.find(cls).select('userId imageId finalLabels').lean() : [],
    seg.imageId.$in.length ? resolveSegmentationSummaries(Segmentation, seg) : []
  ]);
  const lookup = entries => new Map(entries.map(item => [item.userId + ':' + item.imageId, item]));
  const records = { classification: lookup(labels), segmentation: lookup(masks) };
  return visible.map(job => {
    const owner = byUser.get(String(job.assigneeId)), reviewer = byUser.get(String(job.reviewerId));
    const results = records[job.mode];
    const progress = progressFor(job, byImage, { get: id => results.get(job.assigneeId + ':' + id) });
    const items = job.imageIds.map(id => byImage.get(String(id)));
    const blocked = items.some(item => !item) || !['reviewer', 'admin'].includes(reviewer?.role) ||
      !coversImages(owner, job.projectId, items) || !coversImages(reviewer, job.projectId, items);
    const isOwner = String(actor.userId) === String(job.assigneeId);
    const canReview = !isOwner && (actor.role === 'admin' || String(actor.userId) === String(job.reviewerId));
    const assignedReviewer = String(actor.userId) === String(job.reviewerId);
    return { job, progress, blocked, isOwner, canReview, assignedReviewer, assignee: owner?.username, reviewer: reviewer?.username };
  });
}

router.get('/jobs', respond(async ({ user, query: params }) => {
  const query = user.role === 'admin' && params.scope !== 'personal'
    ? {} : { $or: [{ assigneeId: user.userId }, { reviewerId: user.userId }] };
  if (params.projectId !== undefined) query.projectId = id.parse(params.projectId);
  const jobs = await AnnotationJob.find(query).sort({ updatedAt: -1 }).lean();
  const details = await describeJobs(jobs, user);
  if (params.view === 'summary') {
    return details.map(({ job, progress }) => ({
      _id: job._id, projectId: job.projectId, title: job.title, status: job.status,
      updatedAt: job.updatedAt, stale: progress.stale
    }));
  }
  return details.map(({ job, progress, ...info }) => ({
    ...info, _id: job._id, projectId: job.projectId, title: job.title, mode: job.mode,
    version: job.version, status: job.status, note: job.note, updatedAt: job.updatedAt,
    completed: progress.completed, stale: progress.stale,
    images: progress.rows.map(({ imageId, filename, state, labels }) => ({ imageId, filename, state, labels }))
  }));
}));

router.patch('/jobs/:id', respond(async req => {
  const { action, note, version } = decision.parse(req.body);
  const job = await AnnotationJob.findById(id.parse(req.params.id)).lean();
  if (!job) fail(404, 'Không tìm thấy công việc.');
  if (job.version !== version) fail(409, 'Công việc đã thay đổi. Vui lòng tải lại.');
  return withProjectWriteLock(job.projectId, async () => {
    const [detail] = await describeJobs([job], req.user);
    if (!detail) fail(403, 'Bạn không có quyền xem công việc này.');
    if (detail.blocked && action !== 'cancel') fail(409, 'Ảnh hoặc quyền đã thay đổi. Hãy liên hệ quản trị viên.');
    const changes = transition(job, req.user, action, note, detail.progress);
    const saved = await AnnotationJob.findOneAndUpdate(
      { _id: job._id, version, status: job.status }, { $set: changes, $inc: { version: 1 } }, { new: true }
    );
    if (!saved) fail(409, 'Công việc đã thay đổi. Vui lòng tải lại.');
    req.audit?.('job_' + action, { projectId: job.projectId, jobId: job._id, mode: job.mode,
      targetUserId: job.assigneeId, reviewerId: job.reviewerId, count: job.imageIds.length, revision: saved.version });
    return { status: saved.status, version: saved.version };
  });
}));

module.exports = router;
