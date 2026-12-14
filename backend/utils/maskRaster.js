const { createHash } = require('node:crypto');
const { encode: encodePng, decode: decodePng } = require('fast-png');
const { isMaskRegion, hasMaskRegions } = require('./segmentationState');

const BAND_MAX_PIXELS = 2 * 1024 * 1024;
const MAX_DIMENSION = 32768;
const MAX_TOTAL_PIXELS = 64 * 1024 * 1024;

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

function forEachRasterRun(shape, visit) {
  const { box, runs, gridWidth = box.width, scale = 1 } = shape;
  for (let i = 0; i < runs.length; i += 2) {
    const start = runs[i];
    visit(
      box.x + (start % gridWidth) * scale,
      box.y + Math.floor(start / gridWidth) * scale,
      runs[i + 1] * scale,
      scale
    );
  }
}

function getRegionVerticalBounds(region) {
  let minY = Infinity;
  let maxY = -Infinity;

  const includeY = (y) => {
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  };

  if (region.baseShape?.box) {
    includeY(region.baseShape.box.y);
    includeY(region.baseShape.box.y + region.baseShape.box.height);
  }
  if (Array.isArray(region.points)) {
    for (const point of region.points) includeY(point.y);
  }
  if (Array.isArray(region.strokes)) {
    for (const stroke of region.strokes) {
      if (stroke.mode === 'erase') continue;
      const radius = (Number(stroke.size) || 0) / 2;
      for (const point of stroke.points || []) {
        includeY(point.y - radius);
        includeY(point.y + radius);
      }
    }
  }

  if (!Number.isFinite(minY) || !Number.isFinite(maxY)) {
    return null;
  }
  return { minY, maxY };
}

function rasterizeBand(regions, width, bandHeight, offsetY, sharedLayer = null, emptyMasks = null) {
  const pixelCount = width * bandHeight;
  const output = new Uint16Array(pixelCount);
  const layer = sharedLayer && sharedLayer.length >= pixelCount
    ? sharedLayer.subarray(0, pixelCount)
    : new Uint8Array(pixelCount);

  const capsule = (a, b, radius, value) => {
    const ay = a.y - offsetY;
    const by = b.y - offsetY;
    const dx = b.x - a.x;
    const dy = by - ay;
    const length = dx * dx + dy * dy;
    const left = Math.max(0, Math.floor(Math.min(a.x, b.x) - radius));
    const right = Math.min(width - 1, Math.ceil(Math.max(a.x, b.x) + radius));
    const top = Math.max(0, Math.floor(Math.min(ay, by) - radius));
    const bottom = Math.min(bandHeight - 1, Math.ceil(Math.max(ay, by) + radius));
    if (left > right || top > bottom) return;
    const radiusSq = radius * radius;
    for (let y = top; y <= bottom; y++) {
      for (let x = left; x <= right; x++) {
        const t = length ? clamp(((x + 0.5 - a.x) * dx + (y + 0.5 - ay) * dy) / length, 0, 1) : 0;
        if ((x + 0.5 - a.x - t * dx) ** 2 + (y + 0.5 - ay - t * dy) ** 2 <= radiusSq) {
          layer[y * width + x] = value;
        }
      }
    }
  };

  for (const region of regions) {
    if (!isMaskRegion(region)) continue;
    if (!Number.isInteger(region.classId) || region.classId < 1 || region.classId > 65535) {
      throw new Error('ID lớp không hợp lệ.');
    }
    const vBounds = getRegionVerticalBounds(region);
    if (!vBounds || vBounds.maxY < offsetY || vBounds.minY > offsetY + bandHeight) {
      continue;
    }

    layer.fill(0);

    if (region.baseShape?.type === 'rle') {
      forEachRasterRun(region.baseShape, (x, y, runWidth, runHeight) => {
        const localY = y - offsetY;
        const left = Math.max(0, Math.ceil(x - 0.5));
        const right = Math.min(width, Math.ceil(x + runWidth - 0.5));
        const top = Math.max(0, Math.ceil(localY - 0.5));
        const bottom = Math.min(bandHeight, Math.ceil(localY + runHeight - 0.5));
        if (left >= right || top >= bottom) return;
        for (let row = top; row < bottom; row++) {
          layer.fill(1, row * width + left, row * width + right);
        }
      });
    } else if (region.baseShape) {
      const { type, box } = region.baseShape;
      const cx = box.x + box.width / 2;
      const cy = (box.y - offsetY) + box.height / 2;
      const rx = box.width / 2;
      const ry = box.height / 2;
      const left = Math.max(0, Math.floor(box.x));
      const right = Math.min(width, Math.ceil(box.x + box.width));
      const top = Math.max(0, Math.floor(box.y - offsetY));
      const bottom = Math.min(bandHeight, Math.ceil((box.y - offsetY) + box.height));
      const boxTop = box.y - offsetY;
      const boxBottom = boxTop + box.height;
      for (let y = top; y < bottom; y++) {
        for (let x = left; x < right; x++) {
          const inside = type === 'ellipse'
            ? ((x + 0.5 - cx) / rx) ** 2 + ((y + 0.5 - cy) / ry) ** 2 <= 1
            : x + 0.5 >= box.x && x + 0.5 < box.x + box.width && y + 0.5 >= boxTop && y + 0.5 < boxBottom;
          if (inside) layer[y * width + x] = 1;
        }
      }
    }

    if (region.type === 'polygon') {
      const points = region.points || [];
      if (points.length < 3) continue;
      const polyMinY = points.reduce((min, point) => Math.min(min, point.y), Infinity) - offsetY;
      const polyMaxY = points.reduce((max, point) => Math.max(max, point.y), -Infinity) - offsetY;
      const top = Math.max(0, Math.floor(polyMinY));
      const bottom = Math.min(bandHeight - 1, Math.ceil(polyMaxY));
      for (let y = top; y <= bottom; y++) {
        const scanY = y + 0.5 + offsetY;
        const intersections = [];
        for (let index = 0; index < points.length; index++) {
          const a = points[index];
          const b = points[(index + 1) % points.length];
          if ((a.y > scanY) !== (b.y > scanY)) {
            intersections.push(a.x + (scanY - a.y) * (b.x - a.x) / (b.y - a.y));
          }
        }
        intersections.sort((a, b) => a - b);
        for (let index = 0; index + 1 < intersections.length; index += 2) {
          const left = Math.max(0, Math.ceil(intersections[index] - 0.5));
          const right = Math.min(width, Math.ceil(intersections[index + 1] - 0.5));
          if (left < right) layer.fill(1, y * width + left, y * width + right);
        }
      }
    }

    for (const stroke of region.strokes || []) {
      const points = stroke.points || [];
      const radius = stroke.size / 2;
      const val = stroke.mode === 'erase' ? 0 : 1;
      for (let index = 0; index < points.length; index++) {
        capsule(points[Math.max(0, index - 1)], points[index], radius, val);
      }
    }

    // Check each layer before compositing. A later region can cover every pixel.
    const first = layer.indexOf(1);
    if (first === -1) continue;
    emptyMasks?.delete(region);
    for (let index = first; index < pixelCount; index++) {
      if (layer[index]) output[index] = region.classId;
    }
  }

  return output;
}

function validateDimensions(width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height) ||
      width < 1 || height < 1 || width > MAX_DIMENSION || height > MAX_DIMENSION ||
      width * height > MAX_TOTAL_PIXELS) {
    throw new Error('Kích thước mask không hợp lệ (tối đa 64 triệu pixel).');
  }
}

function rasterizeMask(regions, width, height) {
  validateDimensions(width, height);
  return rasterizeBand(regions || [], width, height, 0);
}

function evaluateRegionsMaskBanded(regions, width, height) {
  validateDimensions(width, height);
  if (!hasMaskRegions(regions)) {
    return { maskPixelCount: 0, maskClassIds: [], isEmpty: true, emptyRegionIds: [] };
  }

  const bandRows = Math.max(1, Math.min(height, Math.floor(BAND_MAX_PIXELS / width)));
  const sharedLayer = new Uint8Array(width * bandRows);
  const seenClasses = new Set();
  const emptyMasks = new Set(regions.filter(isMaskRegion));
  let maskPixelCount = 0;

  for (let top = 0; top < height; top += bandRows) {
    const rows = Math.min(bandRows, height - top);
    const band = rasterizeBand(regions, width, rows, top, sharedLayer, emptyMasks);
    for (let i = 0; i < band.length; i++) {
      const value = band[i];
      if (value) {
        maskPixelCount += 1;
        seenClasses.add(value);
      }
    }
  }

  const maskClassIds = Array.from(seenClasses).sort((a, b) => a - b);
  return {
    maskPixelCount,
    maskClassIds,
    emptyRegionIds: Array.from(emptyMasks, region => region.id),
    isEmpty: maskPixelCount === 0
  };
}

async function encodeMaskPng16FromBands(width, height, renderBandFn) {
  validateDimensions(width, height);
  const bandRows = Math.max(1, Math.min(height, Math.floor(BAND_MAX_PIXELS / width)));
  const seenClasses = new Set();
  let nonZeroPixelCount = 0;
  const allPixels = new Uint16Array(width * height);

  for (let top = 0; top < height; top += bandRows) {
    const rows = Math.min(bandRows, height - top);
    const bandPixels = renderBandFn(top, rows);
    if (bandPixels.length !== width * rows) {
      throw new Error('Dải mask không khớp kích thước ảnh.');
    }

    for (let i = 0; i < bandPixels.length; i++) {
      const value = bandPixels[i];
      if (value) {
        nonZeroPixelCount += 1;
        seenClasses.add(value);
      }
    }
    allPixels.set(bandPixels, top * width);
  }

  const pngBuffer = Buffer.from(encodePng({
    width,
    height,
    data: allPixels,
    depth: 16,
    channels: 1
  }));

  const sha256 = createHash('sha256').update(pngBuffer).digest('hex');
  return {
    pngBuffer,
    sha256,
    sizeBytes: pngBuffer.length,
    isEmpty: nonZeroPixelCount === 0,
    nonZeroPixelCount,
    presentClassIds: Array.from(seenClasses).sort((a, b) => a - b)
  };
}

async function encodeMaskPng16(pixels, width, height) {
  validateDimensions(width, height);
  if (!pixels || pixels.length !== width * height) {
    throw new Error('Mask không khớp kích thước ảnh.');
  }
  return encodeMaskPng16FromBands(width, height, (top, rows) =>
    pixels.subarray(top * width, (top + rows) * width)
  );
}

function decodeMaskPng16(input) {
  if (!input) {
    throw new Error('Dữ liệu PNG trống.');
  }
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const decoded = decodePng(bytes);
  validateDimensions(decoded.width, decoded.height);
  if (decoded.depth !== 16 || decoded.channels !== 1) {
    throw new Error(`PNG phải là Grayscale 16-bit (nhận được depth=${decoded.depth}, channels=${decoded.channels}).`);
  }
  const pixels = decoded.data instanceof Uint16Array ? decoded.data : new Uint16Array(decoded.data);
  if (pixels.length !== decoded.width * decoded.height) {
    throw new Error('Kích thước dữ liệu pixel PNG không khớp IHDR.');
  }
  return { width: decoded.width, height: decoded.height, bitDepth: 16, colorType: 0, pixels };
}

function uint16MaskToRegions(pixels, width, height, { maxRuns = 60000, idPrefix = 'fm' } = {}) {
  validateDimensions(width, height);
  if (!pixels || pixels.length !== width * height) {
    throw new Error('Mask không khớp kích thước ảnh.');
  }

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

  for (let idx = 0; idx < classIds.length; idx++) {
    const classId = classIds[idx];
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
      id: `${idPrefix}-${classId}-${idx + 1}`,
      type: 'brush',
      classId,
      visible: true,
      baseShape: { type: 'rle', box, runs },
      strokes: []
    });
  }

  return { exceededRunLimit: false, totalRuns, regions };
}

function applyBaseEraseStrokesBand(bandPixels, width, bandHeight, offsetY, baseEraseStrokes) {
  if (!Array.isArray(baseEraseStrokes) || baseEraseStrokes.length === 0) return;

  const eraseCapsule = (a, b, radius) => {
    const ay = a.y - offsetY;
    const by = b.y - offsetY;
    const dx = b.x - a.x;
    const dy = by - ay;
    const length = dx * dx + dy * dy;
    const left = Math.max(0, Math.floor(Math.min(a.x, b.x) - radius));
    const right = Math.min(width - 1, Math.ceil(Math.max(a.x, b.x) + radius));
    const top = Math.max(0, Math.floor(Math.min(ay, by) - radius));
    const bottom = Math.min(bandHeight - 1, Math.ceil(Math.max(ay, by) + radius));
    if (left > right || top > bottom) return;
    const radiusSq = radius * radius;
    for (let y = top; y <= bottom; y++) {
      for (let x = left; x <= right; x++) {
        const t = length ? clamp(((x + 0.5 - a.x) * dx + (y + 0.5 - ay) * dy) / length, 0, 1) : 0;
        if ((x + 0.5 - a.x - t * dx) ** 2 + (y + 0.5 - ay - t * dy) ** 2 <= radiusSq) {
          bandPixels[y * width + x] = 0;
        }
      }
    }
  };

  for (const stroke of baseEraseStrokes) {
    const points = stroke?.points || [];
    const radius = (Number(stroke?.size) || 0) / 2;
    if (radius <= 0 || points.length === 0) continue;
    for (let i = 0; i < points.length; i++) {
      eraseCapsule(points[Math.max(0, i - 1)], points[i], radius);
    }
  }
}

async function renderFinalMaskFromRegionsBanded({ regions = [], basePngBuffer = null, baseEraseStrokes = [], width, height }) {
  validateDimensions(width, height);
  let basePixels = null;
  if (basePngBuffer) {
    const decoded = decodeMaskPng16(basePngBuffer);
    if (decoded.width !== width || decoded.height !== height) {
      throw new Error('Base mask không khớp kích thước ảnh.');
    }
    basePixels = decoded.pixels;
  }

  const bandRows = Math.max(1, Math.min(height, Math.floor(BAND_MAX_PIXELS / width)));
  const sharedLayer = new Uint8Array(width * bandRows);

  const emptyMasks = new Set(regions.filter(isMaskRegion));
  const rendered = await encodeMaskPng16FromBands(width, height, (top, rows) => {
    const band = new Uint16Array(width * rows);
    if (basePixels) {
      band.set(basePixels.subarray(top * width, (top + rows) * width));
      if (Array.isArray(baseEraseStrokes) && baseEraseStrokes.length > 0) {
        applyBaseEraseStrokesBand(band, width, rows, top, baseEraseStrokes);
      }
    }
    if (hasMaskRegions(regions)) {
      const overlay = rasterizeBand(regions, width, rows, top, sharedLayer, emptyMasks);
      for (let i = 0; i < band.length; i++) {
        if (overlay[i]) band[i] = overlay[i];
      }
    }
    return band;
  });
  return { ...rendered, emptyRegionIds: Array.from(emptyMasks, region => region.id) };
}

async function renderFinalMaskFromConsensusBanded({ annotations = [], width, height }) {
  validateDimensions(width, height);
  const R = Array.isArray(annotations) ? annotations.length : 0;
  if (R === 0) {
    return encodeMaskPng16FromBands(width, height, (_top, rows) => new Uint16Array(width * rows));
  }

  const bandRows = Math.max(1, Math.min(height, Math.floor(BAND_MAX_PIXELS / width)));
  const sharedLayer = new Uint8Array(width * bandRows);

  return encodeMaskPng16FromBands(width, height, (top, rows) => {
    const P = width * rows;
    const out = new Uint16Array(P);
    const rasters = annotations.map((ann) => {
      if (ann?.annotationState === 'negative' || !hasMaskRegions(ann?.regions)) {
        return null;
      }
      return rasterizeBand(ann.regions, width, rows, top, sharedLayer);
    });

    const classSet = new Set();
    for (const r of rasters) {
      if (!r) continue;
      for (let i = 0; i < P; i++) {
        if (r[i]) classSet.add(r[i]);
      }
    }
    if (classSet.size === 0) return out;

    const classIds = Array.from(classSet);
    const index = new Int32Array(65536).fill(-1);
    classIds.forEach((cid, k) => {
      if (cid > 0 && cid <= 65535) index[cid] = k;
    });

    const votes = new (R > 255 ? Uint16Array : Uint8Array)(classIds.length * P);
    for (const r of rasters) {
      if (!r) continue;
      for (let i = 0; i < P; i++) {
        const cid = r[i];
        if (cid) {
          const k = index[cid];
          if (k >= 0) votes[k * P + i] += 1;
        }
      }
    }

    for (let i = 0; i < P; i++) {
      for (let k = 0; k < classIds.length; k++) {
        if (votes[k * P + i] * 2 > R) {
          out[i] = classIds[k];
          break;
        }
      }
    }

    return out;
  });
}

module.exports = {
  BAND_MAX_PIXELS,
  forEachRasterRun,
  rasterizeBand,
  rasterizeMask,
  evaluateRegionsMaskBanded,
  encodeMaskPng16FromBands,
  encodeMaskPng16,
  decodeMaskPng16,
  uint16MaskToRegions,
  applyBaseEraseStrokesBand,
  renderFinalMaskFromRegionsBanded,
  renderFinalMaskFromConsensusBanded
};
