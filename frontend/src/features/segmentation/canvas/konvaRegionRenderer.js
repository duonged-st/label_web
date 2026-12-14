import { forEachRasterRun } from '../utils/rasterMask.js';
import { isMask } from '../utils/segmentation.js';

export function regionHandlePoints(region) {
  if (!region) return [];
  if (region.box) {
    return [0, 1, 2, 3].map((corner) => ({
      x: region.box.x + (corner & 1 ? region.box.width : 0),
      y: region.box.y + (corner & 2 ? region.box.height : 0)
    }));
  }
  // Keep the original vertex indices for dragging, but hide handles in erased areas.
  return (region.points || []).map(point =>
    region.strokes?.some(stroke => stroke.mode === 'erase' && isPointOnStroke(point, stroke)) ? null : point
  );
}

export function hitTestSelectedHandle(region, point, scale = 1) {
  if (!region || !region.visible) return null;
  const pts = regionHandlePoints(region);
  const maxDistSq = (8 / Math.max(0.01, scale)) ** 2;
  let best = null;
  let bestDistSq = maxDistSq;
  for (let i = 0; i < pts.length; i++) {
    if (!pts[i]) continue;
    const dx = point.x - pts[i].x;
    const dy = point.y - pts[i].y;
    const d2 = dx * dx + dy * dy;
    if (d2 <= bestDistSq) {
      bestDistSq = d2;
      best = { kind: region.box ? 'resize' : 'vertex', index: i };
    }
  }
  return best;
}

export function isPointInPolygon(point, points) {
  if (!Array.isArray(points) || points.length < 3) return false;
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const xi = points[i].x;
    const yi = points[i].y;
    const xj = points[j].x;
    const yj = points[j].y;
    const intersects = ((yi > point.y) !== (yj > point.y)) &&
      (point.x < ((xj - xi) * (point.y - yi)) / (yj - yi) + xi);
    if (intersects) inside = !inside;
  }
  return inside;
}

function isPointOnStroke(point, stroke) {
  const pts = stroke?.points || [];
  if (!pts.length) return false;
  const radius = (Number(stroke.size) || 0) / 2;
  const radiusSq = radius * radius;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[Math.max(0, i - 1)];
    const b = pts[i];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lenSq = dx * dx + dy * dy;
    const t = lenSq ? Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / lenSq)) : 0;
    const distSq = (point.x - a.x - t * dx) ** 2 + (point.y - a.y - t * dy) ** 2;
    if (distSq <= radiusSq) return true;
  }
  return false;
}

function isPointInBox(point, box) {
  return Boolean(
    box &&
    point.x >= box.x &&
    point.x <= box.x + box.width &&
    point.y >= box.y &&
    point.y <= box.y + box.height
  );
}

function isPointInEllipse(point, box) {
  if (!box || box.width <= 0 || box.height <= 0) return false;
  const rx = box.width / 2;
  const ry = box.height / 2;
  const cx = box.x + rx;
  const cy = box.y + ry;
  return ((point.x - cx) / rx) ** 2 + ((point.y - cy) / ry) ** 2 <= 1;
}

function isPointInRasterRuns(point, baseShape) {
  const { box } = baseShape || {};
  if (!isPointInBox(point, box)) return false;
  let hit = false;
  forEachRasterRun(baseShape, (x, y, w, h) => {
    if (!hit && point.x >= x && point.x < x + w && point.y >= y && point.y < y + h) {
      hit = true;
    }
  });
  return hit;
}

export function isPointInRegion(region, point, scale = 1) {
  if (!region) return false;
  if (region.box) {
    const pad = 6 / Math.max(0.01, scale);
    const expanded = {
      x: region.box.x - pad,
      y: region.box.y - pad,
      width: region.box.width + pad * 2,
      height: region.box.height + pad * 2
    };
    return region.type === 'ellipse'
      ? isPointInEllipse(point, expanded)
      : isPointInBox(point, expanded);
  }

  let inside = false;
  if (region.type === 'polygon') {
    inside = isPointInPolygon(point, region.points);
  } else if (region.baseShape) {
    const { type, box } = region.baseShape;
    if (type === 'rle') inside = isPointInRasterRuns(point, region.baseShape);
    else if (type === 'ellipse') inside = isPointInEllipse(point, box);
    else if (type === 'box') inside = isPointInBox(point, box);
  }

  for (const stroke of region.strokes || []) {
    if (isPointOnStroke(point, stroke)) {
      inside = stroke.mode !== 'erase';
    }
  }
  return inside;
}

export function hitTestRegionsAtPoint(regions, point, scale = 1, { masksOnly = false } = {}) {
  if (!Array.isArray(regions) || !point) return null;
  for (let i = regions.length - 1; i >= 0; i--) {
    const region = regions[i];
    if (!region?.visible) continue;
    if (masksOnly && !isMask(region)) continue;
    if (isPointInRegion(region, point, scale)) return region;
  }
  return null;
}

export function needsOffscreenMaskCanvas(region) {
  if (!region) return false;
  if (region.baseShape?.type === 'rle') return true;
  if (Array.isArray(region.strokes) && region.strokes.some((s) => s.mode === 'erase')) return true;
  if (region.type === 'polygon' && Array.isArray(region.points) && region.points.length >= 3) {
    // Use canvas evenodd for polygon so self-intersecting / holed polygons match SVG fillRule="evenodd" and rasterizeMask.
    return true;
  }
  return false;
}

export function drawStrokeToCanvasContext(ctx, stroke, color) {
  const pts = stroke?.points || [];
  if (!pts.length) return;
  ctx.save();
  ctx.globalCompositeOperation = stroke.mode === 'erase' ? 'destination-out' : 'source-over';
  if (pts.length === 1) {
    ctx.beginPath();
    ctx.arc(pts[0].x, pts[0].y, stroke.size / 2, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
  } else {
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) {
      ctx.lineTo(pts[i].x, pts[i].y);
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = stroke.size;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();
  }
  ctx.restore();
}

export function renderRegionMaskToCanvas(region, color, width, height) {
  if (typeof document === 'undefined' || !width || !height) return null;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  paintMask(ctx, region, color);
  return canvas;
}

function paintMask(ctx, region, color) {
  ctx.fillStyle = color;

  if (region.type === 'polygon' && Array.isArray(region.points) && region.points.length >= 3) {
    ctx.beginPath();
    ctx.moveTo(region.points[0].x, region.points[0].y);
    for (let i = 1; i < region.points.length; i++) {
      ctx.lineTo(region.points[i].x, region.points[i].y);
    }
    ctx.closePath();
    ctx.fill('evenodd');
  } else if (region.baseShape) {
    const { type, box } = region.baseShape;
    if (type === 'rle') {
      forEachRasterRun(region.baseShape, (x, y, runW, runH) => {
        ctx.fillRect(x, y, runW, runH);
      });
    } else if (type === 'box') {
      ctx.fillRect(box.x, box.y, box.width, box.height);
    } else if (type === 'ellipse') {
      ctx.beginPath();
      ctx.ellipse(box.x + box.width / 2, box.y + box.height / 2, box.width / 2, box.height / 2, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  for (const stroke of region.strokes || []) {
    drawStrokeToCanvasContext(ctx, stroke, color);
  }
}

// Draw an inner contour from the actual mask alpha, including holes and disconnected parts.
// Padding avoids creating a false edge where the viewport cuts through a zoomed mask.
export function renderMaskOutline({ region, color, view, stageWidth, stageHeight, width, height, selectedCanvas }) {
  const pad = 2;
  const mask = document.createElement('canvas');
  mask.width = stageWidth + pad * 2;
  mask.height = stageHeight + pad * 2;
  const ctx = mask.getContext('2d');
  if (!ctx) return null;
  ctx.translate(view.x + pad, view.y + pad);
  ctx.scale(view.scale, view.scale);
  ctx.beginPath();
  ctx.rect(0, 0, width, height);
  ctx.clip();
  if (selectedCanvas) {
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(selectedCanvas, 0, 0);
  } else {
    paintMask(ctx, region, color);
  }

  // Subtract the intersection of four shifted copies from the original mask.
  const edge = document.createElement('canvas');
  edge.width = stageWidth;
  edge.height = stageHeight;
  const out = edge.getContext('2d');
  if (!out) return null;
  out.drawImage(mask, 0, -pad);
  out.globalCompositeOperation = 'destination-in';
  out.drawImage(mask, -2 * pad, -pad);
  out.drawImage(mask, -pad, 0);
  out.drawImage(mask, -pad, -2 * pad);
  out.globalCompositeOperation = 'source-out';
  out.drawImage(mask, -pad, -pad);
  return edge;
}
