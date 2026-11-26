import { useEffect, useState } from 'react';

export default function useConflictFilter(enabled, candidates, threshold, loadImage) {
  const [scan, setScan] = useState(null);
  useEffect(() => {
    if (!enabled || !candidates.length) return;
    const controller = new AbortController();
    const { signal } = controller;
    const worker = new Worker(new URL('../../workers/segmentationConflict.js', import.meta.url), { type: 'module' });
    async function check() {
      const matches = new Set();
      let failed = 0;
      const update = (checked) => setScan({ candidates, threshold, matches: new Set(matches), checked, failed });
      update(0);
      for (const [index, image] of candidates.entries()) {
        try {
          const { annotations, width, height, classCount } = await loadImage(image, signal);
          if (signal.aborted) return;
          const conflict = await new Promise((resolve, reject) => {
            const abort = () => resolve(false);
            signal.addEventListener('abort', abort, { once: true });
            worker.onmessage = ({ data }) => {
              signal.removeEventListener('abort', abort);
              if (data.error) reject(new Error(data.error));
              else resolve(data.conflict);
            };
            worker.onerror = () => {
              signal.removeEventListener('abort', abort);
              reject(new Error('Không kiểm tra được xung đột.'));
            };
            worker.postMessage({ annotations, width, height, classCount, threshold });
          });
          if (signal.aborted) return;
          if (conflict) matches.add(image._id);
        } catch {
          if (signal.aborted) return;
          failed++;
        }
        update(index + 1);
      }
    }
    check();
    return () => {
      controller.abort();
      worker.terminate();
    };
  }, [enabled, candidates, threshold, loadImage]);

  if (!enabled || scan?.candidates !== candidates || scan.threshold !== threshold) return null;
  return scan;
}
