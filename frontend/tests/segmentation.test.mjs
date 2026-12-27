import test from 'node:test';
import assert from 'node:assert/strict';
import {
  encodeMaskPng, rasterizeMask, removeErasedMasks, resolveAnnotationState,
  roiToMask, viewportToImage, zoomAt,
} from '../src/features/segmentation/utils/segmentation.js';
import { ALL_CLASSES_ID, buildLayers, consensusMaskFullRes, countVotes, defaultIncludedRaterIds, hasReviewConflict, hasVoteConflict } from '../src/features/segmentation/utils/consensus.js';
import { analyzeAgreement, analyzeAllClassesAgreement, filterDisagreementRegions, paintOverlay } from '../src/features/segmentation/utils/reviewAgreement.js';
import {
  cameraToTransform,
  fitCamera,
  panCameraBy,
  pointerToImage,
  zoomCameraAt
} from '../src/features/segmentation/utils/finalMaskViewport.js';
import {
  countReviewStatuses,
  normalizeMinRaters,
  resolveReviewDisplayStatus
} from '../src/features/segmentation/utils/reviewStatus.js';
import { fetchApprovedExportFile, fetchDecodedFinalMaskPng } from '../src/features/segmentation/review/finalMaskLoader.js';
import { precomputeSam } from '../src/features/segmentation/utils/medsamStream.js';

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

test('precomputeSam posts to precompute endpoint, forwards signal, and handles responses/errors', async () => {
  const controller = new AbortController();
  const ok = await precomputeSam('img42', controller.signal, async (url, options) => {
    assert.equal(url, '/api/segmentation/images/img42/sam/precompute');
    assert.equal(options.method, 'POST');
    assert.equal(options.signal, controller.signal);
    return Response.json({ ready: true, embeddingCached: true });
  });
  assert.deepEqual(ok, { ready: true, embeddingCached: true });

  await assert.rejects(
    precomputeSam('img42', controller.signal, async () => Response.json({ message: 'Forbidden' }, { status: 403 })),
    { status: 403, message: 'Forbidden' }
  );
});

test('buildLayers shows all labels, flags multi-label overlap and stripes vote ties', () => {
  assert.equal(ALL_CLASSES_ID, 'all');
  const cls = [
    { id: 1, name: 'C1', color: '#ff0000', active: true },
    { id: 2, name: 'C2', color: '#0000ff', active: true }
  ];
  // 4 pixels (2x2), 2 raters:
  // p0: both class 1 (agree)
  // p1: r1=class1, r2=class2 (tie + overlap)
  // p2: r1=class2, r2=0 (single vote conflict)
  // p3: both empty
  const votes = countVotes([[1, 1, 2, 0], [1, 2, 0, 0]], [1, 2], 4);
  const { fill, conflict, overlap, stats } = buildLayers(votes, [1, 2], cls, 4, 2, 0.7, 2);

  // p0 is solid red, no overlap, no conflict
  assert.deepEqual([...fill.slice(0, 4)], [255, 0, 0, 255]);
  assert.equal(overlap[3], 0);
  assert.equal(conflict[3], 0);

  // p1 is tie: marked in both overlap & conflict, alpha = 128 (1/2)
  assert.equal(overlap[4 + 3], 255);
  assert.equal(conflict[4 + 3], 255);
  assert.equal(fill[4 + 3], 128);
  assert.equal(stats.overlapPixels, 1);

  // p2 is class 2 with 1/2 vote (conflict, not overlap)
  assert.deepEqual([...fill.slice(8, 12)], [0, 0, 255, 128]);
  assert.equal(overlap[8 + 3], 0);
  assert.equal(conflict[8 + 3], 255);

  // p3 empty
  assert.equal(fill[12 + 3], 0);
  assert.equal(stats.conflictPixels, 2);
});

test('hasReviewConflict detects multi-label overlap even at threshold 0.5', () => {
  const mk = (classId) => ({
    regions: [{
      id: 'r', type: 'polygon', classId,
      points: [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 4 }, { x: 0, y: 4 }]
    }]
  });
  assert.equal(hasReviewConflict([mk(1), mk(2)], 8, 8, 2, 0.5), true);
  assert.equal(hasReviewConflict([mk(1), mk(1)], 8, 8, 2, 0.5), false);
});

test('analyzeAllClassesAgreement deduplicates multi-label disagreement regions', () => {
  // Two raters paint different classes on the exact same 2-pixel block -> MUST be 1 region, NOT 2!
  const result = analyzeAllClassesAgreement(
    [[1, 1, 0, 0], [2, 2, 0, 0]],
    4, 1, 40, 10
  );
  assert.equal(result.total, 1);
  assert.equal(result.regions.length, 1);
  assert.equal(result.regions[0].label, 'Khác nhãn');
  assert.deepEqual(result.regions[0].classIds, [1, 2]);
  assert.deepEqual(
    [result.regions[0].x, result.regions[0].y, result.regions[0].width, result.regions[0].height],
    [0, 0, 20, 10]
  );
});

test('resolveReviewDisplayStatus enforces priority order, k/N progress and synchronized counts', () => {
  const minRaters = 3;
  const images = [
    { _id: '1', reviewStatus: 'approved', raterIds: ['a'], validRaterCount: 1 }, // stays approved even < minRaters
    { _id: '2', reviewStatus: 'changes_requested', raterIds: ['a', 'b'], validRaterCount: 2 },
    { _id: '3', reviewStatus: 'pending', raterIds: ['a', 'b'], validRaterCount: 2 }, // conflict < N
    { _id: '4', reviewStatus: 'pending', raterIds: ['a', 'b', 'c'], validRaterCount: 3 }, // pending k/N
    { _id: '5', reviewStatus: 'pending', raterIds: ['a'], validRaterCount: 1 }, // in_progress 1/3
    { _id: '6', reviewStatus: 'unlabeled', raterIds: [], validRaterCount: 0, incompleteRaterCount: 1 }, // draft only -> 0/3
    { _id: '7', reviewStatus: 'unlabeled', raterIds: [], validRaterCount: 0, incompleteRaterCount: 0 } // unlabeled
  ];
  const conflicts = new Map([['2', true], ['3', true]]);

  assert.equal(resolveReviewDisplayStatus(images[0], minRaters, true).key, 'approved');
  assert.equal(resolveReviewDisplayStatus(images[1], minRaters, true).key, 'changes_requested');

  const c = resolveReviewDisplayStatus(images[2], minRaters, true);
  assert.equal(c.key, 'conflict');
  assert.equal(c.label, 'Có bất đồng (2/3)');
  assert.equal(c.canApproveCount, false);

  const p = resolveReviewDisplayStatus(images[3], minRaters, false);
  assert.equal(p.key, 'pending');
  assert.equal(p.label, 'Chờ duyệt · 3 người gán');
  assert.equal(p.canApproveCount, true);

  assert.equal(resolveReviewDisplayStatus(images[4], minRaters, false).label, 'Đang gán (1/3)');
  assert.equal(resolveReviewDisplayStatus(images[5], minRaters, false).label, 'Đang gán (0/3)');
  assert.equal(resolveReviewDisplayStatus(images[6], minRaters, false).label, 'Chưa gán');

  // Above-threshold counts NEVER render as 3/1 or 5/3!
  const threeOfOne = resolveReviewDisplayStatus({ _id: 'x1', reviewStatus: 'pending', validRaterCount: 3 }, 1, false);
  assert.equal(threeOfOne.label, 'Chờ duyệt · 3 người gán');
  assert.ok(!threeOfOne.label.includes('/'));
  const fiveOfThreePending = resolveReviewDisplayStatus({ _id: 'x2', reviewStatus: 'pending', validRaterCount: 5 }, 3, false);
  assert.equal(fiveOfThreePending.label, 'Chờ duyệt · 5 người gán');
  const threeOfOneConflict = resolveReviewDisplayStatus({ _id: 'x3', reviewStatus: 'pending', validRaterCount: 3 }, 1, true);
  assert.equal(threeOfOneConflict.label, 'Có bất đồng · 3 người gán');
  assert.ok(!threeOfOneConflict.label.includes('/'));
  const fiveOfThreeConflict = resolveReviewDisplayStatus({ _id: 'x4', reviewStatus: 'pending', validRaterCount: 5 }, 3, true);
  assert.equal(fiveOfThreeConflict.label, 'Có bất đồng · 5 người gán');
  const threeOfThreeConflict = resolveReviewDisplayStatus({ _id: 'x5', reviewStatus: 'pending', validRaterCount: 3 }, 3, true);
  assert.equal(threeOfThreeConflict.label, 'Có bất đồng · 3 người gán');

  const counts = countReviewStatuses(images, minRaters, conflicts);
  assert.deepEqual(counts, {
    all: 7,
    unlabeled: 1,
    in_progress: 2,
    pending: 1,
    conflict: 1,
    changes_requested: 1,
    approved: 1
  });
});

test('hasVoteConflict matches hasReviewConflict across threshold, overlap and single-rater cases', () => {
  const mk = (classId) => ({
    regions: [{
      id: 'r', type: 'polygon', classId,
      points: [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 4 }, { x: 0, y: 4 }]
    }]
  });
  const empty = { annotationState: 'negative', regions: [] };
  const threeRaters = [mk(1), mk(1), empty]; // 2/3 votes agree (ratio = 0.667)
  const votes3 = countVotes([[1, 0], [1, 0], [0, 0]], [1], 2);
  // threshold 0.6: 2 >= 1.8 -> NO conflict in BOTH functions
  assert.equal(hasVoteConflict(votes3, 1, 2, 3, 0.6), false);
  assert.equal(hasReviewConflict(threeRaters, 8, 8, 1, 0.6), false);
  // threshold 0.7: 2 < 2.1 -> conflict in BOTH functions
  assert.equal(hasVoteConflict(votes3, 1, 2, 3, 0.7), true);
  assert.equal(hasReviewConflict(threeRaters, 8, 8, 1, 0.7), true);
  // multi-label overlap at threshold 0.5 -> conflict in BOTH functions
  const votesOverlap = countVotes([[1], [2]], [1, 2], 1);
  assert.equal(hasVoteConflict(votesOverlap, 2, 1, 2, 0.5), true);
  assert.equal(hasReviewConflict([mk(1), mk(2)], 8, 8, 2, 0.5), true);
  // single rater -> never conflict
  assert.equal(hasVoteConflict(countVotes([[1]], [1], 1), 1, 1, 1, 0.9), false);
  assert.equal(hasReviewConflict([mk(1)], 8, 8, 1, 0.9), false);
});

test('normalizeMinRaters strictly rejects arrays, objects, booleans and malformed strings', () => {
  assert.equal(normalizeMinRaters(3), 3);
  assert.equal(normalizeMinRaters(' 7 '), 7);
  for (const invalid of [[3], ['3'], [], {}, { valueOf: () => 3 }, true, false, '+3', '3.0', '1e1', 0, 51, 1.5]) {
    assert.equal(normalizeMinRaters(invalid), 1);
  }
});

test('Draft/ROI-only images show Đang gán (0/N) including fallback from incompleteAnnotations', () => {
  const draft = { _id: 'd1', reviewStatus: 'unlabeled', raterIds: [], validRaterCount: 0, incompleteRaterCount: 1 };
  assert.equal(resolveReviewDisplayStatus(draft, 3, false).label, 'Đang gán (0/3)');
  assert.equal(resolveReviewDisplayStatus(draft, 1, false).label, 'Đang gán (0/1)');
  const fallbackDraft = { _id: 'd2', reviewStatus: 'unlabeled', raterIds: [], incompleteAnnotations: [{ userId: 'u1' }, { userId: 'u1' }] };
  assert.equal(resolveReviewDisplayStatus(fallbackDraft, 3, false).label, 'Đang gán (0/3)');
  const overlapWithCompleted = { _id: 'd3', reviewStatus: 'unlabeled', raterIds: ['u1'], validRaterCount: 0, incompleteAnnotations: [{ userId: 'u1' }] };
  assert.equal(resolveReviewDisplayStatus(overlapWithCompleted, 3, false).key, 'unlabeled');
});

test('disagreementRatio handles empty masks, 100% consensus, partial and multi-label disagreements', () => {
  // Empty masks -> null
  const emptySingle = analyzeAgreement([[0, 0, 0, 0], [0, 0, 0, 0]], 1, 4, 1, 4, 1);
  assert.equal(emptySingle.unionPixels, 0);
  assert.equal(emptySingle.disputedPixels, 0);
  assert.equal(emptySingle.disagreementRatio, null);
  const emptyAll = analyzeAllClassesAgreement([[0, 0, 0, 0], [0, 0, 0, 0]], 4, 1, 4, 1);
  assert.equal(emptyAll.unionPixels, 0);
  assert.equal(emptyAll.disputedPixels, 0);
  assert.equal(emptyAll.disagreementRatio, null);

  // 100% consensus -> 0
  const agreeSingle = analyzeAgreement([[1, 1, 0, 0], [1, 1, 0, 0]], 1, 4, 1, 8, 2);
  assert.equal(agreeSingle.unionPixels, 2);
  assert.equal(agreeSingle.disputedPixels, 0);
  assert.equal(agreeSingle.disagreementRatio, 0);
  const agreeAll = analyzeAllClassesAgreement([[1, 2, 0, 0], [1, 2, 0, 0]], 4, 1, 8, 2);
  assert.equal(agreeAll.unionPixels, 2);
  assert.equal(agreeAll.disputedPixels, 0);
  assert.equal(agreeAll.disagreementRatio, 0);

  // Partial disagreement: 2 of 4 union pixels agree, 2 disagree -> 0.5
  const partialSingle = analyzeAgreement([[1, 1, 1, 0], [0, 1, 1, 1]], 1, 4, 1, 8, 2);
  assert.equal(partialSingle.unionPixels, 4);
  assert.equal(partialSingle.disputedPixels, 2);
  assert.equal(partialSingle.disagreementRatio, 0.5);
  assert.equal(partialSingle.regions[0].fullArea, 4);

  // Multi-label disagreement: p0 agree(1), p1 tie(1 vs 2), p2 empty, p3 only r1(2) -> union=3, disputed=2 -> 2/3
  const multiAll = analyzeAllClassesAgreement([[1, 1, 0, 2], [1, 2, 0, 0]], 4, 1, 4, 1);
  assert.equal(multiAll.unionPixels, 3);
  assert.equal(multiAll.disputedPixels, 2);
  assert.ok(Math.abs(multiAll.disagreementRatio - 2 / 3) < 1e-12);
});

test('filterDisagreementRegions keeps original list intact and filters only displayed small regions', () => {
  const input = [
    { area: 100, fullArea: 400, label: 'Lớn' },
    { area: 3, fullArea: 12, label: 'Nhỏ' }
  ];
  const off = filterDisagreementRegions(input, { enabled: false, minAreaPx: 50 });
  assert.equal(off.regions.length, 2);
  assert.equal(off.hiddenCount, 0);

  const on = filterDisagreementRegions(input, { enabled: true, minAreaPx: 50 });
  assert.equal(on.regions.length, 1);
  assert.equal(on.regions[0].label, 'Lớn');
  assert.equal(on.hiddenCount, 1);
  assert.equal(input.length, 2); // never mutates original data
});

test('finalMaskViewport keeps image coordinates aligned across zoom, pan and pane sizes', () => {
  const paneSmall = { width: 320, height: 240 };
  const paneLarge = { width: 960, height: 720 };
  let cam = fitCamera(1000, 800, paneSmall.width, paneSmall.height);
  const pointer = { x: 210, y: 150 };
  const before = pointerToImage(pointer, cam, paneSmall.width, paneSmall.height);
  cam = zoomCameraAt(cam, cam.scale * 4, pointer, paneSmall.width, paneSmall.height);
  const after = pointerToImage(pointer, cam, paneSmall.width, paneSmall.height);
  assert.ok(Math.hypot(after.x - before.x, after.y - before.y) < 1e-8);

  // Center point stays identical when expanding from 3-up pane to 1-up pane
  const panned = panCameraBy(cam, 40, -25);
  const smallCenter = pointerToImage({ x: paneSmall.width / 2, y: paneSmall.height / 2 }, panned, paneSmall.width, paneSmall.height);
  const largeCenter = pointerToImage({ x: paneLarge.width / 2, y: paneLarge.height / 2 }, panned, paneLarge.width, paneLarge.height);
  assert.ok(Math.hypot(smallCenter.x - largeCenter.x, smallCenter.y - largeCenter.y) < 1e-8);
  const t = cameraToTransform(panned, paneLarge.width, paneLarge.height);
  assert.equal(t.scale, panned.scale);
});
