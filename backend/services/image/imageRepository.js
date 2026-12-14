const Image = require('../../models/Image');
const Evaluation = require('../../models/Evaluation');
const Project = require('../../models/Project');
const FinalMask = require('../../models/FinalMask');

const IMAGE_LIST_SELECT = '_id filename storageKey path projectId partId deletionPending uploadDate +segmentationReview';
const IMAGE_FILE_SELECT = 'filename storageKey path projectId partId deletionPending';

const findLegacyProjectIds = (query) => Image.distinct('projectId', { ...query, partId: null });

const findProjectsByIds = (projectIds, { select = null, lean = false } = {}) => {
  let pending = Project.find({ _id: { $in: projectIds } });
  if (select) pending = pending.select(select);
  if (lean) pending = pending.lean();
  return pending;
};

const findEvaluationsForImages = (evalMatch) => Evaluation.aggregate([
  { $match: evalMatch },
  {
    $project: {
      imageId: 1,
      userId: 1,
      finalLabels: { $ifNull: ['$finalLabels', []] }
    }
  }
]);

const findApprovedFinalMasks = (imageIds) => FinalMask.find({
  imageId: { $in: imageIds },
  status: 'approved'
})
  .select('imageId version annotationSnapshot')
  .lean();

const queryPagedImages = (query, { skipCount, parsedLimit }) => Promise.all([
  Image.countDocuments(query),
  Image.find(query)
    .select(IMAGE_LIST_SELECT)
    .sort({ uploadDate: -1, _id: -1 })
    .skip(skipCount)
    .limit(parsedLimit)
    .lean()
]);

const queryAllImages = (query) => Image.find(query)
  .select(IMAGE_LIST_SELECT)
  .sort({ uploadDate: -1, _id: -1 })
  .lean();

const findImageForFile = (imageId) => Image.findById(imageId)
  .select(IMAGE_FILE_SELECT)
  .lean();

const findImageById = (imageId) => Image.findById(imageId);

const countProjectImages = (projectId) => Image.countDocuments({ projectId });

const findProjectById = (projectId, { select = null, lean = false } = {}) => {
  let pending = Project.findById(projectId);
  if (select) pending = pending.select(select);
  if (lean) pending = pending.lean();
  return pending;
};

module.exports = {
  IMAGE_LIST_SELECT,
  findLegacyProjectIds,
  findProjectsByIds,
  findEvaluationsForImages,
  findApprovedFinalMasks,
  queryPagedImages,
  queryAllImages,
  findImageForFile,
  findImageById,
  countProjectImages,
  findProjectById
};
