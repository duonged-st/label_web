import { hasReviewConflict } from '../utils/consensus.js';

self.onmessage = ({ data }) => {
  const { annotations, width, height, classCount, threshold } = data;
  try {
    self.postMessage({ conflict: hasReviewConflict(annotations, width, height, classCount, threshold) });
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
