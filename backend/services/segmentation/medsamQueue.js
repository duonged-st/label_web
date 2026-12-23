// One backend process serves the shared MedSAM model in docker-compose.
// Interactive segment requests always take priority over background precompute requests.
const segmentWaiting = [];
const precomputeWaiting = [];
const MAX_WAITING = 16;
const MAX_PRECOMPUTE_WAITING = 16;
let running = null;
let queueObserver = null;

function getMedSamQueueStats() {
  return {
    waiting: segmentWaiting.length,
    precomputeWaiting: precomputeWaiting.length,
    running: running ? 1 : 0,
    runningKind: running?.kind || null,
    maxWaiting: MAX_WAITING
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

function updatePositions() {
  segmentWaiting.forEach((job, index) => {
    const position = index + 1;
    // If the user's exact image is currently being precomputed, report processing directly.
    if (
      index === 0 &&
      running?.kind === 'precompute' &&
      job.imageKey &&
      running.imageKey === job.imageKey
    ) {
      if (job.position !== 0) {
        job.position = 0;
        job.progress({ state: 'processing' });
      }
      return;
    }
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
  const result = await job.execute();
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

  const result = await job.execute(job.execController.signal);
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

async function runNext() {
  if (running) return;
  const job = segmentWaiting.length > 0 ? segmentWaiting.shift() : precomputeWaiting.shift();
  if (!job) return;

  running = job;
  notifyQueueChange();
  const startedAt = Date.now();
  let outcome = 'success';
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
    running = null;
    notifyQueueChange();
    try {
      queueObserver?.onFinished?.(outcome, (Date.now() - startedAt) / 1000, job.kind);
    } catch {
      // Ignore observer errors
    }
    runNext();
  }
}

function enqueueMedSam({ userId, imageKey = null, signal, progress = () => {}, execute }) {
  signal.throwIfAborted();
  const owner = String(userId);
  const runningSameUserSegment =
    running?.kind === 'segment' && running.owner === owner && !running.signal.aborted;
  if (runningSameUserSegment || segmentWaiting.some((job) => job.owner === owner)) {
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
      owner,
      imageKey: imageKey ? String(imageKey) : null,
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
      updatePositions();
    };
    signal.addEventListener('abort', job.cancel, { once: true });
    segmentWaiting.push(job);
    notifyQueueChange();
    if (running) updatePositions();
    else runNext();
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
    if (running?.kind === 'precompute' && running.imageKey === key && !running.closing) {
      targetJob = running;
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
      imageKey: key,
      waiters: [waiter],
      execute,
      execController: new AbortController()
    };
    precomputeWaiting.push(targetJob);
    notifyQueueChange();
    if (!running) runNext();
  });
}

module.exports = {
  enqueueMedSam,
  enqueueMedSamPrecompute,
  getMedSamQueueStats,
  setMedSamQueueObserver
};
