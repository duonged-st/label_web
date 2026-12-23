const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeMinSegmentationRaters,
  validateMinSegmentationRaters
} = require('../services/project/projectValidation');
const { reviewFor, summarizeAnnotationRaterCounts, assertMinSegmentationRatersForApproval } = require('../utils/segmentationReview');
const { filterCompletedAnnotations } = require('../utils/segmentationState');

test('normalizeMinSegmentationRaters defaults legacy projects to 1 and rejects non-integer/wrong-type values', () => {
  assert.equal(normalizeMinSegmentationRaters(undefined), 1);
  assert.equal(normalizeMinSegmentationRaters(null), 1);
  assert.equal(normalizeMinSegmentationRaters(0), 1);
  assert.equal(normalizeMinSegmentationRaters(-2), 1);
  assert.equal(normalizeMinSegmentationRaters(1.5), 1);
  assert.equal(normalizeMinSegmentationRaters(99), 1);
  assert.equal(normalizeMinSegmentationRaters([3]), 1);
  assert.equal(normalizeMinSegmentationRaters(['3']), 1);
  assert.equal(normalizeMinSegmentationRaters({ valueOf: () => 3 }), 1);
  assert.equal(normalizeMinSegmentationRaters(new Number(3)), 1);
  assert.equal(normalizeMinSegmentationRaters(true), 1);
  assert.equal(normalizeMinSegmentationRaters(false), 1);
  assert.equal(normalizeMinSegmentationRaters(3), 3);
  assert.equal(normalizeMinSegmentationRaters(' 12 '), 12);
  assert.equal(normalizeMinSegmentationRaters(50), 50);
});

test('validateMinSegmentationRaters accepts integers 1..50 and strictly rejects arrays, objects, booleans and bad strings', () => {
  assert.equal(validateMinSegmentationRaters(1), 1);
  assert.equal(validateMinSegmentationRaters(3), 3);
  assert.equal(validateMinSegmentationRaters('5'), 5);
  assert.equal(validateMinSegmentationRaters(' 12 '), 12);
  assert.equal(validateMinSegmentationRaters(50), 50);

  const invalidValues = [
    0, -1, 1.5, 51, NaN, Infinity, '', '   ', null, undefined,
    true, false, '3.2', '3.0', '+3', '-3', '1e1', 'abc',
    [], [3], ['3'], {}, { a: 1 }, { valueOf: () => 3 }, new Number(3)
  ];
  for (const invalid of invalidValues) {
    assert.throws(() => validateMinSegmentationRaters(invalid), { status: 400 });
  }
});

test('summarizeAnnotationRaterCounts deduplicates users and excludes completed users from incompleteRaterCount', () => {
  const result = summarizeAnnotationRaterCounts(
    [{ userId: 'u1' }, { userId: 'u1' }, { userId: 'u2' }],
    [{ userId: 'u2' }, { userId: 'u3' }, { userId: 'u3' }]
  );
  assert.deepEqual(result, {
    raterIds: ['u1', 'u2'],
    validRaterCount: 2,
    incompleteRaterCount: 1
  });

  const draftOnly = summarizeAnnotationRaterCounts([], [{ userId: 'u1' }]);
  assert.deepEqual(draftOnly, {
    raterIds: [],
    validRaterCount: 0,
    incompleteRaterCount: 1
  });
});

test('Reviewer can still approve with a single selected rater once total valid raters meet minSegmentationRaters', () => {
  const poly = {
    id: 'p1', type: 'polygon', classId: 1,
    points: [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 2 }], strokes: []
  };
  const completed = [
    { userId: 'u1', annotationState: 'annotated', regions: [poly] },
    { userId: 'u2', annotationState: 'annotated', regions: [poly] },
    { userId: 'u3', annotationState: 'negative', regions: [] }
  ];
  // Threshold checks total valid completed raters on the image (3 >= 3), not how many votes reviewer picks.
  assert.doesNotThrow(() => assertMinSegmentationRatersForApproval(completed, { minSegmentationRaters: 3 }));
});

test('assertMinSegmentationRatersForApproval counts distinct valid raters, includes confirmed negative, excludes drafts', () => {
  const poly = {
    id: 'p1', type: 'polygon', classId: 1,
    points: [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 2 }], strokes: []
  };
  const roi = { id: 'r1', type: 'box', classId: 1, box: { x: 0, y: 0, width: 2, height: 2 } };
  const raw = [
    { userId: 'u1', annotationState: 'annotated', regions: [poly] },
    { userId: 'u1', annotationState: 'annotated', regions: [poly] }, // duplicate user must only count once
    { userId: 'u2', annotationState: 'negative', regions: [] }, // confirmed negative counts
    { userId: 'u3', annotationState: 'unannotated', regions: [roi] } // draft ROI-only excluded
  ];
  const completed = filterCompletedAnnotations(raw);
  assert.equal(completed.length, 3);

  assert.throws(
    () => assertMinSegmentationRatersForApproval(completed, { minSegmentationRaters: 3 }),
    (err) => err.status === 400 && err.message.includes('2/3')
  );

  assert.doesNotThrow(() => assertMinSegmentationRatersForApproval(completed, { minSegmentationRaters: 2 }));
  assert.doesNotThrow(() => assertMinSegmentationRatersForApproval(completed, {})); // legacy project defaults to 1
});

test('Raising minSegmentationRaters after approval does not invalidate already-approved review state', () => {
  const a = { _id: 'a', userId: 'u1', revision: 1 };
  const snap = reviewFor(null, [a]).snapshot;
  const approvedDecision = { status: 'approved', snapshot: snap, version: 1 };
  const afterThresholdRaise = reviewFor(approvedDecision, [a]);
  assert.equal(afterThresholdRaise.status, 'approved');
  assert.equal(afterThresholdRaise.snapshot, snap);
});
