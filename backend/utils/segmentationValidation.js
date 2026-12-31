const { z } = require('zod');
const { ANNOTATION_STATES, hasMaskRegions } = require('./segmentationState');
const { throwHttpError } = require('./httpError');

const fail = (message, status = 400) => throwHttpError(status, message);

const palette = ['#2563eb', '#16a34a', '#dc2626', '#9333ea', '#d97706', '#0891b2', '#db2777', '#4f46e5'];

// IDs survive label renames and are never reassigned after deletion.
const buildClassCatalog = (saved = [], labels = [], migration = null) => {
  const entries = saved.map((entry) => ({ id: entry.id, name: entry.name, color: entry.color, active: false }));
  if (migration?.type === 'rename') {
    const entry = entries.find((item) => item.name === migration.from && saved.find((old) => old.id === item.id)?.active);
    if (entry) entry.name = migration.to;
  }
  let next = Math.max(0, ...entries.map((entry) => entry.id)) + 1;
  for (const name of labels) {
    let entry = entries.find((item) => item.name === name && (saved.find((old) => old.id === item.id)?.active || migration?.to === name));
    if (!entry) {
      if (next > 65535) fail('Dataset đã dùng hết ID lớp cho mask 16 bit.');
      entry = { id: next, name, color: palette[next - 1] || `hsl(${(next * 137.508) % 360} 72% 45%)`, active: true };
      next += 1;
      entries.push(entry);
    }
    entry.active = true;
  }
  return entries;
};

const finiteBetween = (min, max, msg) =>
  z.number({ message: msg }).finite(msg).min(min, msg).max(max, msg);

function buildDimensionsSchema() {
  return z.object({
    width: z.number({ message: 'Kích thước ảnh không hợp lệ (tối đa 64 triệu pixel).' })
      .int('Kích thước ảnh không hợp lệ (tối đa 64 triệu pixel).')
      .min(1, 'Kích thước ảnh không hợp lệ (tối đa 64 triệu pixel).')
      .max(32768, 'Kích thước ảnh không hợp lệ (tối đa 64 triệu pixel).'),
    height: z.number({ message: 'Kích thước ảnh không hợp lệ (tối đa 64 triệu pixel).' })
      .int('Kích thước ảnh không hợp lệ (tối đa 64 triệu pixel).')
      .min(1, 'Kích thước ảnh không hợp lệ (tối đa 64 triệu pixel).')
      .max(32768, 'Kích thước ảnh không hợp lệ (tối đa 64 triệu pixel).')
  }).refine((d) => d.width * d.height <= 64 * 1024 * 1024, {
    message: 'Kích thước ảnh không hợp lệ (tối đa 64 triệu pixel).'
  });
}

function parseOrFail(schema, input) {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    fail(parsed.error.issues[0]?.message || 'Dữ liệu segmentation không hợp lệ.');
  }
  return parsed.data;
}

function buildGeometrySchemas(width, height, pointMsg = 'Tọa độ vùng không hợp lệ hoặc có quá nhiều điểm.') {
  const pointSchema = z.object({
    x: finiteBetween(0, width, pointMsg),
    y: finiteBetween(0, height, pointMsg)
  }).transform((p) => ({ x: p.x, y: p.y }));

  const boxMsg = 'ROI hoặc mask nằm ngoài kích thước ảnh.';
  const boxSchema = z.object({
    x: finiteBetween(0, width, boxMsg),
    y: finiteBetween(0, height, boxMsg),
    width: finiteBetween(0.01, width, boxMsg),
    height: finiteBetween(0.01, height, boxMsg)
  }).refine((b) => b.x + b.width <= width + 0.00001 && b.y + b.height <= height + 0.00001, {
    message: boxMsg
  }).transform((b) => ({ x: b.x, y: b.y, width: b.width, height: b.height }));

  const maxBrush = Math.max(width, height) * 2;
  const strokeMsg = 'Nét Brush/Eraser không hợp lệ.';
  const strokeSchema = z.object({
    mode: z.enum(['paint', 'erase'], { message: strokeMsg }),
    size: finiteBetween(0.25, maxBrush, strokeMsg),
    points: z.array(pointSchema, { message: strokeMsg }).min(1, strokeMsg)
  });

  return { pointSchema, boxSchema, strokeSchema };
}

function validateRasterRuns(runs, box, runCounter) {
  if (!Object.values(box).every(Number.isInteger) || !Array.isArray(runs) || !runs.length || runs.length % 2) {
    fail('Mask raster không hợp lệ.');
  }
  runCounter.count += runs.length / 2;
  if (runCounter.count > 60000) {
    fail('Annotation vượt giới hạn 60.000 dải pixel mask.');
  }
  let previousEnd = 0;
  for (let i = 0; i < runs.length; i += 2) {
    const start = runs[i];
    const length = runs[i + 1];
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(length) ||
      start < previousEnd ||
      length < 1 ||
      start + length > box.width * box.height ||
      (start % box.width) + length > box.width
    ) {
      fail('Dải pixel mask không hợp lệ.');
    }
    previousEnd = start + length;
  }
  return runs;
}

const validateAnnotation = (body, classes) => {
  const headerSchema = buildDimensionsSchema().extend({
    revision: z.number({ message: 'Thiếu phiên bản annotation hợp lệ.' })
      .refine((v) => Number.isSafeInteger(v) && v >= 0, 'Thiếu phiên bản annotation hợp lệ.'),
    regions: z.array(z.any(), { message: 'Annotation tối đa 1000 vùng.' }).max(1000, 'Annotation tối đa 1000 vùng.'),
    annotationState: z.enum(Object.values(ANNOTATION_STATES), { message: 'Trạng thái annotation không hợp lệ.' }).optional()
  });

  const { width, height, revision, regions, annotationState } = parseOrFail(headerSchema, body || {});
  const activeIds = new Set(classes.filter((item) => item.active).map((item) => item.id));
  const { pointSchema, boxSchema, strokeSchema } = buildGeometrySchemas(width, height);

  const ids = new Set();
  const pointCounter = { count: 0 };
  const runCounter = { count: 0 };

  const countPoints = (pts) => {
    pointCounter.count += pts.length;
    if (pointCounter.count > 200000) fail('Tọa độ vùng không hợp lệ hoặc có quá nhiều điểm.');
    return pts;
  };

  const regionBaseSchema = z.object({
    id: z.string({ message: 'ID vùng không hợp lệ hoặc trùng nhau.' })
      .regex(/^[a-zA-Z0-9_-]{1,80}$/, 'ID vùng không hợp lệ hoặc trùng nhau.'),
    classId: z.number({ message: 'Vùng dùng nhãn đã xóa hoặc không thuộc dataset. Hãy đổi nhãn hoặc xóa vùng đó.' })
      .refine((id) => activeIds.has(id), 'Vùng dùng nhãn đã xóa hoặc không thuộc dataset. Hãy đổi nhãn hoặc xóa vùng đó.'),
    type: z.enum(['polygon', 'brush', 'ellipse', 'box'], { message: 'Loại vùng không được hỗ trợ.' }),
    visible: z.boolean().optional(),
    baseShape: z.object({
      type: z.enum(['box', 'ellipse', 'rle'], { message: 'Hình gốc của mask chuyển từ ROI không hợp lệ.' }),
      box: boxSchema,
      runs: z.any().optional()
    }, { message: 'Hình gốc của mask chuyển từ ROI không hợp lệ.' }).optional(),
    points: z.any().optional(),
    box: z.any().optional(),
    strokes: z.any().optional()
  });

  const normalized = regions.map((raw) => {
    const base = parseOrFail(regionBaseSchema, raw);
    if (ids.has(base.id)) fail('ID vùng không hợp lệ hoặc trùng nhau.');
    ids.add(base.id);

    const result = { id: base.id, classId: base.classId, type: base.type, visible: base.visible !== false };

    if (raw.baseShape !== undefined) {
      if (base.type !== 'brush' || !base.baseShape) {
        fail('Hình gốc của mask chuyển từ ROI không hợp lệ.');
      }
      result.baseShape = { type: base.baseShape.type, box: base.baseShape.box };
      if (base.baseShape.type === 'rle') {
        result.baseShape.runs = validateRasterRuns(raw.baseShape.runs, result.baseShape.box, runCounter);
      }
    }

    if (base.type === 'polygon') {
      const pts = parseOrFail(
        z.array(pointSchema, { message: 'Polygon cần ít nhất 3 điểm.' }).min(3, 'Polygon cần ít nhất 3 điểm.'),
        raw.points
      );
      result.points = countPoints(pts);
    }

    if (base.type === 'ellipse' || base.type === 'box') {
      result.box = parseOrFail(boxSchema, raw.box);
    } else {
      const strokes = parseOrFail(
        z.array(strokeSchema, { message: 'Quá nhiều nét vẽ trong một vùng.' })
          .max(2000, 'Quá nhiều nét vẽ trong một vùng.')
          .default([]),
        raw.strokes
      );
      // Polygon vertices form the base mask. Replay validated paint/erase strokes in order.
      for (const stroke of strokes) countPoints(stroke.points);
      result.strokes = strokes.map((s) => ({ mode: s.mode, size: s.size, points: s.points }));
      if (base.type === 'brush' && !result.baseShape && !result.strokes.some((stroke) => stroke.mode === 'paint')) {
        fail('Vùng Brush cần ít nhất một nét tô hoặc hình được chuyển từ ROI.');
      }
    }

    return result;
  });

  if (annotationState === ANNOTATION_STATES.NEGATIVE && normalized.length > 0) {
    fail('Không thể xác nhận âm tính khi vẫn còn mask hoặc ROI. Hãy xóa các vùng trước.');
  }
  if (annotationState === ANNOTATION_STATES.ANNOTATED && !hasMaskRegions(normalized)) {
    fail('Không thể lưu trạng thái đã gán khi chưa có vùng mask hợp lệ (Polygon hoặc Brush).');
  }

  return { width, height, revision, regions: normalized, requestedAnnotationState: annotationState ?? null };
};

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

const canonicalizeRegions = (regions) => (Array.isArray(regions) ? regions.map(canonicalizeRegion) : []);

const areRegionsEqual = (left, right) => {
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
  return JSON.stringify(canonicalizeRegions(left)) === JSON.stringify(canonicalizeRegions(right));
};

const validateFinalMaskRegions = (regions, width, height, classes, baseEraseStrokes = []) => {
  parseOrFail(buildDimensionsSchema(), { width, height });
  if (!Array.isArray(regions) || regions.length > 1000) {
    fail('Final Mask tối đa 1000 vùng.');
  }
  for (const region of regions) {
    if (region && (region.type === 'box' || region.type === 'ellipse')) {
      fail('ROI chưa chuyển thành mask không được đưa vào Final Mask.');
    }
  }
  const activeSnapshotClasses = (classes || []).map((item) => ({
    id: item.id,
    name: item.name,
    color: item.color,
    active: true
  }));
  const validated = validateAnnotation(
    { width, height, revision: 0, regions },
    activeSnapshotClasses
  );

  const eraseSchema = z.array(
    z.object({
      mode: z.literal('erase', { message: 'Nét tẩy trên nền mask không hợp lệ.' }),
      size: finiteBetween(0.25, Math.max(width, height) * 2, 'Nét tẩy trên nền mask không hợp lệ.'),
      points: z.array(
        z.object({
          x: finiteBetween(0, width, 'Tọa độ nét tẩy không hợp lệ hoặc quá nhiều điểm.'),
          y: finiteBetween(0, height, 'Tọa độ nét tẩy không hợp lệ hoặc quá nhiều điểm.')
        }, { message: 'Tọa độ nét tẩy không hợp lệ hoặc quá nhiều điểm.' }),
        { message: 'Nét tẩy trên nền mask không hợp lệ.' }
      ).min(1, 'Nét tẩy trên nền mask không hợp lệ.')
    }, { message: 'Nét tẩy trên nền mask không hợp lệ.' }),
    { message: 'Quá nhiều nét tẩy trên nền mask.' }
  ).max(2000, 'Quá nhiều nét tẩy trên nền mask.');

  const parsedErase = parseOrFail(eraseSchema, baseEraseStrokes);
  let erasePointCount = 0;
  for (const stroke of parsedErase) {
    erasePointCount += stroke.points.length;
    if (erasePointCount > 200000) {
      fail('Tọa độ nét tẩy không hợp lệ hoặc quá nhiều điểm.');
    }
  }

  return {
    regions: validated.regions,
    baseEraseStrokes: parsedErase.map((s) => ({
      mode: 'erase',
      size: s.size,
      points: s.points.map((pt) => ({ x: pt.x, y: pt.y }))
    }))
  };
};

module.exports = { buildClassCatalog, validateAnnotation, validateFinalMaskRegions, areRegionsEqual };
