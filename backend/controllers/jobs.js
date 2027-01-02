const express = require('express');
const { z } = require('zod');
const AnnotationJob = require('../models/AnnotationJob');
const Image = require('../models/Image');
const User = require('../models/User');
const Project = require('../models/Project');
const Evaluation = require('../models/Evaluation');
const Segmentation = require('../models/Segmentation');
const { verifyAdmin } = require('../middleware/authmiddleware');
const {
  normalizeId,
  normalizeRole,
  getAccessibleProjectIds,
  getEffectiveProjectAccess
} = require('../utils/projectAccess');
const { resolveProjectImagePartIds } = require('../utils/imageParts');
const { resolveSegmentationSummaries } = require('../utils/legacySegmentationCache');
const { resolveAnnotationState } = require('../utils/segmentationState');
const { resolveTaskTypesForProjects } = require('../utils/projectTaskTypes');
const { withProjectWriteLock } = require('../utils/projectWriteLock');
const { loadFreshUser } = require('../utils/freshUser');
const { coversImages, progressFor, transition, fail } = require('../utils/jobWorkflow');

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

const PROJECT_ACCESS_SELECT = '_id splitRatios splitPercent imagesPerPart evenPartCount partSequence +splitPending';

async function resolveLegacyPartIdsForImages(images, projectsById) {
  const legacyProjectIds = new Set();
  for (const image of images) {
    if (!image?.partId) {
      const pid = normalizeId(image?.projectId);
      if (pid && projectsById.has(pid)) legacyProjectIds.add(pid);
    }
  }
  if (legacyProjectIds.size === 0) return images;

  const partMaps = new Map();
  await Promise.all(
    Array.from(legacyProjectIds).map(async (pid) => {
      partMaps.set(pid, await resolveProjectImagePartIds(projectsById.get(pid)));
    })
  );

  return images.map((image) => {
    if (image?.partId) return image;
    const partMap = partMaps.get(normalizeId(image?.projectId));
    const resolvedPartId = partMap?.get(normalizeId(image._id)) || null;
    return { ...image, partId: resolvedPartId };
  });
}

router.get('/workspace', respond(async ({ user, query }) => {
  const admin = normalizeRole(user.role) === 'admin';
  const projectScope = admin ? {} : { _id: { $in: getAccessibleProjectIds(user) } };
  const rawProjects = await Project.find(projectScope)
    .select('name description labels taskTypes splitRatios splitPercent imagesPerPart evenPartCount partSequence +splitPending')
    .sort({ createdAt: -1 })
    .lean();

  const accessByProjectId = new Map();
  const accessibleProjects = [];
  for (const project of rawProjects) {
    const pid = normalizeId(project._id);
    const access = getEffectiveProjectAccess(user, project);
    if (!admin && !access.hasAccess) continue;
    accessByProjectId.set(pid, access);
    accessibleProjects.push(project);
  }

  const taskTypesMap = await resolveTaskTypesForProjects(accessibleProjects);

  if (query.view === 'names') {
    return {
      role: user.role,
      projects: accessibleProjects.map(({ _id, name }) => ({
        _id,
        name,
        taskTypes: taskTypesMap.get(normalizeId(_id)) || ['classification']
      }))
    };
  }

  let imageQuery;
  if (admin) {
    imageQuery = { deletionPending: { $ne: true } };
  } else {
    const clauses = accessibleProjects
      .map((project) => {
        const access = accessByProjectId.get(normalizeId(project._id));
        if (!access || access.partIds.length === 0) return null;
        return { projectId: project._id, partId: { $in: [...access.partIds, null] } };
      })
      .filter(Boolean);
    imageQuery = clauses.length > 0
      ? { $or: clauses, deletionPending: { $ne: true } }
      : { _id: { $in: [] } };
  }

  const rawImages = await Image.find(imageQuery).select('_id projectId partId').lean();
  let images = rawImages;
  if (!admin && rawImages.length > 0) {
    const projectsById = new Map(accessibleProjects.map((project) => [normalizeId(project._id), project]));
    const resolvedImages = await resolveLegacyPartIdsForImages(rawImages, projectsById);
    images = resolvedImages.filter((image) => {
      const access = accessByProjectId.get(normalizeId(image.projectId));
      return Boolean(access?.hasAccess && image.partId && access.partIds.includes(String(image.partId)));
    });
  }

  const scope = { imageId: { $in: images.map(item => item._id) } };
  if (!admin) scope.userId = user.userId;
  const [evaluations, summaries] = images.length ? await Promise.all([
    Evaluation.distinct('imageId', { ...scope, 'finalLabels.0': { $exists: true } }),
    resolveSegmentationSummaries(Segmentation, scope)
  ]) : [[], []];
  const cls = new Set(evaluations.map(normalizeId));
  const seg = new Set(summaries.filter(row => resolveAnnotationState(row) !== 'unannotated').map(row => normalizeId(row.imageId)));
  const stats = new Map(accessibleProjects.map(project => [normalizeId(project._id), {
    _id: project._id,
    name: project.name,
    description: project.description,
    labels: project.labels,
    taskTypes: taskTypesMap.get(normalizeId(project._id)) || ['classification'],
    total: 0,
    classification: 0,
    segmentation: 0
  }]));
  for (const image of images) {
    const item = stats.get(normalizeId(image.projectId));
    if (!item) continue;
    item.total++;
    if (cls.has(normalizeId(image._id))) item.classification++;
    if (seg.has(normalizeId(image._id))) item.segmentation++;
  }
  return { projects: [...stats.values()], role: user.role };
}));

router.post('/jobs', verifyAdmin, respond(async req => {
  const input = createJob.parse(req.body);
  if (input.assigneeId === input.reviewerId) fail(400, 'Người duyệt phải khác người gán nhãn.');
  return withProjectWriteLock(input.projectId, async () => {
    const [assignee, reviewer, project] = await Promise.all([
      User.findById(input.assigneeId).select('role allowedProjects projectPermissions').lean(),
      User.findById(input.reviewerId).select('role allowedProjects projectPermissions').lean(),
      Project.findById(input.projectId).select(PROJECT_ACCESS_SELECT).lean()
    ]);
    if (!project || !assignee || !['admin', 'reviewer'].includes(normalizeRole(reviewer?.role))) fail(400, 'Kiểm tra lại dự án và người được giao.');
    const query = { projectId: input.projectId, deletionPending: { $ne: true } };
    if (input.imageIds) query._id = { $in: input.imageIds };
    const rawImages = await Image.find(query).select('projectId partId deletionPending').sort({ _id: 1 }).lean();
    const resolvedImages = await resolveLegacyPartIdsForImages(
      rawImages,
      new Map([[normalizeId(project._id), project]])
    );
    const permitted = resolvedImages.filter(image => [assignee, reviewer].every(person => coversImages(person, project, [image])));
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
  const projectIds = Array.from(new Set(jobs.map(job => normalizeId(job.projectId)).filter(Boolean)));
  const [rawImages, users, projects] = await Promise.all([
    Image.find({ _id: { $in: ids }, deletionPending: { $ne: true } }).select('projectId partId filename deletionPending').lean(),
    User.find({ _id: { $in: people } }).select('username role allowedProjects projectPermissions').lean(),
    Project.find({ _id: { $in: projectIds } }).select(PROJECT_ACCESS_SELECT).lean()
  ]);
  const byProject = new Map(projects.map(project => [normalizeId(project._id), project]));
  const images = await resolveLegacyPartIdsForImages(rawImages, byProject);
  const byImage = new Map(images.map(image => [normalizeId(image._id), image]));
  const byUser = new Map(users.map(user => [normalizeId(user._id), user]));
  const actorRole = normalizeRole(actor.role);
  const actorId = normalizeId(actor.userId);
  const visible = jobs.filter(job => {
    if (actorRole === 'admin') return true;
    const projectOrId = byProject.get(normalizeId(job.projectId)) || job.projectId;
    return (actorId === normalizeId(job.assigneeId) ||
      (actorRole === 'reviewer' && actorId === normalizeId(job.reviewerId))) &&
      job.imageIds.every(imgId => byImage.has(normalizeId(imgId))) &&
      coversImages(actor, projectOrId, job.imageIds.map(imgId => byImage.get(normalizeId(imgId))).filter(Boolean));
  });
  const scope = mode => {
    const batch = visible.filter(job => job.mode === mode);
    return { imageId: { $in: batch.flatMap(job => job.imageIds) }, userId: { $in: batch.map(job => job.assigneeId) } };
  };
  const cls = scope('classification'), seg = scope('segmentation');
  const [labels, masks] = await Promise.all([
    cls.imageId.$in.length ? Evaluation.find(cls).select('userId imageId finalLabels').lean() : [],
    seg.imageId.$in.length ? resolveSegmentationSummaries(Segmentation, seg) : []
  ]);
  const lookup = entries => new Map(entries.map(item => [normalizeId(item.userId) + ':' + normalizeId(item.imageId), item]));
  const records = { classification: lookup(labels), segmentation: lookup(masks) };
  return visible.map(job => {
    const owner = byUser.get(normalizeId(job.assigneeId)), reviewer = byUser.get(normalizeId(job.reviewerId));
    const projectOrId = byProject.get(normalizeId(job.projectId)) || job.projectId;
    const results = records[job.mode];
    const progress = progressFor(job, byImage, { get: imgId => results.get(normalizeId(job.assigneeId) + ':' + normalizeId(imgId)) });
    const items = job.imageIds.map(imgId => byImage.get(normalizeId(imgId)));
    const blocked = items.some(item => !item) || !['reviewer', 'admin'].includes(normalizeRole(reviewer?.role)) ||
      !coversImages(owner, projectOrId, items) || !coversImages(reviewer, projectOrId, items);
    const isOwner = actorId === normalizeId(job.assigneeId);
    const canReview = !isOwner && (actorRole === 'admin' || actorId === normalizeId(job.reviewerId));
    const assignedReviewer = actorId === normalizeId(job.reviewerId);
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
    const freshUser = await loadFreshUser(req.user);
    if (!freshUser) fail(403, 'Tài khoản không còn tồn tại.');
    const [detail] = await describeJobs([job], freshUser);
    if (!detail) fail(403, 'Bạn không có quyền xem công việc này.');
    if (detail.blocked && action !== 'cancel') fail(409, 'Ảnh hoặc quyền đã thay đổi. Hãy liên hệ quản trị viên.');
    const changes = transition(job, freshUser, action, note, detail.progress);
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
