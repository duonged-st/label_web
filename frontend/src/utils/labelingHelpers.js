export function filterImagesByStatus(images, filterMode = 'all', isLabeledFn = (img) => img?.status === 'Đã gán') {
  const list = Array.isArray(images) ? images : [];
  if (filterMode === 'labeled') return list.filter((img) => Boolean(isLabeledFn(img)));
  if (filterMode === 'unlabeled') return list.filter((img) => !isLabeledFn(img));
  return list;
}

export function findNextImageId(
  images,
  currentImageId,
  { preferUnlabeled = true, isLabeledFn = (img) => img?.status === 'Đã gán' } = {}
) {
  const list = Array.isArray(images) ? images : [];
  if (list.length === 0) return null;

  const currentIdx = list.findIndex((img) => String(img._id) === String(currentImageId));
  const after = currentIdx >= 0 ? list.slice(currentIdx + 1) : list;
  const before = currentIdx > 0 ? list.slice(0, currentIdx) : [];

  if (preferUnlabeled) {
    const nextUnlabeled = after.find((img) => !isLabeledFn(img)) || before.find((img) => !isLabeledFn(img));
    if (nextUnlabeled) return nextUnlabeled._id;
  }

  if (after.length > 0) return after[0]._id;
  if (before.length > 0 && list.length > 1) return before[0]._id;
  return null;
}
