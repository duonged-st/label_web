const AiModel = require('../../models/AiModel');
const Project = require('../../models/Project');
const Image = require('../../models/Image');
const { normalizeRole } = require('../../middleware/authmiddleware');
const { SPLIT_PENDING_MESSAGE, getAccessibleProjectIds, getEffectiveProjectAccess } = require('../../utils/projectAccess');
const { loadFreshUser } = require('../../utils/freshUser');
const { canUserAccessImage } = require('../../utils/imageParts');
const { getImageObjectName } = require('../../utils/imageFile');
const { createHttpError } = require('../../utils/httpError');
const { callAiService } = require('./aiServiceClient');
const {
  ACCEPTED_MODEL_EXTENSIONS,
  MINIO_BUCKET,
  normalizeLabelMap,
  labelObjectName,
  ensureBucket,
  putModelLabels,
  removeObjectSafe,
  uploadModelToStorage,
  parseUploadedLabelFile
} = require('./modelStorage');

async function uploadAiModel({ name, dbVersion, description, file, labelFile }) {
  if (!name || !dbVersion) {
    throw createHttpError(400, 'Thiếu name hoặc dbVersion.');
  }

  if (!file) {
    throw createHttpError(400, 'Vui lòng chọn file model.');
  }

  const fileName = String(file.originalname || '').toLowerCase();
  if (!ACCEPTED_MODEL_EXTENSIONS.some((ext) => fileName.endsWith(ext))) {
    throw createHttpError(
      400,
      `Đuôi file không hợp lệ. Chỉ chấp nhận các đuôi: ${ACCEPTED_MODEL_EXTENSIONS.join(', ')}`
    );
  }

  let labelMap = null;
  if (labelFile) {
    try {
      labelMap = parseUploadedLabelFile(labelFile);
    } catch (err) {
      throw createHttpError(400, 'Lỗi parse file label.json: ' + err.message);
    }
  }

  const { minioPath, bucketName } = await uploadModelToStorage(file, labelMap);

  return AiModel.create({
    name: String(name).trim(),
    dbVersion: String(dbVersion).trim(),
    minioPath,
    bucketName,
    originalFileName: file.originalname,
    fileSize: file.size,
    description: description ? String(description).trim() : '',
    labelMap
  });
}

async function listAiModels() {
  return AiModel.find().sort({ createdAt: -1 });
}

async function getAiModelStatus(modelId, user) {
  const aiModel = await AiModel.findById(modelId);
  if (!aiModel) {
    throw createHttpError(404, 'Không tìm thấy AI model.', { body: { loaded: false, message: 'Không tìm thấy AI model.' } });
  }

  if (normalizeRole(user.role) !== 'admin') {
    const accessibleProjects = await Project.find({
      aiModelId: aiModel._id,
      _id: { $in: getAccessibleProjectIds(user) }
    }).select('_id splitPercent splitRatios imagesPerPart evenPartCount partSequence +splitPending');
    const accessList = accessibleProjects.map((project) => getEffectiveProjectAccess(user, project));
    if (!accessList.some((access) => access.hasAccess)) {
      const anyPending = accessList.some((access) => access.source === 'split_pending');
      throw createHttpError(403, anyPending ? SPLIT_PENDING_MESSAGE : 'Bạn không có quyền xem model này.', {
        body: { loaded: false, message: anyPending ? SPLIT_PENDING_MESSAGE : 'Bạn không có quyền xem model này.' }
      });
    }
  }

  const result = await callAiService('/health', undefined, { method: 'GET' });
  if (!result.ok) {
    return {
      status: result.status,
      body: {
        loaded: false,
        message: result.data?.message || 'Không thể kiểm tra trạng thái AI service.'
      }
    };
  }

  return {
    status: 200,
    body: {
      id: String(aiModel._id),
      loaded: Boolean(result.data?.models?.[aiModel.minioPath]),
      activeSlots: result.data?.active_slots || 0
    }
  };
}

async function getAiModelById(modelId) {
  const aiModel = await AiModel.findById(modelId);
  if (!aiModel) {
    throw createHttpError(404, 'Không tìm thấy AI model.');
  }
  return aiModel;
}

async function updateAiModel(modelId, { name, dbVersion, description, labelMap }) {
  const aiModel = await AiModel.findById(modelId);
  if (!aiModel) {
    throw createHttpError(404, 'Không tìm thấy AI model.');
  }

  const nextBody = {};

  if (name !== undefined) nextBody.name = String(name).trim();
  if (dbVersion !== undefined) nextBody.dbVersion = String(dbVersion).trim();
  if (description !== undefined) nextBody.description = String(description).trim();

  if (labelMap !== undefined) {
    const bucketName = aiModel.bucketName || MINIO_BUCKET;
    if (labelMap === null) {
      nextBody.labelMap = null;
      await removeObjectSafe(bucketName, labelObjectName(aiModel.minioPath), {
        errorMessage: 'Lỗi xóa companion label trên MinIO:'
      });
    } else if (typeof labelMap === 'object') {
      nextBody.labelMap = normalizeLabelMap(labelMap);
      await ensureBucket(bucketName);
      await putModelLabels(bucketName, aiModel.minioPath, nextBody.labelMap);
    } else {
      throw createHttpError(400, 'labelMap phải là một JSON Object.');
    }
  }

  return AiModel.findByIdAndUpdate(modelId, nextBody, { new: true });
}

async function deleteAiModel(modelId) {
  const deleted = await AiModel.findById(modelId);
  if (!deleted) {
    throw createHttpError(404, 'Không tìm thấy AI model.');
  }

  const bucketName = deleted.bucketName || MINIO_BUCKET;
  await removeObjectSafe(bucketName, deleted.minioPath, { throwOnError: true });
  await removeObjectSafe(bucketName, labelObjectName(deleted.minioPath), {
    errorMessage: 'Lỗi xóa companion label file trên MinIO:'
  });

  await Project.updateMany(
    { aiModelId: deleted._id },
    { $set: { aiModelId: null } }
  );

  await AiModel.deleteOne({ _id: deleted._id });
}

async function loadAiModel(modelId) {
  const aiModel = await AiModel.findById(modelId);
  if (!aiModel) {
    throw createHttpError(404, 'Không tìm thấy AI model.');
  }

  return callAiService('/load-model', { minio_path: aiModel.minioPath });
}

async function unloadAiModel(modelId) {
  const aiModel = await AiModel.findById(modelId);
  if (!aiModel) {
    throw createHttpError(404, 'Không tìm thấy AI model.');
  }

  return callAiService('/unload-model', { minio_path: aiModel.minioPath });
}

async function predictWithAiModel(modelId, imageId, user) {
  if (!imageId) {
    throw createHttpError(400, 'Thiếu imageId.');
  }

  const aiModel = await AiModel.findById(modelId);
  if (!aiModel) {
    throw createHttpError(404, 'Không tìm thấy AI model.');
  }

  const image = await Image.findById(imageId);
  if (!image || image.deletionPending) {
    throw createHttpError(404, 'Không tìm thấy ảnh.');
  }

  const freshUser = await loadFreshUser(user);
  if (!freshUser) {
    throw createHttpError(403, 'Tài khoản không còn tồn tại.');
  }

  const project = await Project.findOne({ _id: image.projectId, aiModelId: aiModel._id })
    .select('labels splitPercent splitRatios imagesPerPart evenPartCount partSequence +splitPending');
  if (!project) {
    throw createHttpError(403, 'Model không được gán cho dự án của ảnh này.');
  }

  const access = getEffectiveProjectAccess(freshUser, project);
  if (access.source === 'split_pending') {
    throw createHttpError(403, SPLIT_PENDING_MESSAGE);
  }
  if (!(await canUserAccessImage(freshUser, project, image))) {
    throw createHttpError(403, 'Bạn không có quyền dự đoán cho ảnh này.');
  }

  const imageKey = getImageObjectName(image);
  if (!imageKey) {
    throw createHttpError(404, 'Không tìm thấy tệp ảnh.');
  }

  return callAiService('/predict', {
    minio_path: aiModel.minioPath,
    image_key: imageKey,
    // Always use the labels of the image's project, never client-supplied labels.
    class_names: Array.isArray(project.labels) && project.labels.length > 0
      ? project.labels
      : undefined
  });
}

async function assignProjectAiModel(projectId, aiModelId) {
  if (aiModelId) {
    const aiModel = await AiModel.findById(aiModelId);
    if (!aiModel) {
      throw createHttpError(404, 'Không tìm thấy AI model.');
    }
  }

  const updatedProject = await Project.findByIdAndUpdate(
    projectId,
    { aiModelId: aiModelId || null },
    { new: true }
  ).populate('aiModelId', 'name dbVersion minioPath bucketName labelMap');

  if (!updatedProject) {
    throw createHttpError(404, 'Không tìm thấy dự án.');
  }

  return updatedProject;
}

module.exports = {
  uploadAiModel,
  listAiModels,
  getAiModelStatus,
  getAiModelById,
  updateAiModel,
  deleteAiModel,
  loadAiModel,
  unloadAiModel,
  predictWithAiModel,
  assignProjectAiModel
};
