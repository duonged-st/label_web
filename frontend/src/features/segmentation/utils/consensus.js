import { isMask, previewColor, rasterizeMask } from './segmentation.js';

export const ALL_CLASSES_ID = 'all';

/**
 * 1) Working Scale calculation
 * Computes a downscaling factor so memory stays safely within ~192MB budget
 * and resolution doesn't exceed maxPixels (~4MP).
 */
export function workingScale(width, height, raters, classCount, { maxPixels = 4 * 1024 * 1024, budgetBytes = 192 * 1024 * 1024 } = {}) {
  const safeR = Math.max(1, raters);
  const safeK = Math.max(1, classCount);
  const bytesPerPixel = 2 * safeR + safeK * (safeR > 255 ? 2 : 1) + 8; // rasters + votes + fill & conflict RGBA
  const allowedPixels = Math.min(maxPixels, Math.floor(budgetBytes / bytesPerPixel));
  const totalPixels = width * height;
  if (totalPixels <= allowedPixels) return 1;
  return Math.min(1, Math.sqrt(allowedPixels / totalPixels));
}

/**
 * 2) Transform regions
 * Scales coordinates by `scale` and offsets Y by `offsetY` (for banded processing).
 * Only includes maskable types (Polygon & Brush).
 */
export function transformRegions(regions, scale, offsetY = 0) {
  const mapPoint = (p) => ({ x: p.x * scale, y: p.y * scale - offsetY });
  const mapBox = (b) => ({
    x: b.x * scale,
    y: b.y * scale - offsetY,
    width: b.width * scale,
    height: b.height * scale
  });

  return regions.filter(isMask).map((region) => ({
    ...region,
    ...(region.points ? { points: region.points.map(mapPoint) } : {}),
    ...(region.baseShape ? { baseShape: {
      ...region.baseShape, box: mapBox(region.baseShape.box),
      ...(region.baseShape.type === 'rle' ? { gridWidth: region.baseShape.box.width, scale } : {})
    } } : {}),
    ...(region.strokes ? { strokes: region.strokes.map((s) => ({ ...s, size: s.size * scale, points: s.points.map(mapPoint) })) } : {})
  }));
}

/**
 * 3) Count votes
 * votes[k * pixelCount + i] = number of raters who assigned pixel i to classIds[k].
 */
export function countVotes(rasters, classIds, pixelCount) {
  const index = new Int32Array(65536).fill(-1);
  classIds.forEach((id, k) => {
    if (id > 0 && id <= 65535) index[id] = k;
  });

  const R = rasters.length;
  const K = classIds.length;
  const votes = new (R > 255 ? Uint16Array : Uint8Array)(K * pixelCount);

  for (let r = 0; r < R; r++) {
    const raster = rasters[r];
    for (let i = 0; i < pixelCount; i++) {
      const classId = raster[i];
      if (classId) {
        const k = index[classId];
        if (k >= 0) votes[k * pixelCount + i] += 1;
      }
    }
  }

  return votes;
}

export function hasVoteConflict(votes, classCount, pixelCount, R, threshold) {
  if (R < 2 || classCount <= 0 || pixelCount <= 0) return false;
  const conflictLimit = threshold * R;
  for (let i = 0; i < pixelCount; i++) {
    let activeClasses = 0;
    for (let k = 0; k < classCount; k++) {
      const n = votes[k * pixelCount + i];
      if (!n) continue;
      if (n < conflictLimit) return true;
      activeClasses += 1;
      if (activeClasses > 1) return true;
    }
  }
  return false;
}

export function hasReviewConflict(annotations, width, height, classCount, threshold) {
  if (annotations.length < 2) return false;
  const scale = workingScale(width, height, annotations.length, classCount);
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  const classes = [...new Set(annotations.flatMap(({ regions }) => regions.filter(isMask).map(({ classId }) => classId)))];
  if (classes.length === 0) return false;
  const pixelCount = w * h;
  const rasters = annotations.map(({ regions }) => rasterizeMask(transformRegions(regions, scale), w, h));
  const votes = countVotes(rasters, classes, pixelCount);
  return hasVoteConflict(votes, classes.length, pixelCount, annotations.length, threshold);
}

/**
 * 4) Build display layers for Mode 3 (Consensus & Conflict)
 * - fill: RGBA where RGB is the color of the class with the most votes (or alternating
 *         4px diagonal stripes when 2+ classes are tied for max votes),
 *         and Alpha is proportional to P_max = best / R (scaled to 0-255).
 * - conflict: Alpha = 255 if any class has 0 < P_c < threshold OR multiple classes overlap/tie.
 * - overlap: Alpha = 255 if 2+ classes have votes at the same pixel (overlap or tie).
 */
export function buildLayers(votes, classIds, classes, pixelCount, R, threshold, workW = 0) {
  const fill = new Uint8ClampedArray(pixelCount * 4);
  const conflict = new Uint8ClampedArray(pixelCount * 4);
  const overlap = new Uint8ClampedArray(pixelCount * 4);
  const colors = classIds.map((id) => previewColor(classes?.find((c) => c.id === id), id));
  const conflictLimit = threshold * R;
  const K = classIds.length;

  const perClass = classIds.map(() => ({ any: 0, majority: 0, conflict: 0 }));
  let conflictPixels = 0;
  let overlapPixels = 0;

  for (let i = 0; i < pixelCount; i++) {
    let best = 0;
    let bestK = -1;
    let secondK = -1;
    let tieCount = 0;
    let activeClasses = 0;
    let isConflict = false;

    for (let k = 0; k < K; k++) {
      const n = votes[k * pixelCount + i];
      if (!n) continue;

      activeClasses += 1;
      perClass[k].any += 1;
      if (n * 2 > R) perClass[k].majority += 1;
      if (n < conflictLimit) {
        isConflict = true;
        perClass[k].conflict += 1;
      }

      if (n > best) {
        best = n;
        bestK = k;
        secondK = -1;
        tieCount = 1;
      } else if (n === best) {
        if (secondK < 0) secondK = k;
        tieCount += 1;
      }
    }

    const isMultiLabel = activeClasses > 1;
    const isTie = best > 0 && tieCount > 1;

    if (bestK >= 0 && R > 0) {
      let chosenK = bestK;
      if (isTie && secondK >= 0) {
        const stripe = workW > 0
          ? (((i % workW) + Math.floor(i / workW)) >> 2) & 1
          : i & 1;
        chosenK = stripe ? secondK : bestK;
      }
      const [r, g, b] = colors[chosenK];
      const alpha = Math.round((255 * best) / R);
      const offset = i * 4;
      fill[offset] = r;
      fill[offset + 1] = g;
      fill[offset + 2] = b;
      fill[offset + 3] = alpha;
    }

    if (isMultiLabel || isTie) {
      overlap[i * 4 + 3] = 255;
      overlapPixels += 1;
    }

    if (isConflict || isMultiLabel || isTie) {
      conflict[i * 4 + 3] = 255;
      conflictPixels += 1;
    }
  }

  return {
    fill,
    conflict,
    overlap,
    stats: {
      conflictPixels,
      overlapPixels,
      workPixels: pixelCount,
      perClass: classIds.map((id, k) => ({ classId: id, ...perClass[k] }))
    }
  };
}

/**
 * 5) Leave-one-out rater agreement metrics
 * For each rater u, compares their mask against majority of all other raters (R - 1).
 */
export function raterAgreement(rasters, votes, k, classId, pixelCount, R) {
  const otherR = R - 1;

  return rasters.map((raster) => {
    let mine = 0;
    let ref = 0;
    let inter = 0;

    if (otherR <= 0) {
      for (let i = 0; i < pixelCount; i++) {
        if (raster[i] === classId) mine += 1;
      }
      return {
        area: mine,
        dice: null,
        iou: null
      };
    }

    for (let i = 0; i < pixelCount; i++) {
      const own = raster[i] === classId ? 1 : 0;
      const othersVotes = votes[k * pixelCount + i] - own;
      const inRef = othersVotes * 2 > otherR ? 1 : 0;

      mine += own;
      ref += inRef;
      if (own && inRef) inter += 1;
    }

    const union = mine + ref - inter;
    return {
      area: mine,
      dice: mine + ref > 0 ? (2 * inter) / (mine + ref) : null,
      iou: union > 0 ? inter / union : null
    };
  });
}

export const formatAgreement = (value) => Number.isFinite(value) ? `${(value * 100).toFixed(1)}%` : '—';

/**
 * Douglas-Peucker line simplification
 */
function simplifyDouglasPeucker(points, sqTolerance) {
  if (points.length <= 2) return points;

  let maxSqDist = 0;
  let index = 0;
  const last = points.length - 1;

  for (let i = 1; i < last; i++) {
    const sqDist = getSqSegmentDist(points[i], points[0], points[last]);
    if (sqDist > maxSqDist) {
      index = i;
      maxSqDist = sqDist;
    }
  }

  if (maxSqDist > sqTolerance) {
    const left = simplifyDouglasPeucker(points.slice(0, index + 1), sqTolerance);
    const right = simplifyDouglasPeucker(points.slice(index), sqTolerance);
    return left.slice(0, left.length - 1).concat(right);
  }

  return [points[0], points[last]];
}

function getSqSegmentDist(p, p1, p2) {
  let x = p1.x;
  let y = p1.y;
  let dx = p2.x - x;
  let dy = p2.y - y;

  if (dx !== 0 || dy !== 0) {
    const t = ((p.x - x) * dx + (p.y - y) * dy) / (dx * dx + dy * dy);
    if (t > 1) {
      x = p2.x;
      y = p2.y;
    } else if (t > 0) {
      x += dx * t;
      y += dy * t;
    }
  }

  dx = p.x - x;
  dy = p.y - y;
  return dx * dx + dy * dy;
}

/**
 * 6) Trace contours from binary mask
 * Uses pixel-edge tracking to extract closed loops, then simplifies with Douglas-Peucker.
 */
export function traceContours(mask, width, height, { epsilon = 0.75 } = {}) {
  // Edge encoding: point (x, y) encoded as y * (width + 1) + x
  const W1 = width + 1;
  const encodePoint = (x, y) => y * W1 + x;
  const decodePoint = (idx) => ({ x: idx % W1, y: Math.floor(idx / W1) });

  // adjacency map for directed edges: startPoint -> [endPoint1, ...]
  const adj = new Map();
  const addEdge = (x1, y1, x2, y2) => {
    const p1 = encodePoint(x1, y1);
    const p2 = encodePoint(x2, y2);
    let list = adj.get(p1);
    if (!list) {
      list = [];
      adj.set(p1, list);
    }
    list.push(p2);
  };

  const getPixel = (x, y) => {
    if (x < 0 || x >= width || y < 0 || y >= height) return 0;
    return mask[y * width + x] ? 1 : 0;
  };

  // Scan boundary edges between 1 and 0
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!mask[y * width + x]) continue;

      // Top: if above is 0, directed edge from (x, y) -> (x+1, y)
      if (!getPixel(x, y - 1)) addEdge(x, y, x + 1, y);
      // Right: if right is 0, directed edge from (x+1, y) -> (x+1, y+1)
      if (!getPixel(x + 1, y)) addEdge(x + 1, y, x + 1, y + 1);
      // Bottom: if below is 0, directed edge from (x+1, y+1) -> (x, y+1)
      if (!getPixel(x, y + 1)) addEdge(x + 1, y + 1, x, y + 1);
      // Left: if left is 0, directed edge from (x, y+1) -> (x, y)
      if (!getPixel(x - 1, y)) addEdge(x, y + 1, x, y);
    }
  }

  // Chain edges into closed loops
  const loops = [];
  const sqTol = epsilon * epsilon;

  while (adj.size > 0) {
    const startNode = adj.keys().next().value;
    const loop = [decodePoint(startNode)];
    let curr = startNode;

    while (true) {
      const nextList = adj.get(curr);
      if (!nextList || nextList.length === 0) break;
      const nextNode = nextList.pop();
      if (nextList.length === 0) adj.delete(curr);

      if (nextNode === startNode) {
        break; // loop closed
      }
      loop.push(decodePoint(nextNode));
      curr = nextNode;
    }

    if (loop.length >= 3) {
      const simplified = simplifyDouglasPeucker(loop, sqTol);
      if (simplified.length >= 3) loops.push(simplified);
    }
  }

  return loops;
}

/**
 * Converts array of loops to SVG path `d` attribute, dividing coordinates by `scale`.
 */
export const contoursToPath = (loops, scale = 1) => {
  if (!loops || loops.length === 0) return '';
  const invScale = 1 / scale;
  return loops
    .map((loop) => 'M ' + loop.map((p) => `${(p.x * invScale).toFixed(2)},${(p.y * invScale).toFixed(2)}`).join(' L ') + ' Z')
    .join(' ');
};

/**
 * 7) Full-res consensus mask generation (by bands)
 * Computes strict majority: classId where votes * 2 > R.
 * Output is Uint16Array of size width * height (compatible with encodeMaskPng).
 */
export function consensusMaskFullRes(annotations, width, height, onProgress) {
  const output = new Uint16Array(width * height);
  const R = annotations.length;
  if (R === 0) return output;

  const band = Math.max(1, Math.floor((4 * 1024 * 1024) / width));

  for (let top = 0; top < height; top += band) {
    const rows = Math.min(band, height - top);
    const P = width * rows;

    const rasters = annotations.map((a) =>
      rasterizeMask(transformRegions(a.regions, 1, top), width, rows)
    );

    const classIdSet = new Set();
    for (const r of rasters) {
      for (let i = 0; i < P; i++) {
        if (r[i]) classIdSet.add(r[i]);
      }
    }

    const classIds = Array.from(classIdSet);
    const votes = countVotes(rasters, classIds, P);

    for (let i = 0; i < P; i++) {
      for (let k = 0; k < classIds.length; k++) {
        if (votes[k * P + i] * 2 > R) {
          output[(top * width) + i] = classIds[k];
          break; // At most one class can have > R / 2 votes
        }
      }
    }

    if (onProgress) onProgress(Math.min(1, (top + rows) / height));
  }

  return output;
}

/**
 * 8) Colorblind-safe palette (Okabe-Ito) & dash patterns for raters
 */
const RATER_COLORS = [
  '#E69F00', // Orange
  '#56B4E9', // Sky Blue
  '#009E73', // Bluish Green
  '#F0E442', // Yellow
  '#0072B2', // Blue
  '#D55E00', // Vermilion
  '#CC79A7', // Reddish Purple
  '#A78BFA'  // Purple accent
];

const RATER_DASHES = [
  '',             // solid
  '8 4',          // long dash
  '2 4',          // dot
  '10 3 2 3'      // dash-dot
];

export const raterStyle = (index) => ({
  color: RATER_COLORS[index % RATER_COLORS.length],
  dash: RATER_DASHES[Math.floor(index / RATER_COLORS.length) % RATER_DASHES.length]
});

export function hasMaskRegions(annotation) {
  return Array.isArray(annotation?.regions) && annotation.regions.some(isMask);
}

export function isExplicitNegativeAnnotation(annotation) {
  return annotation?.annotationState === 'negative';
}

export function isEmptyMaskAnnotation(annotation, pixelCount = null) {
  if (typeof pixelCount === 'number') return pixelCount === 0;
  return !hasMaskRegions(annotation);
}

export function defaultIncludedRaterIds(annotations, previousRaters = null, pixelCountsByUserId = null) {
  if (!Array.isArray(annotations) || annotations.length === 0) return [];
  if (Array.isArray(previousRaters) && previousRaters.length > 0) {
    const prevSet = new Set(previousRaters.map((item) => String(item.userId)));
    const matched = annotations.filter((ann) => prevSet.has(String(ann.userId))).map((ann) => ann.userId);
    if (matched.length > 0) return matched;
  }
  // Intentional negative confirmations are valid votes (0 pixels) and stay included alongside positive masks.
  const validVotes = annotations.filter(
    (ann) => isExplicitNegativeAnnotation(ann) || !isEmptyMaskAnnotation(ann, pixelCountsByUserId ? pixelCountsByUserId[ann.userId] : null)
  );
  if (validVotes.length > 0 && validVotes.length < annotations.length) {
    return validVotes.map((ann) => ann.userId);
  }
  return annotations.map((ann) => ann.userId);
}

export function uint16MaskToRegions(pixels, width, height, idFactory, { maxRuns = 60000 } = {}) {
  const boundsByClass = new Map();
  for (let y = 0; y < height; y++) {
    const rowStart = y * width;
    for (let x = 0; x < width; x++) {
      const classId = pixels[rowStart + x];
      if (!classId) continue;
      let b = boundsByClass.get(classId);
      if (!b) {
        b = { minX: x, maxX: x, minY: y, maxY: y };
        boundsByClass.set(classId, b);
      } else {
        if (x < b.minX) b.minX = x;
        if (x > b.maxX) b.maxX = x;
        if (y < b.minY) b.minY = y;
        if (y > b.maxY) b.maxY = y;
      }
    }
  }

  if (boundsByClass.size === 0) {
    return { exceededRunLimit: false, totalRuns: 0, regions: [] };
  }

  const classIds = Array.from(boundsByClass.keys()).sort((a, b) => a - b);
  const regions = [];
  let totalRuns = 0;

  for (const classId of classIds) {
    const b = boundsByClass.get(classId);
    const box = {
      x: b.minX,
      y: b.minY,
      width: b.maxX - b.minX + 1,
      height: b.maxY - b.minY + 1
    };
    const runs = [];

    for (let ly = 0; ly < box.height; ly++) {
      const rowOffset = (box.y + ly) * width + box.x;
      let lx = 0;
      while (lx < box.width) {
        if (pixels[rowOffset + lx] === classId) {
          const runStart = ly * box.width + lx;
          let runLen = 1;
          while (lx + runLen < box.width && pixels[rowOffset + lx + runLen] === classId) {
            runLen += 1;
          }
          totalRuns += 1;
          if (totalRuns > maxRuns) {
            return { exceededRunLimit: true, totalRuns, regions: null };
          }
          runs.push(runStart, runLen);
          lx += runLen;
        } else {
          lx += 1;
        }
      }
    }

    regions.push({
      id: typeof idFactory === 'function' ? idFactory() : `fm-${classId}`,
      type: 'brush',
      classId,
      visible: true,
      baseShape: { type: 'rle', box, runs },
      strokes: []
    });
  }

  return { exceededRunLimit: false, totalRuns, regions };
}
