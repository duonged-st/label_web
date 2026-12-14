// Loại file được phép upload
export const ACCEPTED_FILE_EXTENSIONS = ['.pt', '.pth', '.onnx', '.pb', '.h5', '.keras', '.safetensors', '.bin'];
export const ACCEPTED_FILE_TYPES = ['application/octet-stream', ...ACCEPTED_FILE_EXTENSIONS].join(',');

export const EMPTY_UPLOAD_FORM = {
  name: '',
  dbVersion: '',
  description: ''
};

export function validateModelFileExtension(file) {
  if (!file) return { valid: true, error: '' };
  const fileName = file.name.toLowerCase();
  const valid = ACCEPTED_FILE_EXTENSIONS.some((ext) => fileName.endsWith(ext));
  if (!valid) {
    return {
      valid: false,
      error: `Chỉ chấp nhận file: ${ACCEPTED_FILE_EXTENSIONS.join(', ')}. Bạn chọn: ${file.name}`
    };
  }
  return { valid: true, error: '' };
}

export function isJsonLabelFile(file) {
  if (!file) return true;
  return file.name.toLowerCase().endsWith('.json');
}

export function parseLabelMapInput(labelMapStr) {
  if (!labelMapStr || !labelMapStr.trim()) return null;
  const parsed = JSON.parse(labelMapStr);
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('Cấu hình nhãn phải là một JSON Object.');
  }
  return parsed;
}

export function parseLabelMapFileText(text) {
  const parsed = JSON.parse(text);
  if (Array.isArray(parsed)) {
    const mapObj = {};
    parsed.forEach((val, idx) => {
      mapObj[String(idx)] = String(val);
    });
    return mapObj;
  }
  if (typeof parsed === 'object' && parsed !== null) {
    return parsed;
  }
  throw new Error('JSON phải là Array hoặc Object.');
}

export function computeModelUsage(models, projects) {
  const usage = {};
  models.forEach((model) => {
    usage[String(model._id)] = [];
  });

  projects.forEach((project) => {
    const modelId = String(project?.aiModelId?._id || project?.aiModelId || '');
    if (!modelId) return;
    if (!usage[modelId]) usage[modelId] = [];
    usage[modelId].push(project.name);
  });

  return usage;
}

export function computeAssignmentDraft(projects) {
  const nextDraft = {};
  (Array.isArray(projects) ? projects : []).forEach((project) => {
    const modelId = String(project?.aiModelId?._id || project?.aiModelId || '');
    nextDraft[String(project._id)] = modelId;
  });
  return nextDraft;
}

export function getChangedProjectAssignments(projects, assignmentDraft) {
  return projects.filter((project) => {
    const projectId = String(project._id);
    const current = String(project?.aiModelId?._id || project?.aiModelId || '');
    const draft = String(assignmentDraft[projectId] || '');
    return current !== draft;
  });
}
