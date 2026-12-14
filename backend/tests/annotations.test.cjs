const { test } = require('node:test');
const assert = require('node:assert/strict');
const { classificationCsv } = require('../utils/classificationCsv');
const { reviewFor } = require('../utils/segmentationReview');
const { validateAnnotation, validateFinalMaskRegions, buildClassCatalog } = require('../utils/segmentationValidation');
const { withoutEmptyMasks, filterCompletedAnnotations } = require('../utils/segmentationState');
const {
  evaluateRegionsMaskBanded, renderFinalMaskFromRegionsBanded,
  renderFinalMaskFromConsensusBanded, decodeMaskPng16
} = require('../utils/maskRaster');

test('CSV groups by image ID and counts the latest vote once per person and label', () => {
  const filename = '12345678-abcd-4321-aabb-123456789abc-scan.png';
  const vote = (userId, finalLabels, evaluatedAt, id = 'i') => ({
    imageId: { _id: id, filename }, userId, finalLabels, evaluatedAt
  });
  const { rows, csv } = classificationCsv([
    vote('a', ['A', 'B', 'B'], 2), vote('a', ['C'], 1), vote('b', ['A'], 1),
    vote('a', ['B'], 1, 'j'), vote('c', [], 1)
  ], new Map([['a', 'An'], ['b', 'Bình']]));
  assert.deepEqual(rows, [
    ['scan.png', 'A', 'i', 2, 2, 100, 'x', 'x'],
    ['scan.png', 'B', 'i', 2, 1, 50, 'x', ''],
    ['scan.png', 'B', 'j', 1, 1, 100, 'x', '']
  ]);
  assert.equal(csv.charCodeAt(0), 0xfeff);
  assert.ok(csv.includes('"Bình"'));
});

const classes = buildClassCatalog([], ['A', 'B']);
const dimensions = { width: 6, height: 4 };
const roi = { id: 'roi', type: 'box', classId: 1, box: { x: 1, y: 1, width: 3, height: 2 } };
const polygon = {
  id: 'poly', type: 'polygon', classId: 1,
  points: [{ x: 1, y: 1 }, { x: 4, y: 1 }, { x: 4, y: 3 }, { x: 1, y: 3 }], strokes: []
};
const annotation = { ...dimensions, revision: 1, regions: [polygon], annotationState: 'annotated' };

test('Renaming a class preserves its ID, removing and recreating it does not reuse an ID', () => {
  const renamed = buildClassCatalog(classes, ['C'], { type: 'rename', from: 'A', to: 'C' });
  assert.equal(renamed.find(c => c.name === 'C').id, 1);
  const restored = buildClassCatalog(renamed, ['C', 'B']);
  assert.equal(restored.find(c => c.name === 'B' && c.active).id, 3);
  assert.throws(() => validateAnnotation({ ...annotation, regions: [{ ...polygon, classId: 2 }] }, renamed), { status: 400 });
});

test('Annotation validation rejects duplicate IDs, out-of-image coordinates and contradictory negatives', () => {
  assert.doesNotThrow(() => validateAnnotation(annotation, classes));
  for (const change of [
    { regions: [polygon, polygon] },
    { regions: [{ ...polygon, points: [...polygon.points, { x: 7, y: 1 }] }] },
    { annotationState: 'negative' }
  ]) assert.throws(() => validateAnnotation({ ...annotation, ...change }, classes), { status: 400 });
});

test('ROI alone cannot complete an annotation or enter a Final Mask', () => {
  assert.throws(() => validateAnnotation({ ...annotation, regions: [roi] }, classes), { status: 400 });
  assert.throws(() => validateFinalMaskRegions([roi], 6, 4, classes), { status: 400 });
  const negative = { annotationState: 'negative', regions: [] };
  assert.deepEqual(filterCompletedAnnotations([{ regions: [roi] }, negative, annotation]), [negative, annotation]);
});

test('Erasing the last pixel removes the polygon but retains the ROI', () => {
  const erased = { ...polygon, strokes: [{ mode: 'erase', size: 10, points: [{ x: 2, y: 2 }] }] };
  const stats = evaluateRegionsMaskBanded([roi, erased], 6, 4);
  assert.equal(stats.maskPixelCount, 0);
  assert.deepEqual(withoutEmptyMasks([roi, erased], stats.emptyRegionIds), [roi]);
});

test('Final PNG retains the original dimensions and class IDs above 255 after a base erase', async () => {
  const original = await renderFinalMaskFromRegionsBanded({
    ...dimensions, regions: [{ ...polygon, classId: 513 }]
  });
  const edited = await renderFinalMaskFromRegionsBanded({
    ...dimensions, basePngBuffer: original.pngBuffer,
    baseEraseStrokes: [{ mode: 'erase', size: 1, points: [{ x: 1.5, y: 1.5 }] }]
  });
  const decoded = decodeMaskPng16(edited.pngBuffer);
  assert.deepEqual([decoded.width, decoded.height, decoded.bitDepth], [6, 4, 16]);
  assert.deepEqual([...decoded.pixels.slice(6, 12)], [0, 0, 513, 513, 0, 0]);
  assert.equal(edited.nonZeroPixelCount, 5);
});

test('Consensus requires strictly more than half the votes for the same class', async () => {
  const background = { annotationState: 'negative', regions: [] };
  const other = { regions: [{ ...polygon, classId: 2 }] };
  for (const [annotations, expected] of [
    [[annotation, annotation, background], 1],
    [[annotation, background], 0],
    [[annotation, other, background], 0],
    [[other, annotation, other], 2]
  ]) {
    const result = await renderFinalMaskFromConsensusBanded({ ...dimensions, annotations });
    const { pixels } = decodeMaskPng16(result.pngBuffer);
    assert.equal(pixels[7], expected);
    assert.equal(pixels[0], 0);
    assert.equal(result.isEmpty, expected === 0);
  }
});

test('An approval survives reordering, but becomes pending after revision or rater changes', () => {
  const a = { _id: 'a', revision: 1 }, b = { _id: 'b', revision: 1 };
  const approval = { snapshot: reviewFor(null, [a, b]).snapshot, status: 'approved', version: 3 };
  assert.equal(reviewFor(approval, [b, a]).status, 'approved');
  assert.equal(reviewFor(approval, [a, { ...b, revision: 2 }]).status, 'pending');
  assert.equal(reviewFor(approval, [a]).status, 'pending');
  assert.equal(reviewFor(approval, []).status, 'unlabeled');
});
