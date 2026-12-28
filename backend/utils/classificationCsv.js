const { getImageDisplayName } = require('./imageFile');
const { normalizeId } = require('./projectAccess');

const compare = (a, b) => a.localeCompare(b, 'vi', { sensitivity: 'base' }) || a.localeCompare(b);

const csvField = (value) => {
  let text = value == null ? '' : String(value);
  // Quoting alone does not stop Excel from interpreting user-supplied text as a formula.
  if (/^[\t\r\n]|^\s*[=+@-]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
};

function serializeCsv(header, rows) {
  // UTF-8 BOM preserves Vietnamese in Excel.
  return '\uFEFF' + [header, ...rows].map((row) => row.map(csvField).join(',')).join('\r\n');
}

function normalizeClassificationEvaluations(evaluations, options = {}) {
  const {
    projectId = null,
    validProjectIds = null,
    requireValidProject = false
  } = options;
  const expectedProjectId = normalizeId(projectId);
  const validProjectIdSet = validProjectIds
    ? new Set(Array.from(validProjectIds, (id) => normalizeId(id)).filter(Boolean))
    : null;
  const deduped = new Map();

  for (const evaluation of evaluations || []) {
    const image = evaluation?.imageId;
    const imageId = normalizeId(image);
    const userId = normalizeId(evaluation?.userId);
    if (!image || typeof image !== 'object' || !String(image.filename || '').trim() || image.deletionPending || !imageId || !userId) {
      continue;
    }

    const evalProjectId = normalizeId(evaluation?.projectId);
    const imageProjectId = normalizeId(image?.projectId);
    if (requireValidProject && (evaluation?.projectId == null || !evalProjectId)) {
      continue;
    }
    if (evalProjectId && imageProjectId && evalProjectId !== imageProjectId) {
      continue;
    }
    if (expectedProjectId) {
      if ((evalProjectId && evalProjectId !== expectedProjectId) || (imageProjectId && imageProjectId !== expectedProjectId)) {
        continue;
      }
    }
    const resolvedProjectId = imageProjectId || evalProjectId;
    if (validProjectIdSet && (!resolvedProjectId || !validProjectIdSet.has(resolvedProjectId))) {
      continue;
    }

    const key = `${imageId}::${userId}`;
    const previous = deduped.get(key);
    const time = new Date(evaluation.evaluatedAt || 0).getTime() || 0;
    const recordId = normalizeId(evaluation._id);

    // The database enforces uniqueness, but older duplicate records must not inflate votes.
    if (!previous || time > previous.time || (time === previous.time && recordId > previous.recordId)) {
      const labels = Array.from(new Set(
        (Array.isArray(evaluation.finalLabels) ? evaluation.finalLabels : [])
          .filter((label) => typeof label === 'string')
          .map((label) => label.trim())
          .filter(Boolean)
      ));
      deduped.set(key, {
        image,
        imageId,
        imageName: getImageDisplayName(image),
        userId,
        projectId: resolvedProjectId,
        projectName: evaluation?.projectId && typeof evaluation.projectId === 'object' ? (evaluation.projectId.name || '') : '',
        labels,
        evaluatedAt: evaluation.evaluatedAt || null,
        time,
        recordId
      });
    }
  }

  // Filter empty labels after deduplication so a newer empty vote overrides an older non-empty vote.
  return Array.from(deduped.values()).filter((entry) => entry.labels.length > 0);
}

function classificationCsv(evaluations, usernames = new Map(), options = {}) {
  const format = options.format || 'stats';
  if (format !== 'stats' && format !== 'legacy') {
    throw new Error(`Unsupported classification CSV format: ${format}`);
  }

  const normalized = normalizeClassificationEvaluations(evaluations, {
    projectId: options.projectId || null,
    validProjectIds: options.validProjectIds || null,
    requireValidProject: Boolean(options.requireValidProject)
  });

  const images = new Map();
  const usedUsers = new Set();
  for (const entry of normalized) {
    if (!images.has(entry.imageId)) {
      images.set(entry.imageId, { id: entry.imageId, name: entry.imageName, users: new Map() });
    }
    images.get(entry.imageId).users.set(entry.userId, new Set(entry.labels));
    usedUsers.add(entry.userId);
  }

  const normalizedUsernames = new Map();
  if (usernames && typeof usernames.entries === 'function') {
    for (const [id, name] of usernames.entries()) {
      const normalizedKey = normalizeId(id);
      if (normalizedKey) normalizedUsernames.set(normalizedKey, name);
    }
  }

  const annotators = [...usedUsers].map((id) => ({ id, name: normalizedUsernames.get(id) || `Người dùng đã xóa (${id})` }))
    .sort((a, b) => compare(a.name, b.name) || compare(a.id, b.id));
  const nameCounts = new Map();
  annotators.forEach(({ name }) => nameCounts.set(name, (nameCounts.get(name) || 0) + 1));

  const fixedHeader = format === 'legacy'
    ? ['image', 'label']
    : ['image', 'label', 'image_id', 'image_annotator_count', 'label_annotator_count', 'label_vote_percent'];
  const usedHeaders = new Set(fixedHeader);
  const userHeaders = annotators.map(({ id, name }) => {
    let header = nameCounts.get(name) > 1 || usedHeaders.has(name) ? `${name} (${id})` : name;
    while (usedHeaders.has(header)) header += ` (${id})`;
    usedHeaders.add(header);
    return header;
  });
  const header = [...fixedHeader, ...userHeaders];
  const rows = [];
  for (const image of [...images.values()].sort((a, b) => compare(a.name, b.name) || compare(a.id, b.id))) {
    const voters = new Map();
    for (const [userId, labels] of image.users) {
      for (const label of labels) {
        if (!voters.has(label)) voters.set(label, new Set());
        voters.get(label).add(userId);
      }
    }
    for (const [label, users] of [...voters].sort(([a], [b]) => compare(a, b))) {
      const votes = annotators.map(({ id }) => users.has(id) ? 'x' : '');
      if (format === 'legacy') {
        rows.push([image.name, label, ...votes]);
      } else {
        rows.push([
          image.name, label, image.id, image.users.size, users.size,
          Number((100 * users.size / image.users.size).toFixed(1)),
          ...votes
        ]);
      }
    }
  }
  return { header, rows, csv: serializeCsv(header, rows) };
}

function userClassificationCsv(evaluations, username, options = {}) {
  const normalized = normalizeClassificationEvaluations(evaluations, {
    validProjectIds: options.validProjectIds || null,
    requireValidProject: options.requireValidProject ?? true
  });
  const sorted = [...normalized].sort((a, b) => compare(a.imageName, b.imageName) || compare(a.imageId, b.imageId));
  const annotatorName = username || 'unknown';
  const header = ['image', 'label', annotatorName];
  const rows = [];
  for (const entry of sorted) {
    for (const label of [...entry.labels].sort((a, b) => compare(a, b))) {
      rows.push([entry.imageName, label, 'x']);
    }
  }
  return { header, rows, csv: serializeCsv(header, rows) };
}

module.exports = {
  normalizeClassificationEvaluations,
  classificationCsv,
  userClassificationCsv,
  serializeCsv
};
