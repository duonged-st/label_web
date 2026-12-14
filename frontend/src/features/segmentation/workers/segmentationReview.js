import { analyzeAgreement, paintOverlay } from '../utils/reviewAgreement.js';
import { encodeMaskPng, previewColor, rasterizeMask } from '../utils/segmentation.js';
import {
  workingScale,
  transformRegions,
  countVotes,
  buildLayers,
  raterAgreement,
  traceContours,
  contoursToPath,
  consensusMaskFullRes,
  uint16MaskToRegions
} from '../utils/consensus.js';

let currentSessionId = null;
let currentScale = 1;
let workW = 0;
let workH = 0;
let fullW = 0;
let fullH = 0;
let annotationsData = [];
let cachedRasters = [];
let cachedClassIds = [];
let cachedClasses = [];
let analysisCache;

self.onmessage = async ({ data }) => {
  const { type, sessionId, requestId } = data;

  try {
    if (type === 'load') {
      currentSessionId = sessionId;
      analysisCache = null;
      fullW = data.width;
      fullH = data.height;
      annotationsData = data.annotations || [];
      cachedClasses = data.classes || [];

      currentScale = workingScale(fullW, fullH, annotationsData.length, cachedClasses.length);
      workW = Math.max(1, Math.round(fullW * currentScale));
      workH = Math.max(1, Math.round(fullH * currentScale));
      const P = workW * workH;

      cachedRasters = [];
      const classIdSet = new Set();
      const raterMaskPixels = [];

      for (let i = 0; i < annotationsData.length; i++) {
        const item = annotationsData[i];
        const scaledRegions = transformRegions(item.regions || [], currentScale, 0);
        const raster = rasterizeMask(scaledRegions, workW, workH);
        cachedRasters.push(raster);

        let maskPixels = 0;
        for (let p = 0; p < P; p++) {
          if (raster[p]) {
            maskPixels += 1;
            classIdSet.add(raster[p]);
          }
        }
        // A tiny original mask can disappear after downsampling. Keep its vote.
        raterMaskPixels.push({ userId: item.userId, maskPixels: maskPixels || item.maskPixelCount || 0 });

        self.postMessage({
          type: 'load-progress',
          sessionId,
          done: i + 1,
          total: annotationsData.length
        });
      }

      cachedClassIds = Array.from(classIdSet).sort((a, b) => a - b);

      self.postMessage({
        type: 'loaded',
        sessionId,
        scale: currentScale,
        workW,
        workH,
        classIds: cachedClassIds,
        raterCount: annotationsData.length,
        raterMaskPixels
      });
      return;
    }

    if (sessionId !== currentSessionId) return;

    if (type === 'layers') {
      const includedSet = new Set(data.includedUserIds || []);
      const includedIndices = [];
      for (let i = 0; i < annotationsData.length; i++) {
        if (includedSet.has(annotationsData[i].userId)) {
          includedIndices.push(i);
        }
      }

      const R = includedIndices.length;
      const P = workW * workH;
      const activeRasters = includedIndices.map((idx) => cachedRasters[idx]);
      const threshold = typeof data.threshold === 'number' ? data.threshold : 0.7;

      const votes = countVotes(activeRasters, cachedClassIds, P);
      const { fill, conflict, stats } = buildLayers(
        votes,
        cachedClassIds,
        cachedClasses,
        P,
        R,
        threshold
      );

      const { classId, displayKey } = data;
      const key = JSON.stringify([classId, data.selectionKey]);
      if (analysisCache?.key !== key) {
        analysisCache = { key, result: analyzeAgreement(activeRasters, classId, workW, workH, fullW, fullH) };
      }
      const analysis = analysisCache.result;
      const visible = new Set(data.visibleUserIds);
      const visibleMasks = includedIndices.filter(i => visible.has(annotationsData[i].userId)).map(i => cachedRasters[i]);
      const color = previewColor(cachedClasses.find(c => c.id === classId), classId);
      paintOverlay(fill, conflict, visibleMasks, classId, color, threshold);

      let fillBitmap = null;
      let conflictBitmap = null;

      if (typeof createImageBitmap === 'function') {
        const fillImgData = new ImageData(fill, workW, workH);
        const conflictImgData = new ImageData(conflict, workW, workH);
        [fillBitmap, conflictBitmap] = await Promise.all([
          createImageBitmap(fillImgData),
          createImageBitmap(conflictImgData)
        ]);
        self.postMessage(
          {
            type: 'layers',
            sessionId,
            requestId,
            fillBitmap,
            conflictBitmap,
            stats, analysis, displayKey,
            selectionKey: data.selectionKey,
            threshold,
            R
          },
          [fillBitmap, conflictBitmap]
        );
      } else {
        self.postMessage({
          type: 'layers',
          sessionId,
          requestId,
          fillBuffer: fill.buffer,
          conflictBuffer: conflict.buffer,
          stats, analysis, displayKey,
          selectionKey: data.selectionKey,
          threshold,
          R,
          workW,
          workH
        }, [fill.buffer, conflict.buffer]);
      }
      return;
    }

    if (type === 'isolate') {
      const { classId } = data;
      const includedSet = new Set(data.includedUserIds || []);
      const includedIndices = [];
      for (let i = 0; i < annotationsData.length; i++) {
        if (includedSet.has(annotationsData[i].userId)) {
          includedIndices.push(i);
        }
      }

      const R = includedIndices.length;
      const P = workW * workH;
      const activeRasters = includedIndices.map((idx) => cachedRasters[idx]);
      const k = cachedClassIds.indexOf(classId);

      if (k < 0 || R === 0) {
        self.postMessage({
          type: 'isolate',
          sessionId,
          requestId,
          classId,
          selectionKey: data.selectionKey,
          contours: [],
          majorityPath: '',
          perUser: includedIndices.map((idx) => ({
            userId: annotationsData[idx].userId,
            username: annotationsData[idx].username,
            area: 0,
            dice: null,
            iou: null
          }))
        });
        return;
      }

      const votes = countVotes(activeRasters, cachedClassIds, P);
      const metrics = raterAgreement(activeRasters, votes, k, classId, P, R);

      const contours = [];
      const binary = new Uint8Array(P);

      for (let r = 0; r < R; r++) {
        const raster = activeRasters[r];
        const user = annotationsData[includedIndices[r]];
        binary.fill(0);
        let hasPixels = false;

        for (let i = 0; i < P; i++) {
          if (raster[i] === classId) {
            binary[i] = 1;
            hasPixels = true;
          }
        }

        const loops = hasPixels ? traceContours(binary, workW, workH, { epsilon: 0.75 }) : [];
        contours.push({
          userId: user.userId,
          username: user.username,
          path: contoursToPath(loops, currentScale)
        });
      }

      // Majority contour
      binary.fill(0);
      let hasMajority = false;
      for (let i = 0; i < P; i++) {
        if (votes[k * P + i] * 2 > R) {
          binary[i] = 1;
          hasMajority = true;
        }
      }

      const majLoops = hasMajority ? traceContours(binary, workW, workH, { epsilon: 0.75 }) : [];
      const majorityPath = contoursToPath(majLoops, currentScale);

      const perUser = includedIndices.map((idx, r) => ({
        userId: annotationsData[idx].userId,
        username: annotationsData[idx].username,
        ...metrics[r]
      }));

      self.postMessage({
        type: 'isolate',
        sessionId,
        requestId,
        classId,
        selectionKey: data.selectionKey,
        contours,
        majorityPath,
        perUser
      });
      return;
    }

    if (type === 'probe') {
      const { x, y } = data;
      const includedSet = new Set(data.includedUserIds || []);
      const includedIndices = [];
      for (let i = 0; i < annotationsData.length; i++) {
        if (includedSet.has(annotationsData[i].userId)) {
          includedIndices.push(i);
        }
      }

      const R = includedIndices.length;
      const wx = Math.min(workW - 1, Math.max(0, Math.floor(x * workW / fullW)));
      const wy = Math.min(workH - 1, Math.max(0, Math.floor(y * workH / fullH)));
      const idx = wy * workW + wx;

      const counts = [];
      if (R > 0) {
        for (let k = 0; k < cachedClassIds.length; k++) {
          const cid = cachedClassIds[k];
          if (cid !== data.classId) continue;
          let n = 0;
          for (const rIdx of includedIndices) {
            if (cachedRasters[rIdx][idx] === cid) n++;
          }
          if (n > 0) counts.push({ classId: cid, count: n, ratio: n / R });
        }
      }

      self.postMessage({
        type: 'probe',
        sessionId,
        requestId,
        x,
        y,
        R,
        displayKey: data.displayKey,
        counts
      });
      return;
    }

    if (type === 'export') {
      const includedSet = new Set(data.includedUserIds || []);
      const includedAnnotations = annotationsData.filter((a) => includedSet.has(a.userId));

      const mask = consensusMaskFullRes(includedAnnotations, fullW, fullH, (progress) => {
        self.postMessage({ type: 'export-progress', sessionId, requestId, progress });
      });

      const empty = !mask.some((v) => v !== 0);
      const blob = await encodeMaskPng(mask, fullW, fullH);

      self.postMessage({
        type: 'export',
        sessionId,
        requestId,
        blob,
        empty
      });
      return;
    }

    if (type === 'consensus-regions') {
      const includedSet = new Set(data.includedUserIds || []);
      const includedAnnotations = annotationsData.filter((a) => includedSet.has(a.userId));
      const mask = consensusMaskFullRes(includedAnnotations, fullW, fullH);
      let idSeq = 0;
      const rle = uint16MaskToRegions(mask, fullW, fullH, () => `consensus-${++idSeq}`, { maxRuns: 60000 });
      if (rle.exceededRunLimit) {
        self.postMessage({
          type: 'consensus-regions',
          sessionId,
          requestId,
          width: fullW,
          height: fullH,
          exceededRunLimit: true,
          pixelsBuffer: mask.buffer
        }, [mask.buffer]);
      } else {
        self.postMessage({
          type: 'consensus-regions',
          sessionId,
          requestId,
          width: fullW,
          height: fullH,
          exceededRunLimit: false,
          regions: rle.regions
        });
      }
      return;
    }
  } catch (error) {
    self.postMessage({
      type: 'error',
      sessionId,
      requestId,
      operation: type,
      error: error.message || 'Worker computation error'
    });
  }
};
