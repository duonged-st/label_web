const express = require('express');
const annotationsRoutes = require('./segmentation/annotations.routes');
const reviewRoutes = require('./segmentation/review.routes');
const finalMaskRoutes = require('./segmentation/finalMask.routes');

const router = express.Router();
router.use(annotationsRoutes);
router.use(reviewRoutes);
router.use(finalMaskRoutes);

module.exports = router;
