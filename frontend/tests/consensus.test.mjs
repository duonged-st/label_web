import assert from 'node:assert/strict';
import test from 'node:test';
import { countVotes, formatAgreement, raterAgreement } from '../src/utils/consensus.js';

const agreement = (values, classId = 1) => {
  const rasters = values.map((raster) => Uint16Array.from(raster));
  const pixelCount = rasters[0].length;
  return raterAgreement(rasters, countVotes(rasters, [classId], pixelCount), 0, classId, pixelCount, rasters.length);
};

test('two 10-pixel masks with 8 pixels in common: Dice 80%, IoU 2/3', () => {
  const a = Array.from({ length: 12 }, (_, i) => i < 10 ? 1 : 0);
  const b = Array.from({ length: 12 }, (_, i) => i >= 2 ? 1 : 0);
  for (const score of agreement([a, b])) {
    assert.equal(score.area, 10);
    assert.equal(score.dice, 0.8);
    assert.equal(score.iou, 2 / 3);
    assert(Math.abs(score.dice - 2 * score.iou / (1 + score.iou)) < 1e-12);
  }
});

test('identical nonempty masks score 1; disjoint masks score 0', () => {
  assert(agreement([[1, 0], [1, 0]]).every(({ dice, iou }) => dice === 1 && iou === 1));
  assert(agreement([[1, 0], [0, 1]]).every(({ dice, iou }) => dice === 0 && iou === 0));
});

test('one rater has no reference, even when their mask is nonempty', () => {
  assert.deepEqual(agreement([[1, 1, 0]]), [{ area: 2, dice: null, iou: null }]);
});

test('two empty masks have undefined scores; only one empty mask scores zero', () => {
  assert(agreement([[0, 0], [0, 0]]).every(({ dice, iou }) => dice === null && iou === null));
  assert(agreement([[0, 0], [1, 0]]).every(({ dice, iou }) => dice === 0 && iou === 0));
});

test('leave-one-out uses a strict majority of the other raters, excluding own vote', () => {
  assert.deepEqual(agreement([[1, 1, 1, 0], [1, 1, 0, 0], [1, 0, 0, 0]]), [
    { area: 3, dice: 0.5, iou: 1 / 3 },
    { area: 2, dice: 2 / 3, iou: 0.5 },
    { area: 1, dice: 2 / 3, iou: 0.5 }
  ]);
});

test('scores are calculated per class; other classes and background do not count as foreground', () => {
  const scores = agreement([[1, 1, 2, 0], [1, 2, 2, 0]], 2);
  assert.deepEqual(scores, [{ area: 1, dice: 2 / 3, iou: 0.5 }, { area: 2, dice: 2 / 3, iou: 0.5 }]);
});

test('display percentages distinguish zero from missing values and avoid NaN', () => {
  assert.equal(formatAgreement(0), '0.0%');
  assert.equal(formatAgreement(0.8), '80.0%');
  assert.equal(formatAgreement(2 / 3), '66.7%');
  for (const value of [null, undefined, NaN]) assert.equal(formatAgreement(value), '—');
});
