import { encode as encodePng } from 'fast-png';
import { forEachRasterRun } from './rasterMask.js';

export const ANNOTATION_STATES = Object.freeze({
  UNANNOTATED: 'unannotated',
  ANNOTATED: 'annotated',
  NEGATIVE: 'negative'
});

export const isMask = (region) => region.type === 'polygon' || region.type === 'brush';

export const hasMaskRegions = (regions) => Array.isArray(regions) && regions.some(isMask);

export const resolveAnnotationState = (doc) => {
  if (!doc) return ANNOTATION_STATES.UNANNOTATED;
  const trustServerPixelCount = !doc.dirty && typeof doc.maskPixelCount === 'number';
  if (doc.annotationState === ANNOTATION_STATES.NEGATIVE) {
    return hasMaskRegions(doc.regions) ? ANNOTATION_STATES.ANNOTATED : ANNOTATION_STATES.NEGATIVE;
  }
  if (doc.annotationState === ANNOTATION_STATES.ANNOTATED) {
    if (trustServerPixelCount && doc.maskPixelCount <= 0) {
      return ANNOTATION_STATES.UNANNOTATED;
    }
    return hasMaskRegions(doc.regions) || doc.maskCount > 0 || (trustServerPixelCount && doc.maskPixelCount > 0)
      ? ANNOTATION_STATES.ANNOTATED
      : ANNOTATION_STATES.UNANNOTATED;
  }
  if (doc.annotationState === ANNOTATION_STATES.UNANNOTATED) {
    return ANNOTATION_STATES.UNANNOTATED;
  }
  if (trustServerPixelCount) {
    return doc.maskPixelCount > 0 ? ANNOTATION_STATES.ANNOTATED : ANNOTATION_STATES.UNANNOTATED;
  }
  return hasMaskRegions(doc.regions) || doc.maskCount > 0
    ? ANNOTATION_STATES.ANNOTATED
    : ANNOTATION_STATES.UNANNOTATED;
};

export const isCompletedAnnotationState = (state) =>
  state === ANNOTATION_STATES.ANNOTATED || state === ANNOTATION_STATES.NEGATIVE;

export function createClientId(cryptoObj = globalThis.crypto) {
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
    return cryptoObj.randomUUID();
  }
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    cryptoObj.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}-${Math.random().toString(36).slice(2, 10)}`;
}

const canonicalBox = (box) => box ? ({ x: box.x, y: box.y, width: box.width, height: box.height }) : undefined;
const canonicalPoints = (points) => Array.isArray(points) ? points.map((p) => ({ x: p.x, y: p.y })) : undefined;

const canonicalizeRegion = (region) => {
  const result = {
    id: region.id,
    classId: region.classId,
    type: region.type,
    visible: region.visible !== false
  };
  if (region.baseShape) {
    result.baseShape = {
      type: region.baseShape.type,
      box: canonicalBox(region.baseShape.box),
      ...(region.baseShape.type === 'rle' ? { runs: [...(region.baseShape.runs || [])] } : {})
    };
  }
  if (region.type === 'polygon') {
    result.points = canonicalPoints(region.points || []);
  }
  if (region.type === 'ellipse' || region.type === 'box') {
    result.box = canonicalBox(region.box);
  } else {
    result.strokes = (region.strokes || []).map((stroke) => ({
      mode: stroke.mode,
      size: stroke.size,
      points: canonicalPoints(stroke.points || [])
    }));
  }
  return result;
};

export function areRegionsEqual(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
  return JSON.stringify(left.map(canonicalizeRegion)) === JSON.stringify(right.map(canonicalizeRegion));
}
export const roiToMask = (region) => {
  if (!['box', 'ellipse'].includes(region.type) || !region.box) throw new Error('Hãy chọn Ellipse hoặc Box ROI để tạo mask.');
  return {
    id: region.id, type: 'brush', classId: region.classId, visible: region.visible,
    baseShape: { type: region.type, box: { ...region.box } }, strokes: []
  };
};
export const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
export const pathFor = (points) => points.map((point, index) => `${index ? 'L' : 'M'} ${point.x} ${point.y}`).join(' ') + (points.length === 1 ? ' l 0 0.001' : '');
export const viewportToImage = (point, view) => ({ x: (point.x - view.x) / view.scale, y: (point.y - view.y) / view.scale });
export const zoomAt = (view, scale, anchor) => {
  const point = viewportToImage(anchor, view);
  return { scale, x: anchor.x - point.x * scale, y: anchor.y - point.y * scale };
};
export function wheelZoomScale(scale, event, viewportHeight) {
  // Wheel deltas can be in pixels, lines or pages. Limit unusually large notches.
  const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewportHeight : 1;
  const pixels = clamp(event.deltaY * unit, -160, 160);
  return clamp(scale * Math.exp(-pixels * 0.0015), 0.01, 32);
}
export function zoomFrameScale(scale, target, elapsedMs) {
  // Ease in log space so zooming in and out have the same relative speed.
  const remaining = Math.log(target / scale) * Math.exp(-elapsedMs / 32);
  return Math.abs(remaining) < 0.001 ? target : target * Math.exp(-remaining);
}
export const boxFrom = (a, b) => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) });
export const regionPoints = (region) => {
  const box = region.box || region.baseShape?.box;
  const paintPoints = (region.strokes || [])
    .filter((stroke) => stroke.mode !== 'erase')
    .flatMap((stroke) => stroke.points);
  const positivePoints = [
    ...(box ? [{ x: box.x, y: box.y }, { x: box.x + box.width, y: box.y + box.height }] : []),
    ...(region.points || []),
    ...paintPoints
  ];
  if (positivePoints.length > 0) return positivePoints;
  return (region.strokes || []).flatMap((stroke) => stroke.points);
};
export const adjustBrushSizeStep = (currentSize, direction, limit = 1000) => {
  const step = Math.max(2, Math.round(Number(currentSize || 1) * 0.15));
  return clamp((Number(currentSize) || 1) + direction * step, 1, limit);
};
export const pickEraserTarget = (visibleMasks, hitId, selectedId) => {
  if (!Array.isArray(visibleMasks) || visibleMasks.length === 0) return null;
  if (selectedId) return visibleMasks.find(region => region.id === selectedId) || null;
  if (hitId) return visibleMasks.find(region => region.id === hitId) || null;
  return visibleMasks.length === 1 ? visibleMasks[0] : null;
};
export const translateRegion = (region, dx, dy) => {
  const move = (point) => ({ x: point.x + dx, y: point.y + dy });
  return {
    ...region,
    ...(region.box ? { box: { ...region.box, x: region.box.x + dx, y: region.box.y + dy } } : {}),
    ...(region.baseShape ? { baseShape: { ...region.baseShape, box: { ...region.baseShape.box, x: region.baseShape.box.x + dx, y: region.baseShape.box.y + dy } } } : {}),
    ...(region.points ? { points: region.points.map(move) } : {}),
    ...(region.strokes ? { strokes: region.strokes.map((stroke) => ({ ...stroke, points: stroke.points.map(move) })) } : {})
  };
};

// Pixel centres and hard coverage produce exact IDs, never blended RGB values.
// Visibility/opacity are display settings. All masks are exported; ROI is excluded.
export function rasterizeMask(regions, width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width * height > 64 * 1024 * 1024) throw new Error('Kích thước mask không hợp lệ (tối đa 64 triệu pixel).');
  const output = new Uint16Array(width * height);
  rasterizeLayers(regions, width, height, output);
  return output;
}

// Use the same pixel-centre test as PNG export, independent of zoom and opacity.
// Only allocate a layer for the edited region's bounds, excluding eraser paths.
export function regionHasMaskPixels(region, width, height) {
  if (!isMask(region)) return false;
  let left = width, top = height, right = 0, bottom = 0;
  const include = (x, y, radius = 0) => {
    left = Math.min(left, x - radius);
    top = Math.min(top, y - radius);
    right = Math.max(right, x + radius);
    bottom = Math.max(bottom, y + radius);
  };
  const box = region.baseShape?.box;
  if (box) {
    include(box.x, box.y);
    include(box.x + box.width, box.y + box.height);
  }
  for (const point of region.points || []) include(point.x, point.y);
  for (const stroke of region.strokes || []) {
    if (stroke.mode === 'erase') continue;
    for (const point of stroke.points) include(point.x, point.y, stroke.size / 2);
  }
  left = Math.max(0, Math.floor(left));
  top = Math.max(0, Math.floor(top));
  const w = Math.min(width, Math.ceil(right)) - left;
  const h = Math.min(height, Math.ceil(bottom)) - top;
  if (w <= 0 || h <= 0) return false;
  // Stop at the first surviving band instead of replaying a large eraser over the whole image.
  const rows = 64;
  for (let y = 0; y < h; y += rows) {
    const local = translateRegion(region, -left, -top - y);
    if (rasterizeLayers([local], w, Math.min(rows, h - y)).includes(1)) return true;
  }
  return false;
}

export function removeErasedMasks(regions, width, height) {
  return regions.filter(region => !isMask(region) ||
    !region.strokes?.some(stroke => stroke.mode === 'erase') ||
    regionHasMaskPixels(region, width, height));
}

function rasterizeLayers(regions, width, height, output = null) {
  const layer = new Uint8Array(width * height);
  const capsule = (a, b, radius, value) => {
    const dx = b.x - a.x, dy = b.y - a.y, length = dx * dx + dy * dy;
    const left = Math.max(0, Math.floor(Math.min(a.x, b.x) - radius));
    const right = Math.min(width - 1, Math.ceil(Math.max(a.x, b.x) + radius));
    const top = Math.max(0, Math.floor(Math.min(a.y, b.y) - radius));
    const bottom = Math.min(height - 1, Math.ceil(Math.max(a.y, b.y) + radius));
    for (let y = top; y <= bottom; y++) {
      for (let x = left; x <= right; x++) {
        const t = length ? clamp(((x + 0.5 - a.x) * dx + (y + 0.5 - a.y) * dy) / length, 0, 1) : 0;
        if ((x + 0.5 - a.x - t * dx) ** 2 + (y + 0.5 - a.y - t * dy) ** 2 <= radius * radius) layer[y * width + x] = value;
      }
    }
  };
  for (const region of regions) {
    if (!isMask(region)) continue;
    if (!Number.isInteger(region.classId) || region.classId < 1 || region.classId > 65535) throw new Error('ID lớp không hợp lệ.');
    layer.fill(0);
    if (region.baseShape?.type === 'rle') {
      forEachRasterRun(region.baseShape, (x, y, runWidth, runHeight) => {
        const left = Math.max(0, Math.ceil(x - 0.5)), right = Math.min(width, Math.ceil(x + runWidth - 0.5));
        const top = Math.max(0, Math.ceil(y - 0.5)), bottom = Math.min(height, Math.ceil(y + runHeight - 0.5));
        if (left >= right) return;
        for (let row = top; row < bottom; row++) layer.fill(1, row * width + left, row * width + right);
      });
    } else if (region.baseShape) {
      const { type, box } = region.baseShape;
      const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
      const left = Math.max(0, Math.floor(box.x)), right = Math.min(width, Math.ceil(box.x + box.width));
      const top = Math.max(0, Math.floor(box.y)), bottom = Math.min(height, Math.ceil(box.y + box.height));
      for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
        const inside = type === 'ellipse'
          ? ((x + 0.5 - cx) / (box.width / 2)) ** 2 + ((y + 0.5 - cy) / (box.height / 2)) ** 2 <= 1
          : x + 0.5 >= box.x && x + 0.5 < box.x + box.width && y + 0.5 >= box.y && y + 0.5 < box.y + box.height;
        if (inside) layer[y * width + x] = 1;
      }
    }
    if (region.type === 'polygon') {
      const points = region.points || [];
      if (points.length < 3) continue;
      const top = Math.max(0, Math.floor(points.reduce((min, point) => Math.min(min, point.y), height)));
      const bottom = Math.min(height - 1, Math.ceil(points.reduce((max, point) => Math.max(max, point.y), 0)));
      for (let y = top; y <= bottom; y++) {
        const intersections = [];
        for (let index = 0; index < points.length; index++) {
          const a = points[index], b = points[(index + 1) % points.length];
          if ((a.y > y + 0.5) !== (b.y > y + 0.5)) intersections.push(a.x + (y + 0.5 - a.y) * (b.x - a.x) / (b.y - a.y));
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
      for (let index = 0; index < stroke.points.length; index++) {
        capsule(stroke.points[Math.max(0, index - 1)], stroke.points[index], stroke.size / 2, stroke.mode === 'erase' ? 0 : 1);
      }
    }
    if (output) {
      for (let index = 0; index < output.length; index++) if (layer[index]) output[index] = region.classId;
    }
  }
  return layer;
}

// True single-channel, 16-bit grayscale PNG. Pixel value = class ID (0 = background).
export async function encodeMaskPng(pixels, width, height) {
  if (pixels.length !== width * height) throw new Error('Mask không khớp kích thước ảnh.');
  const data = pixels instanceof Uint16Array ? pixels : new Uint16Array(pixels);
  const encoded = encodePng({ width, height, data, depth: 16, channels: 1 });
  return new Blob([encoded], { type: 'image/png' });
}

export const previewColor = (entry, id) => {
  const hex = /^#([0-9a-f]{6})$/i.exec(entry?.color || '');
  if (hex) return [0, 2, 4].map((offset) => parseInt(hex[1].slice(offset, offset + 2), 16));
  // Matches the HSL palette used by segmentationValidation for later classes.
  const hue = (id * 137.508) % 360;
  const chroma = (1 - Math.abs(2 * 0.45 - 1)) * 0.72;
  const secondary = chroma * (1 - Math.abs((hue / 60) % 2 - 1));
  const offset = 0.45 - chroma / 2;
  const rgb = [[chroma, secondary, 0], [secondary, chroma, 0], [0, chroma, secondary], [0, secondary, chroma], [secondary, 0, chroma], [chroma, 0, secondary]][Math.floor(hue / 60)];
  return rgb.map((value) => Math.round((value + offset) * 255));
};

async function encodeColoredMaskPng(pixels, width, height, classes, transparent) {
  if (pixels.length !== width * height) throw new Error('Mask không khớp kích thước ảnh.');
  const colors = new Map(classes.map((entry) => [entry.id, previewColor(entry, entry.id)]));
  colors.set(0, [0, 0, 0]);
  const channels = transparent ? 4 : 3;
  const raw = new Uint8Array(width * height * channels);
  for (let i = 0; i < pixels.length; i++) {
    const id = pixels[i];
    if (!colors.has(id)) colors.set(id, previewColor(null, id));
    const outIdx = i * channels;
    raw.set(colors.get(id), outIdx);
    if (transparent) raw[outIdx + 3] = id === 0 ? 0 : 255;
  }
  const encoded = encodePng({ width, height, data: raw, depth: 8, channels });
  return new Blob([encoded], { type: 'image/png' });
}

// Human-readable RGB preview. The training mask above retains the exact IDs.
export const encodeMaskPreviewPng = (pixels, width, height, classes = []) => encodeColoredMaskPng(pixels, width, height, classes, false);
// Transparent background allows a precise overlay without darkening the source image.
export const encodeMaskOverlayPng = (pixels, width, height, classes = []) => encodeColoredMaskPng(pixels, width, height, classes, true);
