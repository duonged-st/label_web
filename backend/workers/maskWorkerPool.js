const path = require('node:path');
const Piscina = require('piscina');
const { hasMaskRegions } = require('../utils/segmentationState');

const WORKER_SCRIPT = path.join(__dirname, 'maskWorker.js');
const MAX_WORKERS = Math.max(1, Math.min(2, Number(process.env.MASK_WORKER_CONCURRENCY) || 2));
const MAX_QUEUE = Math.max(8, Number(process.env.MASK_WORKER_MAX_QUEUE) || 64);

let pool = null;

function createMaskPool(overrides = {}) {
  return new Piscina({
    filename: WORKER_SCRIPT,
    minThreads: 0,
    maxThreads: MAX_WORKERS,
    maxQueue: MAX_QUEUE,
    idleTimeout: 30000,
    ...overrides
  });
}

function getPool() {
  if (!pool) {
    pool = createMaskPool();
  }
  return pool;
}

function isQueueFullError(err) {
  const msg = String(err?.message || '');
  return (
    err?.code === 'ERR_PISCINA_QUEUE_FULL' ||
    msg.includes('No task queue available') ||
    msg.toLowerCase().includes('queue')
  );
}

async function runWorkerTask(type, payload, customPool = null) {
  const targetPool = customPool || getPool();
  try {
    return await targetPool.run({ type, payload });
  } catch (err) {
    if (isQueueFullError(err)) {
      throw Object.assign(
        new Error('Hệ thống đang xử lý nhiều mask cùng lúc. Vui lòng thử lại sau giây lát.'),
        { status: 503 }
      );
    }
    if (!err.status) err.status = 400;
    throw err;
  }
}

async function evaluateRegionsOffThread(regions, width, height) {
  if (!hasMaskRegions(regions)) {
    return { maskPixelCount: 0, maskClassIds: [], isEmpty: true, emptyRegionIds: [] };
  }
  return runWorkerTask('evaluateRegions', { regions, width, height });
}

async function renderConsensusFinalMaskOffThread(annotations, width, height) {
  const result = await runWorkerTask('renderFromConsensus', { annotations, width, height });
  return {
    ...result,
    pngBuffer: Buffer.from(result.pngBuffer)
  };
}

async function renderEditedFinalMaskOffThread({ regions = [], basePngBuffer = null, baseEraseStrokes = [], width, height }) {
  const result = await runWorkerTask('renderFromRegions', {
    regions,
    basePngBuffer: basePngBuffer ? new Uint8Array(basePngBuffer) : null,
    baseEraseStrokes,
    width,
    height
  });
  return {
    ...result,
    pngBuffer: Buffer.from(result.pngBuffer)
  };
}

async function decodePngToRegionsOffThread(pngBuffer, maxRuns = 60000) {
  return runWorkerTask('decodePngToRegions', {
    pngBuffer: new Uint8Array(pngBuffer),
    maxRuns
  });
}

async function shutdownMaskWorkerPool() {
  if (!pool) return;
  const activePool = pool;
  pool = null;
  await activePool.destroy();
}

module.exports = {
  evaluateRegionsOffThread,
  renderConsensusFinalMaskOffThread,
  renderEditedFinalMaskOffThread,
  decodePngToRegionsOffThread,
  shutdownMaskWorkerPool,
  createMaskPool,
  runWorkerTask
};
