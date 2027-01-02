const mongoose = require('mongoose');
const Project = require('../../models/Project');
const AiModel = require('../../models/AiModel');
const Image = require('../../models/Image');
const Evaluation = require('../../models/Evaluation');
const User = require('../../models/User');
const AnnotationJob = require('../../models/AnnotationJob');
const { createHttpError } = require('./projectValidation');

const AI_MODEL_POPULATE_FIELDS = 'name dbVersion minioPath bucketName labelMap';

const isTransactionUnsupported = (error) =>
  /Transaction numbers are only allowed on a replica set member or mongos|Standalone topology does not support transactions/i.test(error?.message || '');

const findProjectByName = (name) => Project.findOne({ name });

const findProjectById = (projectId, selectFields = null) => (
  selectFields ? Project.findById(projectId).select(selectFields) : Project.findById(projectId)
);

const findAiModelById = (aiModelId) => AiModel.findById(aiModelId);

const createProjectDoc = async (projectData) => {
  const newProject = new Project(projectData);
  await newProject.save();
  await newProject.populate('aiModelId', AI_MODEL_POPULATE_FIELDS);
  return newProject;
};

const listProjectsByQuery = (query, selectFields = null) => {
  let pending = Project.find(query);
  if (selectFields) pending = pending.select(selectFields);
  return pending
    .populate('aiModelId', AI_MODEL_POPULATE_FIELDS)
    .sort({ createdAt: -1 });
};

const getProjectImagePartCounts = (projectIds) => Image.aggregate([
  { $match: { projectId: { $in: projectIds } } },
  { $group: { _id: { projectId: '$projectId', partId: '$partId' }, count: { $sum: 1 } } }
]);

const findProjectImagesForPartComputation = (projectIds) => Image.find({
  projectId: { $in: projectIds }
}).select('_id projectId partId uploadDate createdAt').lean();

const countProjectImages = (projectId) => Image.countDocuments({ projectId });

const findProjectImageParts = (projectId) => Image.find({ projectId }).select('_id partId');

const updateProjectById = (projectId, nextBody) => Project.findByIdAndUpdate(
  projectId,
  nextBody,
  { new: true }
).populate('aiModelId', AI_MODEL_POPULATE_FIELDS);

const updateProjectAndEvaluations = async (projectId, nextBody, migration) => {
  const query = { projectId, finalLabels: migration.from };
  const loadSnapshots = (session) => {
    const pending = Evaluation.find(query).lean();
    return session ? pending.session(session) : pending;
  };
  const updateEvaluations = async (session, snapshots) => {
    const options = session ? { session } : {};
    if (migration.type === 'rename') {
      await Evaluation.updateMany(query, [{
        $set: {
          finalLabels: {
            $map: {
              input: '$finalLabels',
              as: 'label',
              in: { $cond: [{ $eq: ['$$label', migration.from] }, migration.to, '$$label'] }
            }
          }
        }
      }], { ...options, updatePipeline: true });
    } else {
      await Evaluation.updateMany(query, { $pull: { finalLabels: migration.from } }, options);
      // An evaluation with no labels should return to the unlabelled state.
      for (let offset = 0; offset < snapshots.length; offset += 500) {
        const ids = snapshots.slice(offset, offset + 500).map((evaluation) => evaluation._id);
        await Evaluation.deleteMany({ _id: { $in: ids }, finalLabels: { $size: 0 } }, options);
      }
    }
  };
  const updateProject = (session) => Project.findByIdAndUpdate(
    projectId,
    nextBody,
    { new: true, ...(session ? { session } : {}) }
  ).populate('aiModelId', AI_MODEL_POPULATE_FIELDS);

  // Replica sets get a MongoDB transaction. The bundled single-node MongoDB
  // cannot run transactions, so it uses a serialized write with compensation.
  if (mongoose.connection.readyState === 1) {
    const session = await mongoose.startSession();
    try {
      let updated;
      await session.withTransaction(async () => {
        const snapshots = await loadSnapshots(session);
        await updateEvaluations(session, snapshots);
        updated = await updateProject(session);
        if (!updated) throw createHttpError(404, 'Không tìm thấy dự án!');
      });
      return updated;
    } catch (error) {
      if (!isTransactionUnsupported(error)) throw error;
    } finally {
      await session.endSession();
    }
  }

  const snapshots = await loadSnapshots();
  try {
    await updateEvaluations(undefined, snapshots);
    const updated = await updateProject();
    if (!updated) throw createHttpError(404, 'Không tìm thấy dự án!');
    return updated;
  } catch (error) {
    if (snapshots.length > 0) {
      try {
        await Evaluation.bulkWrite(snapshots.map((evaluation) => ({
          replaceOne: {
            filter: { _id: evaluation._id },
            replacement: evaluation,
            upsert: true
          }
        })), { ordered: false });
      } catch (restoreError) {
        console.error('Không khôi phục được kết quả gán nhãn sau lỗi cập nhật dự án:', restoreError);
      }
    }
    throw error;
  }
};

const revokeNonAdminProjectAccess = (projectObjectId) => User.updateMany(
  {
    role: { $ne: 'admin' },
    $or: [
      { allowedProjects: projectObjectId },
      { 'projectPermissions.projectId': projectObjectId }
    ]
  },
  {
    $pull: {
      allowedProjects: projectObjectId,
      projectPermissions: { projectId: projectObjectId }
    }
  }
);

const findNonAdminUsersWithProjectAccess = (projectObjectId) => User.find({
  role: { $ne: 'admin' },
  $or: [
    { allowedProjects: projectObjectId },
    { 'projectPermissions.projectId': projectObjectId }
  ]
}).select('_id allowedProjects projectPermissions').lean();

const hasBulkWriteErrors = (result) => {
  if (!result) return false;
  if (Array.isArray(result.writeErrors) && result.writeErrors.length > 0) return true;
  if (typeof result.getWriteErrors === 'function') {
    const errors = result.getWriteErrors();
    if (Array.isArray(errors) && errors.length > 0) return true;
  }
  return false;
};

const isBulkWriteConfirmed = (result, expectedCount) => {
  if (!result || result.acknowledged === false || result.ok === 0 || hasBulkWriteErrors(result)) {
    return false;
  }
  const matchedCount = result.matchedCount ?? result.nMatched;
  return matchedCount === expectedCount;
};

const restoreNonAdminProjectAccess = async (projectObjectId, userSnapshots) => {
  if (!Array.isArray(userSnapshots) || userSnapshots.length === 0) {
    return { confirmed: true, matchedCount: 0, expectedCount: 0 };
  }
  const ops = userSnapshots.map((snap) => {
    const setStage = {};
    if (snap.hadAllowedProject) {
      setStage.allowedProjects = {
        $cond: {
          if: { $in: [projectObjectId, { $ifNull: ['$allowedProjects', []] }] },
          then: '$allowedProjects',
          else: { $concatArrays: [{ $ifNull: ['$allowedProjects', []] }, [projectObjectId]] }
        }
      };
    }
    if (snap.permissionEntry) {
      setStage.projectPermissions = {
        $concatArrays: [
          {
            $filter: {
              input: { $ifNull: ['$projectPermissions', []] },
              cond: { $ne: ['$$this.projectId', projectObjectId] }
            }
          },
          [snap.permissionEntry]
        ]
      };
    }
    if (Object.keys(setStage).length === 0) return null;
    return {
      updateOne: {
        filter: { _id: snap._id },
        update: [{ $set: setStage }]
      }
    };
  }).filter(Boolean);
  if (ops.length === 0) {
    return { confirmed: true, matchedCount: 0, expectedCount: 0 };
  }
  const result = await User.bulkWrite(ops, { ordered: false });
  return {
    confirmed: isBulkWriteConfirmed(result, ops.length),
    matchedCount: result?.matchedCount ?? result?.nMatched ?? 0,
    expectedCount: ops.length
  };
};

const findProjectImagePartsLean = (projectId) => Image.find({ projectId }).select('_id partId uploadDate createdAt').lean();

const restoreProjectImageParts = async (imageSnapshots) => {
  if (!Array.isArray(imageSnapshots) || imageSnapshots.length === 0) {
    return { confirmed: true, matchedCount: 0, expectedCount: 0 };
  }
  const ops = imageSnapshots.map((img) => ({
    updateOne: {
      filter: { _id: img._id },
      update: { $set: { partId: img.partId ?? null } }
    }
  }));
  const result = await Image.bulkWrite(ops, { ordered: false });
  return {
    confirmed: isBulkWriteConfirmed(result, imageSnapshots.length),
    matchedCount: result?.matchedCount ?? result?.nMatched ?? 0,
    expectedCount: imageSnapshots.length
  };
};

const restoreProjectSnapshot = async (projectId, { setFields = {}, unsetFields = {} } = {}) => {
  const update = {};
  if (Object.keys(setFields).length > 0) update.$set = setFields;
  if (Object.keys(unsetFields).length > 0) update.$unset = unsetFields;
  if (Object.keys(update).length === 0) {
    return { confirmed: true, matchedCount: 1 };
  }
  const result = await Project.updateOne({ _id: projectId }, update);
  const matchedCount = result?.matchedCount ?? result?.nMatched ?? 0;
  const confirmed = Boolean(result && result.acknowledged !== false && result.ok !== 0 && matchedCount === 1);
  return { confirmed, matchedCount };
};

const grantUserProjectAccessAtomic = (userId, projectObjId, normalizedPartIds) => User.findByIdAndUpdate(
  userId,
  [
    {
      $set: {
        allowedProjects: {
          $cond: {
            if: { $in: [projectObjId, { $ifNull: ['$allowedProjects', []] }] },
            then: '$allowedProjects',
            else: { $concatArrays: [{ $ifNull: ['$allowedProjects', []] }, [projectObjId]] }
          }
        },
        projectPermissions: {
          $concatArrays: [
            {
              $filter: {
                input: { $ifNull: ['$projectPermissions', []] },
                cond: { $ne: ['$$this.projectId', projectObjId] }
              }
            },
            [{ projectId: projectObjId, partIds: normalizedPartIds }]
          ]
        }
      }
    }
  ],
  { returnDocument: 'before', updatePipeline: true }
).select('projectPermissions');

const findRefreshedUser = (userId) => User.findById(userId)
  .select('-password')
  .populate('allowedProjects', 'name')
  .populate('projectPermissions.projectId', 'name splitPercent splitRatios imagesPerPart evenPartCount');

const removeProjectFromUsers = async (projectId) => {
  await User.updateMany(
    { allowedProjects: projectId },
    { $pull: { allowedProjects: projectId } }
  );

  await User.updateMany(
    { 'projectPermissions.projectId': projectId },
    { $pull: { projectPermissions: { projectId } } }
  );
};

const deleteProjectJobs = (projectId) => AnnotationJob.deleteMany({ projectId });

const deleteProjectById = (projectId) => Project.findByIdAndDelete(projectId);

module.exports = {
  AI_MODEL_POPULATE_FIELDS,
  findProjectByName,
  findProjectById,
  findAiModelById,
  createProjectDoc,
  listProjectsByQuery,
  getProjectImagePartCounts,
  findProjectImagesForPartComputation,
  countProjectImages,
  findProjectImageParts,
  updateProjectById,
  updateProjectAndEvaluations,
  revokeNonAdminProjectAccess,
  findNonAdminUsersWithProjectAccess,
  restoreNonAdminProjectAccess,
  findProjectImagePartsLean,
  restoreProjectImageParts,
  restoreProjectSnapshot,
  grantUserProjectAccessAtomic,
  findRefreshedUser,
  deleteProjectJobs,
  removeProjectFromUsers,
  deleteProjectById
};
