const { buildProjectParts, normalizeSplitRatios } = require('../../utils/projectAccess');
const {
  ALLOWED_PROJECT_TASK_TYPES,
  DEFAULT_NEW_PROJECT_TASK_TYPES,
  normalizeStoredTaskTypes,
  validateTaskTypes,
  resolveProjectTaskTypes
} = require('../../utils/projectTaskTypes');

const { createHttpError } = require('../../utils/httpError');

const validateLabels = (labels) => {
  if (!Array.isArray(labels)) throw createHttpError(400, 'Danh sách nhãn phải là một mảng.');
  const normalized = labels.map((label) => {
    if (typeof label !== 'string' || !label.trim()) {
      throw createHttpError(400, 'Mỗi nhãn phải là một tên không rỗng.');
    }
    return label.trim();
  });
  if (new Set(normalized).size !== normalized.length) {
    throw createHttpError(400, 'Tên nhãn trong dự án không được trùng nhau.');
  }
  return normalized;
};

const planLabelUpdate = (currentLabels, requestedLabels, change) => {
  const nextLabels = validateLabels(requestedLabels);
  const current = Array.isArray(currentLabels) ? currentLabels : [];
  if (change === undefined) {
    if (current.some((label) => !nextLabels.includes(label))) {
      throw createHttpError(400, 'Đổi hoặc xóa nhãn cần chỉ rõ thao tác để cập nhật kết quả gán nhãn.');
    }
    return { nextLabels, migration: null };
  }

  if (
    !change || typeof change !== 'object' || Array.isArray(change) ||
    !['rename', 'delete'].includes(change.type) ||
    typeof change.from !== 'string' || !current.includes(change.from)
  ) {
    throw createHttpError(409, 'Nhãn đã thay đổi. Vui lòng tải lại dự án rồi thử lại.');
  }
  if (change.type === 'rename' && (typeof change.to !== 'string' || !change.to.trim())) {
    throw createHttpError(400, 'Vui lòng nhập tên nhãn mới.');
  }

  const to = change.type === 'rename' ? change.to.trim() : null;
  const expected = change.type === 'rename'
    ? current.map((label) => (label === change.from ? to : label))
    : current.filter((label) => label !== change.from);
  if (
    JSON.stringify(nextLabels) !== JSON.stringify(expected) ||
    (change.type === 'rename' && (to === change.from || current.includes(to)))
  ) {
    throw createHttpError(409, 'Danh sách nhãn đã thay đổi. Vui lòng tải lại dự án rồi thử lại.');
  }
  return { nextLabels, migration: { type: change.type, from: change.from, to } };
};

const validateSplitRatios = (splitRatios) => {
  if (!Array.isArray(splitRatios) || splitRatios.length === 0) {
    return { valid: false, message: 'Vui lòng cấu hình ít nhất một phần cho dự án.' };
  }

  const normalized = splitRatios.map((ratio) => Number(ratio));
  const invalid = normalized.find(
    (ratio) => !Number.isInteger(ratio) || ratio < 10 || ratio > 100 || ratio % 10 !== 0
  );
  if (invalid !== undefined) {
    return { valid: false, message: 'Mỗi phần phải là bội số của 10, từ 10% đến 100%.' };
  }

  const sum = normalized.reduce((total, ratio) => total + ratio, 0);
  if (sum !== 100) {
    return { valid: false, message: 'Tổng tỉ lệ các phần phải bằng 100%.' };
  }

  return { valid: true, ratios: normalized };
};

const validateSplitPercent = (value) => {
  const sp = Number(value);
  if (!Number.isInteger(sp) || sp < 10 || sp > 100 || sp % 10 !== 0) {
    throw createHttpError(400, 'Tỉ lệ chia phải từ 10 đến 100 và tăng theo bước 10%.');
  }
  return sp;
};

const validateImagesPerPart = (value) => {
  const ipp = Number(value);
  if (!Number.isInteger(ipp) || ipp < 1) {
    throw createHttpError(400, 'Số ảnh/phần phải là số nguyên dương.');
  }
  return ipp;
};

const isActiveImagesPerPart = (value) =>
  value !== null && value !== undefined && value !== false && value !== 0;

const parseStrictEvenPartCount = (value) => {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 1 && value <= 100 ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!/^\d+$/.test(trimmed)) return null;
    const parsed = Number(trimmed);
    return Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= 100 ? parsed : null;
  }
  return null;
};

const validateEvenPartCount = (value) => {
  const parsed = parseStrictEvenPartCount(value);
  if (parsed === null) {
    throw createHttpError(400, 'Số phần chia đều phải là số nguyên từ 1 đến 100.');
  }
  return parsed;
};

const isActiveEvenPartCount = (value) =>
  value !== null && value !== undefined && value !== false && value !== 0;

const parseStrictMinSegmentationRaters = (value) => {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 1 && value <= 50 ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!/^\d+$/.test(trimmed)) return null;
    const parsed = Number(trimmed);
    return Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= 50 ? parsed : null;
  }
  return null;
};

const normalizeMinSegmentationRaters = (value) => {
  return parseStrictMinSegmentationRaters(value) ?? 1;
};

const validateMinSegmentationRaters = (value) => {
  const parsed = parseStrictMinSegmentationRaters(value);
  if (parsed === null) {
    throw createHttpError(400, 'Số người gán Segmentation tối thiểu phải là số nguyên từ 1 đến 50.');
  }
  return parsed;
};

const normalizeCreateSplitConfig = (splitRatios, splitPercent) => {
  let finalSplitRatios = [100];
  let finalSplitPercent = 100;

  if (splitRatios !== undefined && Array.isArray(splitRatios) && splitRatios.length > 0) {
    const ratioCheck = validateSplitRatios(splitRatios);
    if (!ratioCheck.valid) {
      throw createHttpError(400, ratioCheck.message);
    }
    finalSplitRatios = ratioCheck.ratios;
    finalSplitPercent = ratioCheck.ratios[0] || 100;
  } else if (splitPercent !== undefined) {
    finalSplitPercent = validateSplitPercent(splitPercent);
    finalSplitRatios = normalizeSplitRatios([], finalSplitPercent);
  }

  return {
    splitPercent: finalSplitPercent,
    splitRatios: finalSplitRatios
  };
};

const parseUpdateSplitConfig = (nextBody) => {
  let splitConfigChanged = false;

  if (nextBody.splitPercent !== undefined) {
    nextBody.splitPercent = validateSplitPercent(nextBody.splitPercent);
    splitConfigChanged = true;
  }

  if (nextBody.splitRatios !== undefined) {
    // Allow empty array when using imagesPerPart mode
    if (Array.isArray(nextBody.splitRatios) && nextBody.splitRatios.length === 0) {
      nextBody.splitRatios = [];
      splitConfigChanged = true;
    } else {
      const ratioCheck = validateSplitRatios(nextBody.splitRatios);
      if (!ratioCheck.valid) {
        throw createHttpError(400, ratioCheck.message);
      }
      nextBody.splitRatios = ratioCheck.ratios;
      splitConfigChanged = true;
    }
  }

  if (nextBody.imagesPerPart !== undefined && nextBody.imagesPerPart !== null) {
    nextBody.imagesPerPart = validateImagesPerPart(nextBody.imagesPerPart);
    splitConfigChanged = true;
  } else if (nextBody.imagesPerPart === null) {
    nextBody.imagesPerPart = null;
    splitConfigChanged = true;
  }

  if (nextBody.evenPartCount !== undefined && nextBody.evenPartCount !== null) {
    nextBody.evenPartCount = validateEvenPartCount(nextBody.evenPartCount);
    splitConfigChanged = true;
  } else if (nextBody.evenPartCount === null) {
    nextBody.evenPartCount = null;
    splitConfigChanged = true;
  }

  // Keep splitRatios and splitPercent synchronized regardless of which field the caller provided.
  if (Array.isArray(nextBody.splitRatios) && nextBody.splitRatios.length > 0) {
    nextBody.splitPercent = nextBody.splitRatios[0] || 100;
  } else if (nextBody.splitPercent !== undefined && nextBody.splitRatios === undefined) {
    nextBody.splitRatios = normalizeSplitRatios([], nextBody.splitPercent);
  }

  return splitConfigChanged;
};

const getEffectiveSplitConfig = (doc = {}) => {
  if (isActiveImagesPerPart(doc?.imagesPerPart)) {
    const ipp = Number(doc.imagesPerPart);
    if (Number.isInteger(ipp) && ipp >= 1) {
      return {
        mode: 'imageCount',
        imagesPerPart: ipp,
        evenPartCount: null,
        splitRatios: [],
        splitPercent: doc?.splitPercent ?? 100
      };
    }
  }

  if (isActiveEvenPartCount(doc?.evenPartCount)) {
    const epc = parseStrictEvenPartCount(doc.evenPartCount);
    if (epc !== null) {
      return {
        mode: 'evenParts',
        imagesPerPart: null,
        evenPartCount: epc,
        splitRatios: [],
        splitPercent: doc?.splitPercent ?? 100
      };
    }
  }

  const effectiveRatios = normalizeSplitRatios(doc?.splitRatios, doc?.splitPercent ?? 100);
  return {
    mode: 'percentage',
    imagesPerPart: null,
    evenPartCount: null,
    splitRatios: effectiveRatios,
    splitPercent: effectiveRatios[0] || 100
  };
};

const areEffectiveSplitConfigsEqual = (left, right) => {
  if (!left || !right || left.mode !== right.mode) return false;
  if (left.mode === 'imageCount') {
    return left.imagesPerPart === right.imagesPerPart;
  }
  if (left.mode === 'evenParts') {
    return left.evenPartCount === right.evenPartCount;
  }
  const leftRatios = left.splitRatios || [];
  const rightRatios = right.splitRatios || [];
  return leftRatios.length === rightRatios.length &&
    leftRatios.every((ratio, index) => ratio === rightRatios[index]);
};

const resolveUpdateSplitConfig = (nextBody = {}, existingProject = {}) => {
  const explicitlyImageCount = isActiveImagesPerPart(nextBody.imagesPerPart);
  const explicitlyEvenParts = isActiveEvenPartCount(nextBody.evenPartCount);
  const explicitlyPercentage = nextBody.evenPartCount === null && nextBody.imagesPerPart === null
    || (Array.isArray(nextBody.splitRatios) && nextBody.splitRatios.length > 0)
    || nextBody.splitPercent !== undefined;

  const useImagesPerPart = explicitlyImageCount
    ? nextBody.imagesPerPart
    : (explicitlyEvenParts || nextBody.imagesPerPart === null ? null : (existingProject.imagesPerPart ?? null));

  if (isActiveImagesPerPart(useImagesPerPart)) {
    const ipp = validateImagesPerPart(useImagesPerPart);
    let syncedSplitRatios;
    let syncedSplitPercent;

    if (Array.isArray(nextBody.splitRatios) && nextBody.splitRatios.length > 0) {
      const ratioCheck = validateSplitRatios(nextBody.splitRatios);
      if (!ratioCheck.valid) {
        throw createHttpError(400, ratioCheck.message);
      }
      syncedSplitRatios = ratioCheck.ratios;
      syncedSplitPercent = ratioCheck.ratios[0] || 100;
    } else if (nextBody.splitPercent !== undefined) {
      syncedSplitPercent = validateSplitPercent(nextBody.splitPercent);
      if (nextBody.splitRatios === undefined) {
        syncedSplitRatios = normalizeSplitRatios([], syncedSplitPercent);
      } else if (Array.isArray(nextBody.splitRatios) && nextBody.splitRatios.length === 0) {
        syncedSplitRatios = [];
      }
    } else if (Array.isArray(nextBody.splitRatios) && nextBody.splitRatios.length === 0) {
      syncedSplitRatios = [];
    }

    return {
      effective: {
        mode: 'imageCount',
        imagesPerPart: ipp,
        evenPartCount: null,
        splitRatios: [],
        splitPercent: syncedSplitPercent ?? existingProject.splitPercent ?? 100
      },
      persistFields: {
        imagesPerPart: ipp,
        evenPartCount: null,
        ...(syncedSplitRatios !== undefined ? { splitRatios: syncedSplitRatios } : {}),
        ...(syncedSplitPercent !== undefined ? { splitPercent: syncedSplitPercent } : {})
      }
    };
  }

  const useEvenPartCount = explicitlyEvenParts
    ? nextBody.evenPartCount
    : (nextBody.evenPartCount === null || explicitlyPercentage ? null : (existingProject.evenPartCount ?? null));

  if (isActiveEvenPartCount(useEvenPartCount)) {
    const epc = validateEvenPartCount(useEvenPartCount);
    return {
      effective: {
        mode: 'evenParts',
        imagesPerPart: null,
        evenPartCount: epc,
        splitRatios: [],
        splitPercent: existingProject.splitPercent ?? 100
      },
      persistFields: {
        imagesPerPart: null,
        evenPartCount: epc,
        splitRatios: []
      }
    };
  }

  if (Array.isArray(nextBody.splitRatios) && nextBody.splitRatios.length === 0) {
    throw createHttpError(400, 'Vui lòng cấu hình ít nhất một phần cho dự án.');
  }

  let effectiveRatios;
  if (nextBody.splitRatios !== undefined) {
    const ratioCheck = validateSplitRatios(nextBody.splitRatios);
    if (!ratioCheck.valid) {
      throw createHttpError(400, ratioCheck.message);
    }
    effectiveRatios = ratioCheck.ratios;
  } else if (nextBody.splitPercent !== undefined) {
    const sp = validateSplitPercent(nextBody.splitPercent);
    effectiveRatios = normalizeSplitRatios([], sp);
  } else {
    effectiveRatios = normalizeSplitRatios(
      existingProject.splitRatios,
      existingProject.splitPercent ?? 100
    );
  }

  const effectiveSplitPercent = effectiveRatios[0] || 100;
  return {
    effective: {
      mode: 'percentage',
      imagesPerPart: null,
      evenPartCount: null,
      splitRatios: effectiveRatios,
      splitPercent: effectiveSplitPercent
    },
    persistFields: {
      imagesPerPart: null,
      evenPartCount: null,
      splitRatios: effectiveRatios,
      splitPercent: effectiveSplitPercent
    }
  };
};

const assertSplitFeasible = (imagesCount, nextBody, existingProject = {}) => {
  if (!Number.isInteger(imagesCount) || imagesCount < 1) {
    throw createHttpError(400, 'Không đủ ảnh để chia theo cấu hình phần.');
  }

  const { effective } = resolveUpdateSplitConfig(nextBody, existingProject);
  if (effective.mode === 'imageCount') {
    const parts = buildProjectParts(imagesCount, [], 100, effective.imagesPerPart, null);
    if (!Array.isArray(parts) || parts.length < 1 || parts.some((part) => (part.endIndex - part.startIndex) <= 0)) {
      throw createHttpError(400, 'Không đủ ảnh để chia theo cấu hình phần.');
    }
    return;
  }

  if (effective.mode === 'evenParts') {
    if (effective.evenPartCount > imagesCount) {
      throw createHttpError(400, 'Không đủ ảnh để chia theo số phần đã chọn.');
    }
    const parts = buildProjectParts(imagesCount, [], 100, null, effective.evenPartCount);
    if (
      !Array.isArray(parts) ||
      parts.length !== effective.evenPartCount ||
      parts.some((part) => (part.endIndex - part.startIndex) <= 0)
    ) {
      throw createHttpError(400, 'Không đủ ảnh để chia theo số phần đã chọn.');
    }
    return;
  }

  const parts = buildProjectParts(imagesCount, effective.splitRatios, effective.splitPercent, null, null);
  if (
    !Array.isArray(parts) ||
    parts.length !== effective.splitRatios.length ||
    parts.some((part) => (part.endIndex - part.startIndex) <= 0)
  ) {
    throw createHttpError(400, 'Không đủ ảnh để chia theo cấu hình phần.');
  }
};

module.exports = {
  ALLOWED_PROJECT_TASK_TYPES,
  DEFAULT_NEW_PROJECT_TASK_TYPES,
  normalizeStoredTaskTypes,
  validateTaskTypes,
  resolveProjectTaskTypes,
  createHttpError,
  validateLabels,
  planLabelUpdate,
  validateSplitRatios,
  validateEvenPartCount,
  normalizeMinSegmentationRaters,
  validateMinSegmentationRaters,
  normalizeCreateSplitConfig,
  parseUpdateSplitConfig,
  getEffectiveSplitConfig,
  areEffectiveSplitConfigsEqual,
  resolveUpdateSplitConfig,
  assertSplitFeasible
};
