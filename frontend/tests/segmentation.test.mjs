import test from 'node:test';
import assert from 'node:assert/strict';
import {
  encodeMaskPng, rasterizeMask, removeErasedMasks, resolveAnnotationState,
  roiToMask, viewportToImage, zoomAt,
} from '../src/features/segmentation/utils/segmentation.js';
import { consensusMaskFullRes, defaultIncludedRaterIds } from '../src/features/segmentation/utils/consensus.js';
import { analyzeAgreement, paintOverlay } from '../src/features/segmentation/utils/reviewAgreement.js';
import { fetchApprovedExportFile, fetchDecodedFinalMaskPng } from '../src/features/segmentation/review/finalMaskLoader.js';

const roi = { id: 'roi', type: 'box', classId: 513, box: { x: 1, y: 1, width: 2, height: 2 } };
const mask = roiToMask(roi);

test('Zoom keeps the image point under the pointer while panned', () => {
  const view = { x: -25, y: 50, scale: 0.3 };
  const pointer = { x: 314, y: 276 };
  const original = viewportToImage(pointer, view);
  let current = view;
  for (const scale of [2, 0.16, 32, 0.3]) {
    current = zoomAt(current, scale, pointer);
    const point = viewportToImage(pointer, current);
    assert.ok(Math.hypot(point.x - original.x, point.y - original.y) < 1e-8);
  }
});

test('Only explicitly converted ROIs enter the exported mask, including hidden masks', () => {
  assert.equal(resolveAnnotationState({ regions: [roi] }), 'unannotated');
  assert.ok(rasterizeMask([roi], 4, 4).every(v => v === 0));
  const pixels = rasterizeMask([{ ...mask, visible: false }], 4, 4);
  assert.deepEqual([...pixels], [0,0,0,0, 0,513,513,0, 0,513,513,0, 0,0,0,0]);
});

test('Eraser reveals the mask below and removes only fully erased regions', () => {
  const erase = { mode: 'erase', size: 1, points: [{ x: 1.5, y: 1.5 }] };
  const top = { ...mask, id: 'upper', classId: 2, strokes: [erase] };
  const pixels = rasterizeMask([mask, top], 4, 4);
  assert.equal(pixels[5], 513);
  assert.equal(pixels[6], 2);
  assert.equal(removeErasedMasks([mask, top], 4, 4).length, 2);
  const empty = { ...top, strokes: [{ ...erase, size: 6 }] };
  assert.deepEqual(removeErasedMasks([mask, empty, roi], 4, 4), [mask, roi]);
});

test('An intentional negative counts as a vote, a draft with only an ROI does not', () => {
  const positive = { userId: 'a', regions: [mask] };
  const negative = { userId: 'b', annotationState: 'negative', regions: [] };
  const draft = { userId: 'c', regions: [roi] };
  assert.deepEqual(defaultIncludedRaterIds([positive, negative, draft]), ['a', 'b']);
  assert.equal(consensusMaskFullRes([positive, negative], 4, 4)[5], 0);
  assert.equal(consensusMaskFullRes([positive, { ...positive, userId: 'd' }, negative], 4, 4)[5], 513);
});

test('Dice and IoU use pairwise overlaps and skip only pairs with two empty masks', () => {
  const a = [1, 1, 0], b = [0, 1, 1], empty = [0, 0, 0];
  const result = analyzeAgreement([a, b], 1, 3, 1, 3, 1);
  assert.equal(result.dice, 0.5);
  assert.equal(result.iou, 1 / 3);
  assert.equal(analyzeAgreement([a, a], 1, 3, 1, 3, 1).dice, 1);
  const mixed = analyzeAgreement([a, b, empty, empty], 1, 3, 1, 3, 1);
  assert.equal(mixed.pairs, 5);
  assert.equal(mixed.dice, 0.1);
  assert.equal(analyzeAgreement([empty, empty], 1, 3, 1, 3, 1).iou, null);
});

test('Separate disagreements on the top edge map to correct full-size boxes', () => {
  const { total, regions } = analyzeAgreement([[1,1,0,1], [0,1,0,2]], 1, 4, 1, 40, 12);
  assert.equal(total, 2);
  assert.deepEqual(regions.map(r => [r.x, r.y, r.width, r.height]), [[0,0,10,12], [30,0,10,12]]);
  assert.deepEqual(regions.map(r => r.label), ['Khác đường viền', 'Khác nhãn']);
});

test('Overlay opacity follows votes for the selected label only', () => {
  const fill = new Uint8ClampedArray(16);
  const conflict = new Uint8ClampedArray(16);
  paintOverlay(fill, conflict, [[1,1,1,2], [0,1,1,2], [0,2,1,2]], 1, [3, 4, 5], 0.7);
  assert.deepEqual([...fill.filter((_, i) => i % 4 === 3)], [85, 170, 255, 0]);
  assert.deepEqual([...fill.slice(8, 11)], [3, 4, 5]);
  assert.deepEqual([...conflict.filter((_, i) => i % 4 === 3)], [255, 255, 0, 0]);
});

test('Final Mask preview decodes the requested 16-bit version without losing large IDs', async () => {
  const pixels = new Uint16Array([0, 1, 513, 65535]);
  const png = await encodeMaskPng(pixels, 2, 2);
  const result = await fetchDecodedFinalMaskPng({
    imageId: 'i', version: 7, fetchImpl: async url => {
      assert.equal(url, '/api/segmentation/review/images/i/final-mask/raw?version=7');
      return new Response(png);
    }
  });
  assert.deepEqual(result.pixels, pixels);
});

test('A stale approved export fails instead of silently downloading a different version', async () => {
  await assert.rejects(fetchApprovedExportFile({
    imageId: 'i', kind: 'png', pinnedVersion: 3, fetchImpl: async url => {
      assert.equal(url, '/api/segmentation/review/images/i/final-mask/export/png?version=3');
      return Response.json({ message: 'Stale version' }, { status: 409 });
    }
  }), { status: 409 });
});
