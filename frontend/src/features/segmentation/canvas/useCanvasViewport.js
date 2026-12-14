import { useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { clamp, wheelZoomScale, zoomAt, zoomFrameScale } from '../utils/segmentation';

const INITIAL_VIEW = { x: 0, y: 0, scale: 1 };

export function useCanvasViewport({ width, height, display, active, interactionRef, onAdjustBrushSize }) {
  const viewport = useRef(null);
  const viewRef = useRef(INITIAL_VIEW);
  const wheelZoom = useRef(null);
  const fitted = useRef(false);
  const onAdjustBrushRef = useRef(onAdjustBrushSize);
  const [view, setView] = useState(INITIAL_VIEW);
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 });

  useEffect(() => {
    onAdjustBrushRef.current = onAdjustBrushSize;
  });

  const changeView = (next) => {
    fitted.current = false;
    viewRef.current = next;
    setView(next);
  };

  const stopZoom = useCallback(() => {
    if (wheelZoom.current) cancelAnimationFrame(wheelZoom.current.frame);
    wheelZoom.current = null;
  }, []);

  const fit = () => {
    stopZoom();
    if (!viewport.current || !width || !height) return;
    const bounds = viewport.current.getBoundingClientRect();
    if (bounds.width <= 32 || bounds.height <= 32) return;
    const scale = Math.min((bounds.width - 32) / width, (bounds.height - 32) / height);
    changeView({ scale, x: (bounds.width - width * scale) / 2, y: (bounds.height - height * scale) / 2 });
    fitted.current = true;
  };

  const zoom = (factor) => {
    stopZoom();
    const bounds = viewport.current.getBoundingClientRect();
    changeView(zoomAt(viewRef.current, clamp(viewRef.current.scale * factor, 0.01, 32), { x: bounds.width / 2, y: bounds.height / 2 }));
  };

  useEffect(() => {
    if (!active) stopZoom();
  }, [active, stopZoom]);

  useEffect(() => {
    const element = viewport.current;
    let previous;
    const syncSize = () => {
      const bounds = element.getBoundingClientRect();
      setStageSize({ width: Math.max(0, Math.round(bounds.width)), height: Math.max(0, Math.round(bounds.height)) });
      if (bounds.width <= 32 || bounds.height <= 32) return;
      if (!previous || fitted.current) fit();
      else if (display) {
        // Preserve the image point at viewport center after panel or fullscreen changes.
        stopZoom();
        const current = viewRef.current;
        changeView({
          ...current,
          x: current.x + (bounds.width - previous.width) / 2,
          y: current.y + (bounds.height - previous.height) / 2
        });
      }
      previous = bounds;
    };
    const observer = new ResizeObserver(syncSize);
    observer.observe(element);
    syncSize();
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const animateZoom = (time) => {
      const motion = wheelZoom.current;
      if (!motion) return;
      const current = viewRef.current;
      const elapsed = motion.lastTime === null ? 16 : time - motion.lastTime;
      const scale = reducedMotion.matches ? motion.target : zoomFrameScale(current.scale, motion.target, elapsed);
      motion.lastTime = time;
      // Commit the Konva stage and its inverse pointer mapping together before input can resume.
      flushSync(() => changeView(zoomAt(current, scale, motion.anchor)));
      if (scale === motion.target) wheelZoom.current = null;
      else motion.frame = requestAnimationFrame(animateZoom);
    };
    const wheel = (event) => {
      event.preventDefault();
      if (!event.deltaY) return;
      if (event.shiftKey && !event.ctrlKey && !event.metaKey) {
        stopZoom();
        onAdjustBrushRef.current?.(event.deltaY < 0 ? 1 : -1);
        return;
      }
      if (interactionRef.current) return;
      const bounds = element.getBoundingClientRect();
      const anchor = { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
      const motion = wheelZoom.current;
      const target = wheelZoomScale(motion?.target ?? viewRef.current.scale, event, bounds.height);
      if (motion) {
        motion.anchor = anchor;
        motion.target = target;
      } else if (target !== viewRef.current.scale) {
        wheelZoom.current = { anchor, target, lastTime: null, frame: requestAnimationFrame(animateZoom) };
      }
    };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => {
      stopZoom();
      observer.disconnect();
      element.removeEventListener('wheel', wheel);
    };
    // A canvas is remounted for each image, whose natural dimensions are fixed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return { viewport, view, viewRef, stageSize, changeView, stopZoom, fit, zoom };
}
