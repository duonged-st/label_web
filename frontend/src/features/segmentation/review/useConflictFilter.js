import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getValidRaterCount } from '../utils/reviewStatus';

const MAX_CONCURRENCY = 2;

const cacheKeyFor = (projectId, image, threshold) =>
  `${projectId || ''}:${image._id}:${image.snapshot || ''}:${threshold}`;

function isConflictCandidate(image) {
  return Boolean(
    image &&
    image.reviewStatus !== 'approved' &&
    image.reviewStatus !== 'changes_requested' &&
    getValidRaterCount(image) >= 2
  );
}

/**
 * Lazy, viewport-prioritized, concurrency-limited, cached & cancellable conflict scanner.
 * - Never eagerly downloads the entire dataset on page open.
 * - Currently viewed image is reported directly from ReviewImageSession with zero extra requests.
 * - Background checks prioritize images currently visible in the list viewport (concurrency = 2).
 * - Remaining uncached candidates are scanned ONLY when scanAllRequested is true (user filtered by "Có bất đồng").
 */
export default function useConflictFilter({
  projectId,
  reload,
  images,
  selectedImageId,
  visibleImageIds,
  threshold,
  scanAllRequested,
  loadImage
}) {
  const cacheRef = useRef(new Map());
  const projectKeyRef = useRef('');
  const [version, setVersion] = useState(0);
  const [activeCount, setActiveCount] = useState(0);
  const inFlightKeysRef = useRef(new Set());
  const failedKeysRef = useRef(new Set());

  const scopeKey = `${projectId || ''}:${reload}:${threshold}`;
  if (projectKeyRef.current !== scopeKey) {
    projectKeyRef.current = scopeKey;
    cacheRef.current = new Map();
    inFlightKeysRef.current = new Set();
    failedKeysRef.current = new Set();
  }

  const reportImageConflict = useCallback((imageId, snapshot, reportedThreshold, hasConflict) => {
    if (!projectId || !imageId || reportedThreshold !== threshold) return;
    const key = `${projectId}:${imageId}:${snapshot || ''}:${reportedThreshold}`;
    if (cacheRef.current.get(key) === Boolean(hasConflict)) return;
    cacheRef.current.set(key, Boolean(hasConflict));
    failedKeysRef.current.delete(key);
    setVersion((v) => v + 1);
  }, [projectId, threshold]);

  const candidates = useMemo(
    () => (images || []).filter(isConflictCandidate),
    [images]
  );

  const visibleSet = useMemo(() => new Set(visibleImageIds || []), [visibleImageIds]);

  const queue = useMemo(() => {
    const visibleItems = [];
    const restItems = [];
    for (const image of candidates) {
      const key = cacheKeyFor(projectId, image, threshold);
      if (cacheRef.current.has(key) || failedKeysRef.current.has(key)) continue;
      // Active image is analyzed directly by useReviewImageSession (no duplicate fetch)
      if (image._id === selectedImageId) continue;
      if (visibleSet.has(image._id)) visibleItems.push(image);
      else if (scanAllRequested) restItems.push(image);
    }
    return [...visibleItems, ...restItems];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candidates, projectId, threshold, selectedImageId, visibleSet, scanAllRequested, version]);

  const controllerRef = useRef(null);
  const workerPoolRef = useRef([]);

  useEffect(() => {
    const controller = new AbortController();
    controllerRef.current = controller;
    return () => {
      controller.abort();
      workerPoolRef.current.forEach((w) => w.terminate());
      workerPoolRef.current = [];
      inFlightKeysRef.current.clear();
      setActiveCount(0);
    };
  }, [scopeKey]);

  useEffect(() => {
    if (!projectId || queue.length === 0) return undefined;
    const controller = controllerRef.current;
    if (!controller || controller.signal.aborted) return undefined;
    const { signal } = controller;

    const getWorker = () => {
      if (workerPoolRef.current.length > 0) return workerPoolRef.current.pop();
      return new Worker(new URL('../workers/segmentationConflict.js', import.meta.url), { type: 'module' });
    };

    const releaseWorker = (worker) => {
      if (signal.aborted) {
        worker.terminate();
      } else {
        workerPoolRef.current.push(worker);
      }
    };

    const runOne = async (image) => {
      const key = cacheKeyFor(projectId, image, threshold);
      if (cacheRef.current.has(key) || inFlightKeysRef.current.has(key) || failedKeysRef.current.has(key)) {
        return;
      }
      inFlightKeysRef.current.add(key);
      setActiveCount(inFlightKeysRef.current.size);
      let worker = null;
      try {
        const { annotations, width, height, classCount } = await loadImage(image, signal);
        if (signal.aborted) return;
        worker = getWorker();
        const conflict = await new Promise((resolve, reject) => {
          const onAbort = () => resolve(false);
          signal.addEventListener('abort', onAbort, { once: true });
          worker.onmessage = ({ data }) => {
            signal.removeEventListener('abort', onAbort);
            if (data.error) reject(new Error(data.error));
            else resolve(Boolean(data.conflict));
          };
          worker.onerror = () => {
            signal.removeEventListener('abort', onAbort);
            reject(new Error('Không kiểm tra được xung đột.'));
          };
          worker.postMessage({ annotations, width, height, classCount, threshold });
        });
        if (signal.aborted) return;
        cacheRef.current.set(key, conflict);
        setVersion((v) => v + 1);
      } catch {
        if (signal.aborted) return;
        failedKeysRef.current.add(key);
        setVersion((v) => v + 1);
      } finally {
        if (worker) releaseWorker(worker);
        inFlightKeysRef.current.delete(key);
        if (!signal.aborted) {
          setActiveCount(inFlightKeysRef.current.size);
        }
      }
    };

    const slots = Math.max(0, MAX_CONCURRENCY - inFlightKeysRef.current.size);
    const batch = queue.filter((img) => !inFlightKeysRef.current.has(cacheKeyFor(projectId, img, threshold))).slice(0, slots);
    batch.forEach((img) => { runOne(img); });
  }, [projectId, queue, threshold, loadImage, version]);

  const conflictByImageId = useMemo(() => {
    const map = new Map();
    for (const image of candidates) {
      const key = cacheKeyFor(projectId, image, threshold);
      if (cacheRef.current.has(key)) {
        map.set(image._id, cacheRef.current.get(key));
      }
    }
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candidates, projectId, threshold, version]);

  const checked = useMemo(() => {
    let count = 0;
    for (const image of candidates) {
      const key = cacheKeyFor(projectId, image, threshold);
      if (cacheRef.current.has(key) || failedKeysRef.current.has(key)) count += 1;
    }
    return count;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candidates, projectId, threshold, version]);

  const scanning = scanAllRequested && (queue.length > 0 || activeCount > 0);
  const matches = useMemo(() => {
    const set = new Set();
    for (const [id, hasConflict] of conflictByImageId.entries()) {
      if (hasConflict) set.add(id);
    }
    return set;
  }, [conflictByImageId]);

  return {
    conflictByImageId,
    reportImageConflict,
    candidates,
    scanning,
    scan: {
      candidates,
      threshold,
      matches,
      checked,
      failed: failedKeysRef.current.size
    }
  };
}
