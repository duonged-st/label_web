import { z } from 'zod';

const id = z.string().min(1);
const region = z.looseObject({ id });
const image = z.looseObject({ _id: id, filename: z.string().min(1) });
const classes = z.array(z.looseObject({
  id: z.int().positive().max(65535),
  name: z.string(),
  color: z.string(),
  active: z.boolean()
}));
const reviewStatus = z.enum(['pending', 'approved', 'changes_requested', 'unlabeled']);

export const DraftRecordSchema = z.object({
  imageId: z.union([z.string(), z.number()]).transform((v) => String(v)),
  width: z.number().finite().positive(),
  height: z.number().finite().positive(),
  dirty: z.literal(true),
  regions: z.array(region),
  projectId: z.union([z.string(), z.number()]).optional(),
  revision: z.number().optional(),
  annotationState: z.string().optional(),
  maskPixelCount: z.number().nullable().optional(),
  maskClassIds: z.array(z.number()).optional(),
  tabId: z.string().optional(),
  updatedAt: z.number().optional()
}).passthrough();

export function isValidDraftRecord(draft, imageId) {
  const parsed = DraftRecordSchema.safeParse(draft);
  return parsed.success && parsed.data.imageId === String(imageId);
}

export const SegmentationProjectImagesSchema = z.object({
  images: z.array(image)
}).passthrough();

export const SegmentationProjectMetadataSchema = z.object({
  classes,
  annotations: z.array(z.looseObject({ imageId: id }))
}).passthrough();

export const ReviewProjectSchema = z.object({
  minSegmentationRaters: z.int().min(1).max(50).optional(),
  images: z.array(image.extend({
    raterIds: z.array(id),
    validRaterCount: z.int().min(0).optional(),
    incompleteRaterCount: z.int().min(0).optional(),
    reviewStatus,
    snapshot: z.string(),
    finalMaskVersion: z.int().positive().nullish()
  })),
  classes
}).passthrough();

const rater = z.looseObject({ userId: id, username: z.string() });
const reviewImage = z.looseObject({
  imageId: id,
  minSegmentationRaters: z.int().min(1).max(50).optional(),
  validRaterCount: z.int().min(0).optional(),
  incompleteRaterCount: z.int().min(0).optional(),
  classes,
  review: z.looseObject({ status: reviewStatus, snapshot: z.string() }),
  annotations: z.array(rater.extend({
    width: z.int().positive(),
    height: z.int().positive(),
    regions: z.array(region)
  })),
  incompleteAnnotations: z.array(rater).optional(),
  finalMaskHistory: z.array(z.looseObject({ version: z.int().positive() })).optional()
});

export function parseReviewImage(data, imageId) {
  const result = reviewImage.safeParse(data);
  if (!result.success || result.data.imageId !== imageId) {
    throw new Error('Dữ liệu duyệt ảnh không đầy đủ hoặc sai định dạng.');
  }
  return result.data;
}
