import { useEffect } from 'react';
import { useReviewStore } from './useReviewStore';

export function useReviewKeyboardShortcuts({
  currentIndex,
  filteredImages,
  safeSelectImage,
  setMode,
  viewportRef,
  decisionInFlight
}) {
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (useReviewStore.getState().editSession || document.querySelector('dialog[open]')) return;
      if (['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName) || decisionInFlight.current) return;
      if (e.key === '1') {
        setMode('consensus');
      } else if (e.key === '2') {
        setMode('isolated');
      } else if (e.key === '3') {
        setMode('preview');
      } else if (e.key.toLowerCase() === 'f') {
        e.preventDefault();
        viewportRef.current?.fit();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        if (currentIndex > 0) safeSelectImage(filteredImages[currentIndex - 1]._id);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        if (currentIndex >= 0 && currentIndex < filteredImages.length - 1) {
          safeSelectImage(filteredImages[currentIndex + 1]._id);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [currentIndex, filteredImages, safeSelectImage, setMode, viewportRef, decisionInFlight]);
}
