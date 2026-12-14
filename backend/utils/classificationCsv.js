const { getImageDisplayName } = require('./imageFile');

const compare = (a, b) => a.localeCompare(b, 'vi', { sensitivity: 'base' }) || a.localeCompare(b);
const idOf = (value) => value ? String(value._id || value) : '';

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

function classificationCsv(evaluations, usernames = new Map()) {
  const images = new Map();
  for (const evaluation of evaluations) {
    const image = evaluation.imageId;
    const imageId = idOf(image);
    const userId = idOf(evaluation.userId);
    if (!image?.filename || image.deletionPending || !imageId || !userId) continue;
    if (!images.has(imageId)) images.set(imageId, { id: imageId, name: getImageDisplayName(image), users: new Map() });
    const users = images.get(imageId).users;
    const previous = users.get(userId);
    const time = new Date(evaluation.evaluatedAt || 0).getTime() || 0;
    const recordId = idOf(evaluation._id);
    // The database enforces uniqueness, but older duplicate records must not inflate votes.
    if (!previous || time > previous.time || (time === previous.time && recordId > previous.recordId)) {
      users.set(userId, {
        time, recordId,
        labels: new Set((Array.isArray(evaluation.finalLabels) ? evaluation.finalLabels : []).filter((label) => typeof label === 'string').map((label) => label.trim()).filter(Boolean))
      });
    }
  }

  const usedUsers = new Set();
  for (const image of images.values()) {
    for (const [userId, value] of image.users) {
      if (!value.labels.size) image.users.delete(userId);
      else usedUsers.add(userId);
    }
  }
  const annotators = [...usedUsers].map((id) => ({ id, name: usernames.get(id) || `Người dùng đã xóa (${id})` }))
    .sort((a, b) => compare(a.name, b.name) || compare(a.id, b.id));
  const nameCounts = new Map();
  annotators.forEach(({ name }) => nameCounts.set(name, (nameCounts.get(name) || 0) + 1));
  const fixedHeader = ['image', 'label', 'image_id', 'image_annotator_count', 'label_annotator_count', 'label_vote_percent'];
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
    for (const [userId, { labels }] of image.users) {
      for (const label of labels) {
        if (!voters.has(label)) voters.set(label, new Set());
        voters.get(label).add(userId);
      }
    }
    for (const [label, users] of [...voters].sort(([a], [b]) => compare(a, b))) {
      rows.push([
        image.name, label, image.id, image.users.size, users.size,
        Number((100 * users.size / image.users.size).toFixed(1)),
        ...annotators.map(({ id }) => users.has(id) ? 'x' : '')
      ]);
    }
  }
  return { header, rows, csv: serializeCsv(header, rows) };
}

module.exports = { classificationCsv, serializeCsv };
