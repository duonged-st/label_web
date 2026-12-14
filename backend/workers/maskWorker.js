const {
  evaluateRegionsMaskBanded,
  decodeMaskPng16,
  uint16MaskToRegions,
  renderFinalMaskFromRegionsBanded,
  renderFinalMaskFromConsensusBanded
} = require('../utils/maskRaster');

module.exports = async function runMaskWorkerTask({ type, payload } = {}) {
  if (type === 'evaluateRegions') {
    return evaluateRegionsMaskBanded(payload.regions, payload.width, payload.height);
  }
  if (type === 'renderFromConsensus') {
    return renderFinalMaskFromConsensusBanded({
      annotations: payload.annotations,
      width: payload.width,
      height: payload.height
    });
  }
  if (type === 'renderFromRegions') {
    return renderFinalMaskFromRegionsBanded({
      regions: payload.regions,
      basePngBuffer: payload.basePngBuffer ? Buffer.from(payload.basePngBuffer) : null,
      baseEraseStrokes: payload.baseEraseStrokes || [],
      width: payload.width,
      height: payload.height
    });
  }
  if (type === 'decodePngToRegions') {
    const decoded = decodeMaskPng16(Buffer.from(payload.pngBuffer));
    const rle = uint16MaskToRegions(decoded.pixels, decoded.width, decoded.height, {
      maxRuns: payload.maxRuns || 60000
    });
    return {
      width: decoded.width,
      height: decoded.height,
      exceededRunLimit: rle.exceededRunLimit,
      totalRuns: rle.totalRuns,
      regions: rle.regions
    };
  }
  throw Object.assign(new Error(`Unknown worker task type: ${type}`), { status: 400 });
};
