// One backend process serves the shared MedSAM model in docker-compose.
// Two bounded lanes decouple fast cached segments from cold CPU preprocessing/encoding:
//   Priority 0: cached interactive segment (1 active on fast lane, FIFO)
//   Priority 1: cold interactive segment (up to MEDSAM_PREPROCESS_CONCURRENCY distinct images, FIFO)
//   Priority 2: background precompute (runs only when no cold segment occupies cold lane, FIFO)
// Anti-starvation promotes lower-priority jobs after MEDSAM_QUEUE_STARVATION_LIMIT bypasses.
const segmentWaiting = [];
const precomputeWaiting = [];
const MAX_WAITING = 16;
const MAX_PRECOMPUTE_WAITING = 16;
const CACHE_MIRROR_SIZE = 32;

const knownCachedImages = new Map();
let cacheEpoch = null;
let runningCached = null;
const runningCold = new Set();
const runningJoining = new Set();
let queueObserver = null;
let nextSeq = 0;

function getMaxColdConcurrency() {
  const raw = Number.parseInt(String(process.env.MEDSAM_PREPROCESS_CONCURRENCY ?? '2').trim(), 10);
  if (!Number.isFinite(raw)) return 2;
  return Math.max(1, Math.min(4, raw));
}

function getStarvationLimit() {
  const raw = Number.parseInt(String(process.env.MEDSAM_QUEUE_STARVATION_LIMIT ?? '4').trim(), 10);
  if (!Number.isFinite(raw)) return 4;
  return Math.max(1, Math.min(64, raw));
}

function markImageCached(imageKey, epoch = null) {
  if (!imageKey) return;
  if (epoch) {
    if (cacheEpoch && epoch !== cacheEpoch) {
      knownCachedImages.clear();
    }
    cacheEpoch = String(epoch);
  }
  const key = String(imageKey);
  if (knownCachedImages.has(key)) {
    knownCachedImages.delete(key);
  }
  knownCachedImages.set(key, true);
  while (knownCachedImages.size > CACHE_MIRROR_SIZE) {
    const oldest = knownCachedImages.keys().next().value;
    knownCachedImages.delete(oldest);
  }
}

function isKnownCached(imageKey) {
  return Boolean(imageKey && knownCachedImages.has(String(imageKey)));
}

function resetMedSamQueueCache() {
  knownCachedImages.clear();
  cacheEpoch = null;
}

function hasRunningColdImage(imageKey) {
  if (!imageKey) return false;
  for (const job of runningCold) {
    if (job.imageKey === imageKey) return true;
  }
  return false;
}

function hasRunningPrecomputeImage(imageKey) {
  if (!imageKey) return false;
  for (const job of runningCold) {
    if (job.kind === 'precompute' && job.imageKey === imageKey) return true;
  }
  return false;
}

function hasRunningDispatchedPrecomputeImage(imageKey) {
  if (!imageKey) return false;
  for (const job of runningCold) {
    if (job.kind === 'precompute' && job.imageKey === imageKey && job.dispatchedToAi) return true;
  }
  return false;
}

function hasRunningJoiningImage(imageKey) {
  if (!imageKey) return false;
  for (const job of runningJoining) {
    if (job.imageKey === imageKey) return true;
  }
  return false;
}

function hasRunningColdSegment() {
  for (const job of runningCold) {
    if (job.kind === 'segment') return true;
  }
  return false;
}

function getMedSamQueueStats() {
  const runningCount = (runningCached ? 1 : 0) + runningCold.size + runningJoining.size;
  let runningKind = null;
  if (runningCached || runningJoining.size > 0) {
    runningKind = 'segment';
  } else if (runningCold.size > 0) {
    runningKind = hasRunningColdSegment() ? 'segment' : 'precompute';
  }
  return {
    waiting: segmentWaiting.length,
    precomputeWaiting: precomputeWaiting.length,
    running: runningCount,
    runningCached: runningCached ? 1 : 0,
    runningCold: runningCold.size,
    runningJoining: runningJoining.size,
    runningKind,
    maxWaiting: MAX_WAITING,
    maxColdConcurrency: getMaxColdConcurrency()
  };
}

function setMedSamQueueObserver(observer) {
  queueObserver = observer || null;
}

function notifyQueueChange() {
  try {
    queueObserver?.onQueueChange?.(getMedSamQueueStats());
  } catch {
    // Metrics hooks must never interfere with MedSAM queue execution.
  }
}

function getEffectiveSegmentOrder() {
  const starvationLimit = getStarvationLimit();
  const promotedCold = [];
  const cached = [];
  const cold = [];
  const blocked = [];

  for (const job of segmentWaiting) {
    const isBlockedByPrecomputeOrCold = hasRunningColdImage(job.imageKey);
    if (isBlockedByPrecomputeOrCold) {
      blocked.push(job);
    } else if (isKnownCached(job.imageKey)) {
      cached.push(job);
    } else if (job.bypassCount >= starvationLimit) {
      promotedCold.push(job);
    } else {
      cold.push(job);
    }
  }

  const bySeq = (a, b) => a.seq - b.seq;
  promotedCold.sort(bySeq);
  cached.sort(bySeq);
  cold.sort(bySeq);
  blocked.sort(bySeq);
  return [...promotedCold, ...cached, ...cold, ...blocked];
}

function updatePositions() {
  const ordered = getEffectiveSegmentOrder();
  ordered.forEach((job, index) => {
    // If the user's exact image is currently being precomputed, report processing directly.
    if (job.imageKey && hasRunningPrecomputeImage(job.imageKey)) {
      if (job.position !== 0) {
        job.position = 0;
        job.progress({ state: 'processing' });
      }
      return;
    }
    const position = index + 1;
    if (job.position === position) return;
    job.position = position;
    job.progress({ state: 'queued', position });
  });
}

function createAbortError(message = 'Yêu cầu đã bị hủy.') {
  return Object.assign(new Error(message), { name: 'AbortError' });
}

function cleanupWaiter(waiter) {
  if (waiter.signal && waiter.onAbort) {
    waiter.signal.removeEventListener('abort', waiter.onAbort);
  }
  waiter.settled = true;
}

function resolvePrecomputeJobFromSegment(imageKey) {
  if (!imageKey) return;
  const idx = precomputeWaiting.findIndex((job) => job.imageKey === imageKey);
  if (idx < 0) return;
  const [precomputeJob] = precomputeWaiting.splice(idx, 1);
  notifyQueueChange();
  for (const waiter of [...precomputeJob.waiters]) {
    if (waiter.settled) continue;
    cleanupWaiter(waiter);
    if (waiter.signal.aborted) {
      waiter.reject(waiter.signal.reason || createAbortError());
      continue;
    }
    Promise.resolve()
      .then(() => waiter.verifyAccess())
      .then(
        () => waiter.resolve({ ready: true, embeddingCached: true, reusedInFlight: true }),
        (err) => waiter.reject(err)
      );
  }
}

async function runSegmentJob(job) {
  job.signal.removeEventListener('abort', job.cancel);
  updatePositions();
  job.signal.throwIfAborted();
  job.progress({ state: 'processing' });
  const result = await job.execute({
    onMeta: (meta) => {
      job.lastMeta = meta || null;
      markImageCached(job.imageKey, meta?.cacheEpoch);
    }
  });
  markImageCached(job.imageKey, job.lastMeta?.cacheEpoch || job.cacheEpoch);
  resolvePrecomputeJobFromSegment(job.imageKey);
  job.resolve(result);
}

async function runPrecomputeJob(job) {
  const verifiedWaiters = [];
  const checkedWaiters = new Set();

  while (true) {
    const pending = job.waiters.filter((w) => !w.settled && !checkedWaiters.has(w));
    if (!pending.length) break;
    for (const waiter of pending) {
      checkedWaiters.add(waiter);
      if (waiter.settled) continue;
      if (waiter.signal.aborted) {
        cleanupWaiter(waiter);
        waiter.reject(waiter.signal.reason || createAbortError());
        continue;
      }
      try {
        await waiter.verifyAccess();
        if (waiter.signal.aborted) {
          cleanupWaiter(waiter);
          waiter.reject(waiter.signal.reason || createAbortError());
        } else {
          verifiedWaiters.push(waiter);
        }
      } catch (err) {
        cleanupWaiter(waiter);
        waiter.reject(err);
      }
    }
  }

  if (!verifiedWaiters.length) {
    job.closing = true;
    return 'aborted';
  }

  job.dispatchedToAi = true;
  // Allow waiting segment requests on this exact imageKey to join and upgrade GPU priority immediately.
  scheduleNext();
  const result = await job.execute(job.execController.signal, {
    onMeta: (meta) => {
      job.lastMeta = meta || null;
      markImageCached(job.imageKey, meta?.cacheEpoch);
    }
  });
  markImageCached(job.imageKey, job.lastMeta?.cacheEpoch || job.cacheEpoch);
  // Settle any waiter that joined while execution was in flight (with fresh access check).
  for (const waiter of [...job.waiters]) {
    if (waiter.settled) continue;
    cleanupWaiter(waiter);
    if (waiter.signal.aborted) {
      waiter.reject(waiter.signal.reason || createAbortError());
      continue;
    }
    if (verifiedWaiters.includes(waiter)) {
      waiter.resolve(result);
    } else {
      Promise.resolve()
        .then(() => waiter.verifyAccess())
        .then(() => waiter.resolve(result), (err) => waiter.reject(err));
    }
  }
  return 'success';
}

function launchJob(job, lane) {
  const queueWaitMs = Math.max(0, Date.now() - (job.enqueuedAt || Date.now()));
  job.queueWaitMs = queueWaitMs;
  job.lane = lane;
  if (lane === 'cached') {
    runningCached = job;
  } else if (lane === 'joining') {
    runningJoining.add(job);
  } else {
    runningCold.add(job);
  }
  notifyQueueChange();
  const startedAt = Date.now();
  let outcome = 'success';

  (async () => {
    try {
      if (job.kind === 'segment') {
        await runSegmentJob(job);
      } else {
        outcome = await runPrecomputeJob(job);
      }
    } catch (error) {
      if (job.kind === 'segment') {
        outcome = job.signal.aborted ? 'aborted' : 'error';
        job.reject(error);
      } else {
        outcome = 'error';
        for (const waiter of [...job.waiters]) {
          if (waiter.settled) continue;
          cleanupWaiter(waiter);
          waiter.reject(waiter.signal.aborted ? (waiter.signal.reason || createAbortError()) : error);
        }
      }
    } finally {
      if (lane === 'cached') {
        runningCached = null;
      } else if (lane === 'joining') {
        runningJoining.delete(job);
      } else {
        runningCold.delete(job);
      }
      notifyQueueChange();
      try {
        queueObserver?.onFinished?.(
          outcome,
          (Date.now() - startedAt) / 1000,
          job.kind,
          { lane, queueWaitMs, imageKey: job.imageKey, meta: job.lastMeta || null }
        );
      } catch {
        // Ignore observer errors
      }
      scheduleNext();
    }
  })();
}

function pickOldestIndex(list, predicate) {
  for (let i = 0; i < list.length; i += 1) {
    if (predicate(list[i])) return i;
  }
  return -1;
}

function scheduleNext() {
  const maxCold = getMaxColdConcurrency();
  const starvationLimit = getStarvationLimit();

  // 0) Joining lane: if a segment targets an image currently being precomputed in AI Service,
  // forward at most 1 joining segment immediately so AI Service upgrades the in-flight GPU ticket
  // from PRECOMPUTE (2) -> COLD_SEGMENT (1) without duplicating encode or blocking the cached lane.
  while (true) {
    const joinIdx = pickOldestIndex(
      segmentWaiting,
      (job) =>
        Boolean(job.imageKey) &&
        hasRunningDispatchedPrecomputeImage(job.imageKey) &&
        !hasRunningJoiningImage(job.imageKey)
    );
    if (joinIdx < 0) break;
    const [joinJob] = segmentWaiting.splice(joinIdx, 1);
    launchJob(joinJob, 'joining');
  }

  // 1) Fast lane: 1 cached interactive segment at a time.
  // Hold only if a cold segment reached the starvation threshold AND a cold slot is available to start it right now.
  if (!runningCached) {
    const hasPromotedEligibleCold =
      runningCold.size < maxCold &&
      segmentWaiting.some(
        (job) =>
          !isKnownCached(job.imageKey) &&
          !hasRunningColdImage(job.imageKey) &&
          job.bypassCount >= starvationLimit
      );
    if (!hasPromotedEligibleCold) {
      const cachedIdx = pickOldestIndex(
        segmentWaiting,
        (job) => isKnownCached(job.imageKey) && !hasRunningColdImage(job.imageKey)
      );
      if (cachedIdx >= 0) {
        const [job] = segmentWaiting.splice(cachedIdx, 1);
        for (const waitingJob of segmentWaiting) {
          if (!isKnownCached(waitingJob.imageKey) && !hasRunningColdImage(waitingJob.imageKey)) {
            waitingJob.bypassCount += 1;
          }
        }
        for (const preJob of precomputeWaiting) {
          if (!hasRunningColdImage(preJob.imageKey)) {
            preJob.bypassCount += 1;
          }
        }
        launchJob(job, 'cached');
      }
    }
  }

  // 2) Cold lane: up to maxCold distinct uncached images concurrently (cold segment > precompute, anti-starvation).
  while (runningCold.size < maxCold) {
    const promotedPreIdx = pickOldestIndex(
      precomputeWaiting,
      (job) => !hasRunningColdImage(job.imageKey) && job.bypassCount >= starvationLimit
    );
    if (promotedPreIdx >= 0) {
      const [job] = precomputeWaiting.splice(promotedPreIdx, 1);
      launchJob(job, 'cold');
      continue;
    }

    const coldSegIdx = pickOldestIndex(
      segmentWaiting,
      (job) => !isKnownCached(job.imageKey) && !hasRunningColdImage(job.imageKey)
    );
    if (coldSegIdx >= 0) {
      const [job] = segmentWaiting.splice(coldSegIdx, 1);
      for (const preJob of precomputeWaiting) {
        if (!hasRunningColdImage(preJob.imageKey)) {
          preJob.bypassCount += 1;
        }
      }
      launchJob(job, 'cold');
      continue;
    }

    if (!hasRunningColdSegment()) {
      const preIdx = pickOldestIndex(
        precomputeWaiting,
        (job) => !hasRunningColdImage(job.imageKey)
      );
      if (preIdx >= 0) {
        const [job] = precomputeWaiting.splice(preIdx, 1);
        launchJob(job, 'cold');
        continue;
      }
    }

    break;
  }

  updatePositions();
}

function hasRunningSameOwnerSegment(owner) {
  if (runningCached?.owner === owner && !runningCached.signal.aborted) {
    return true;
  }
  for (const job of runningJoining) {
    if (job.owner === owner && !job.signal.aborted) {
      return true;
    }
  }
  for (const job of runningCold) {
    if (job.kind === 'segment' && job.owner === owner && !job.signal.aborted) {
      return true;
    }
  }
  return false;
}

function enqueueMedSam({ userId, imageKey = null, signal, progress = () => {}, execute }) {
  signal.throwIfAborted();
  const owner = String(userId);
  if (hasRunningSameOwnerSegment(owner) || segmentWaiting.some((job) => job.owner === owner)) {
    try { queueObserver?.onRejected?.('duplicate'); } catch {}
    throw Object.assign(new Error('Bạn đã có yêu cầu MedSAM. Hãy chờ hoặc hủy yêu cầu trước.'), { status: 409 });
  }
  if (segmentWaiting.length >= MAX_WAITING) {
    try { queueObserver?.onRejected?.('full'); } catch {}
    throw Object.assign(new Error('Hàng đợi MedSAM đã đầy. Vui lòng thử lại sau.'), { status: 429 });
  }
  return new Promise((resolve, reject) => {
    const job = {
      kind: 'segment',
      seq: ++nextSeq,
      enqueuedAt: Date.now(),
      bypassCount: 0,
      owner,
      imageKey: imageKey ? String(imageKey) : null,
      cacheEpoch: null,
      lastMeta: null,
      signal,
      progress,
      execute,
      resolve,
      reject
    };
    job.cancel = () => {
      const index = segmentWaiting.indexOf(job);
      if (index < 0) return;
      segmentWaiting.splice(index, 1);
      notifyQueueChange();
      try { queueObserver?.onRejected?.('cancelled'); } catch {}
      reject(signal.reason);
      scheduleNext();
    };
    signal.addEventListener('abort', job.cancel, { once: true });
    segmentWaiting.push(job);
    notifyQueueChange();
    scheduleNext();
  });
}

function cancelOwnerQueuedPrecompute(owner) {
  let changed = false;
  for (let i = precomputeWaiting.length - 1; i >= 0; i -= 1) {
    const job = precomputeWaiting[i];
    for (let j = job.waiters.length - 1; j >= 0; j -= 1) {
      const waiter = job.waiters[j];
      if (waiter.owner !== owner) continue;
      job.waiters.splice(j, 1);
      if (!waiter.settled) {
        cleanupWaiter(waiter);
        waiter.reject(createAbortError('Yêu cầu chuẩn bị SAM trước đó đã bị hủy.'));
      }
      changed = true;
    }
    if (job.waiters.length === 0) {
      precomputeWaiting.splice(i, 1);
      changed = true;
    }
  }
  if (changed) notifyQueueChange();
}

function enqueueMedSamPrecompute({ userId, imageKey, signal, verifyAccess = async () => {}, execute }) {
  signal.throwIfAborted();
  const owner = String(userId);
  const key = String(imageKey || '');
  if (!key) {
    throw Object.assign(new Error('Thiếu khóa ảnh để chuẩn bị SAM.'), { status: 400 });
  }

  cancelOwnerQueuedPrecompute(owner);

  return new Promise((resolve, reject) => {
    let targetJob = null;
    for (const active of runningCold) {
      if (active.kind === 'precompute' && active.imageKey === key && !active.closing) {
        targetJob = active;
        break;
      }
    }
    if (targetJob) {
      // Avoid stale duplicate waiter for same owner on the same running job.
      for (let i = targetJob.waiters.length - 1; i >= 0; i -= 1) {
        const prev = targetJob.waiters[i];
        if (prev.owner === owner && !prev.settled) {
          targetJob.waiters.splice(i, 1);
          cleanupWaiter(prev);
          prev.reject(createAbortError('Yêu cầu chuẩn bị SAM đã được thay thế.'));
        }
      }
    } else {
      targetJob = precomputeWaiting.find((job) => job.imageKey === key) || null;
    }

    if (!targetJob && precomputeWaiting.length >= MAX_PRECOMPUTE_WAITING) {
      reject(Object.assign(new Error('Hàng đợi chuẩn bị MedSAM đã đầy.'), { status: 429 }));
      return;
    }

    const waiter = {
      owner,
      signal,
      verifyAccess,
      resolve,
      reject,
      settled: false,
      onAbort: null
    };

    waiter.onAbort = () => {
      if (waiter.settled) return;
      cleanupWaiter(waiter);
      if (targetJob) {
        const wIdx = targetJob.waiters.indexOf(waiter);
        if (wIdx >= 0) targetJob.waiters.splice(wIdx, 1);
        const qIdx = precomputeWaiting.indexOf(targetJob);
        if (qIdx >= 0 && targetJob.waiters.length === 0) {
          precomputeWaiting.splice(qIdx, 1);
          notifyQueueChange();
        }
      }
      reject(signal.reason || createAbortError());
    };
    signal.addEventListener('abort', waiter.onAbort, { once: true });

    if (targetJob) {
      targetJob.waiters.push(waiter);
      return;
    }

    targetJob = {
      kind: 'precompute',
      seq: ++nextSeq,
      enqueuedAt: Date.now(),
      bypassCount: 0,
      dispatchedToAi: false,
      imageKey: key,
      cacheEpoch: null,
      lastMeta: null,
      waiters: [waiter],
      execute,
      execController: new AbortController()
    };
    precomputeWaiting.push(targetJob);
    notifyQueueChange();
    scheduleNext();
  });
}

module.exports = {
  enqueueMedSam,
  enqueueMedSamPrecompute,
  getMedSamQueueStats,
  setMedSamQueueObserver,
  markImageCached,
  resetMedSamQueueCache
};
