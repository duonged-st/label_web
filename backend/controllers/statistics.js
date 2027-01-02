const express = require('express');
const mongoose = require('mongoose');
const Evaluation = require('../models/Evaluation');
const Image = require('../models/Image');
const Project = require('../models/Project');
const Segmentation = require('../models/Segmentation');
const User = require('../models/User');
const { verifyAdmin } = require('../middleware/authmiddleware');
const { normalizeClassificationEvaluations } = require('../utils/classificationCsv');
const { reviewFor } = require('../utils/segmentationReview');
const { ANNOTATION_STATES, resolveAnnotationState, filterCompletedAnnotations } = require('../utils/segmentationState');
const { resolveSegmentationSummaries } = require('../utils/legacySegmentationCache');
const { normalizeId, getImagePartMap, getEffectiveProjectAccess } = require('../utils/projectAccess');
const { resolveTaskTypesForProjects } = require('../utils/projectTaskTypes');
const router = express.Router();

router.get('/statistics/segmentation', verifyAdmin, async (req, res) => {
  try {
    const projects = await Project.find().select('_id name taskTypes').sort({ createdAt: -1 }).lean();
    const taskTypesMap = await resolveTaskTypesForProjects(projects);
    const projectId = { $in: projects.map(({ _id }) => _id) };
    const [images, summaries] = await Promise.all([
      Image.aggregate([
        { $match: { projectId, deletionPending: { $ne: true } } },
        { $project: { projectId: 1, 'segmentationReview.status': 1, 'segmentationReview.snapshot': 1 } }
      ]),
      resolveSegmentationSummaries(Segmentation, { projectId })
    ]);
    const byImage = new Map();
    for (const item of summaries) {
      const key = String(item.imageId);
      if (!byImage.has(key)) byImage.set(key, []);
      byImage.get(key).push(item);
    }
    const projectStatistics = projects.map((project) => ({
      ...project,
      taskTypes: taskTypesMap.get(normalizeId(project._id)) || ['classification'],
      totalImages: 0,
      completedImages: 0,
      positiveImages: 0,
      negativeImages: 0,
      mixedNegativeImages: 0,
      counts: { unlabeled: 0, pending: 0, approved: 0, changes_requested: 0 }
    }));
    const byProject = new Map(projectStatistics.map((project) => [String(project._id), project]));
    for (const image of images) {
      const project = byProject.get(String(image.projectId));
      if (!project) continue;
      const completed = filterCompletedAnnotations(byImage.get(String(image._id)) || []);
      const { status } = reviewFor(image.segmentationReview, completed);
      project.totalImages++;
      project.counts[status]++;
      if (completed.length > 0) {
        project.completedImages++;
        const hasPos = completed.some((ann) => resolveAnnotationState(ann) === ANNOTATION_STATES.ANNOTATED);
        const hasNeg = completed.some((ann) => resolveAnnotationState(ann) === ANNOTATION_STATES.NEGATIVE);
        if (hasPos) project.positiveImages++;
        if (hasNeg && !hasPos) project.negativeImages++;
        if (hasNeg && hasPos) project.mixedNegativeImages++;
      }
    }
    res.json({ projectStatistics });
  } catch (error) {
    console.error('Lỗi lấy thống kê Segmentation:', error);
    res.status(500).json({ message: 'Không thể tải thống kê Segmentation.' });
  }
});

router.get('/statistics/dashboard', verifyAdmin, async (req, res) => {
  try {
    const projects = await Project.find().select('_id name taskTypes splitRatios splitPercent imagesPerPart evenPartCount partSequence +splitPending').sort({ createdAt: -1 }).lean();
    const taskTypesMap = await resolveTaskTypesForProjects(projects);
    const projectIds = projects.map((project) => project._id);
    const validProjectIds = new Set(projectIds.map(normalizeId));
    const images = projectIds.length > 0
      ? await Image.find({ projectId: { $in: projectIds }, deletionPending: { $ne: true } })
        .select('_id filename projectId partId uploadDate createdAt deletionPending')
        .lean()
      : [];

    const imagesById = new Map(images.map((imageDoc) => [normalizeId(imageDoc._id), imageDoc]));
    const imagesByProject = images.reduce((accumulator, imageDoc) => {
      const projectId = normalizeId(imageDoc.projectId);
      if (!accumulator.has(projectId)) {
        accumulator.set(projectId, []);
      }
      accumulator.get(projectId).push(imageDoc);
      return accumulator;
    }, new Map());

    const projectContexts = new Map();
    projects.forEach((project) => {
      const projectId = normalizeId(project._id);
      const projectImages = imagesByProject.get(projectId) || [];
      const { map: imagePartMap } = getImagePartMap(projectImages, project.splitRatios || [], project.splitPercent || 100, project.imagesPerPart || null, project.evenPartCount || null);
      const partCounts = {};

      projectImages.forEach((imageDoc) => {
        const partId = imagePartMap.get(String(imageDoc._id))?.partId;
        if (!partId) return;
        partCounts[partId] = (partCounts[partId] || 0) + 1;
      });

      projectContexts.set(projectId, {
        project,
        totalImages: projectImages.length,
        partCounts
      });
    });

    const users = await User.find().select('_id username role allowedProjects projectPermissions').lean();
    const usersById = new Map(users.map((user) => [normalizeId(user._id), user]));
    const assignedCountsByUserId = new Map();

    users.forEach((user) => {
      let totalAssigned = 0;

      projectContexts.forEach((projectContext) => {
        const access = getEffectiveProjectAccess(user, projectContext.project);
        if (!access.hasAccess || access.source === 'admin') return;
        totalAssigned += access.partIds.reduce((sum, partId) => sum + (projectContext.partCounts[partId] || 0), 0);
      });

      assignedCountsByUserId.set(normalizeId(user._id), totalAssigned);
    });

    const rawEvaluations = projectIds.length > 0
      ? await Evaluation.find({ projectId: { $in: projectIds } })
        .select('imageId userId projectId finalLabels evaluatedAt')
        .lean()
      : [];
    const attachedEvaluations = rawEvaluations.map((ev) => ({
      ...ev,
      imageId: imagesById.get(normalizeId(ev.imageId)) || null
    }));
    const normalized = normalizeClassificationEvaluations(attachedEvaluations, { validProjectIds });

    const totalEvaluated = new Set(normalized.map((entry) => entry.imageId)).size;
    const userLabeledImages = new Map();
    const entriesByProject = new Map();
    for (const entry of normalized) {
      if (!userLabeledImages.has(entry.userId)) userLabeledImages.set(entry.userId, new Set());
      userLabeledImages.get(entry.userId).add(entry.imageId);
      if (!entriesByProject.has(entry.projectId)) entriesByProject.set(entry.projectId, []);
      entriesByProject.get(entry.projectId).push(entry);
    }

    const enrichedUserStats = Array.from(userLabeledImages.entries())
      .filter(([userId]) => usersById.has(userId))
      .map(([userId, imageIds]) => {
        const user = usersById.get(userId);
        const totalLabeled = imageIds.size;
        const totalAssigned = assignedCountsByUserId.get(userId) || 0;
        const productivityPercent = totalAssigned > 0
          ? Number(((totalLabeled / totalAssigned) * 100).toFixed(1))
          : 0;

        return {
          userId,
          userName: user.username,
          totalLabeled,
          totalAssigned,
          productivityPercent
        };
      })
      .sort((left, right) => {
        if (right.productivityPercent !== left.productivityPercent) {
          return right.productivityPercent - left.productivityPercent;
        }
        return right.totalLabeled - left.totalLabeled;
      });

    const projectStats = projects.map((p) => {
      const projectId = normalizeId(p._id);
      const totalImages = (imagesByProject.get(projectId) || []).length;
      const projectEntries = entriesByProject.get(projectId) || [];
      const labeledImages = new Set(projectEntries.map((entry) => entry.imageId)).size;
      const labelCounts = {};
      let totalLabels = 0;
      projectEntries.forEach((entry) => {
        entry.labels.forEach((label) => {
          labelCounts[label] = (labelCounts[label] || 0) + 1;
          totalLabels++;
        });
      });
      const labelDistribution = Object.entries(labelCounts).map(([label, count]) => ({
        label,
        percentage: totalLabels > 0 ? ((count / totalLabels) * 100).toFixed(1) : 0
      })).sort((a, b) => Number(b.percentage) - Number(a.percentage) || (labelCounts[b.label] - labelCounts[a.label]) || a.label.localeCompare(b.label, 'vi', { sensitivity: 'base' }));
      return {
        _id: p._id,
        name: p.name,
        taskTypes: taskTypesMap.get(projectId) || ['classification'],
        totalImages,
        labeledImages,
        unlabeledImages: Math.max(0, totalImages - labeledImages),
        labelDistribution
      };
    });
    res.status(200).json({
      totalLabeledImages: totalEvaluated,
      userStatistics: enrichedUserStats,
      projectStatistics: projectStats
    });
  } catch (error) {
    console.error('Lỗi khi lấy thống kê:', error);
    res.status(500).json({ message: 'Lỗi server khi thống kê dữ liệu' });
  }
});

router.get('/statistics/user/:userId', verifyAdmin, async (req, res) => {
  try {
    const { userId } = req.params;
    if (!mongoose.isValidObjectId(userId)) {
      return res.status(400).json({ message: 'Mã người dùng không hợp lệ!' });
    }
    const normalizedUserId = normalizeId(userId);

    const user = await User.findById(normalizedUserId).select('username').lean();
    if (!user) {
      return res.status(404).json({ message: 'Không tìm thấy người dùng.' });
    }

    const evaluations = await Evaluation.find({ userId: normalizedUserId })
      .populate({ path: 'imageId', select: 'filename storageKey path projectId uploadDate createdAt deletionPending', match: { deletionPending: { $ne: true } } })
      .populate({ path: 'projectId', select: '_id name' })
      .select('imageId userId projectId finalLabels evaluatedAt')
      .lean();

    const normalized = normalizeClassificationEvaluations(evaluations, { requireValidProject: true })
      .sort((a, b) => (b.time - a.time) || b.recordId.localeCompare(a.recordId));

    const enrichedEvaluations = normalized.map((entry) => ({
      imageId: entry.image._id,
      filename: entry.imageName,
      path: `/api/images/${entry.image._id}/file`,
      projectName: entry.projectName || 'Unknown Project',
      finalLabels: entry.labels,
      evaluatedAt: entry.evaluatedAt
    }));

    res.status(200).json({
      userName: user.username,
      evaluations: enrichedEvaluations
    });
  } catch (error) {
    console.error('Lỗi khi lấy chi tiết người dùng:', error);
    res.status(500).json({ message: 'Lỗi server khi lấy chi tiết người dùng' });
  }
});

module.exports = router;
