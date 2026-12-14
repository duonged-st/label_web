import { useCallback, useRef, useState } from 'react';
import {
  ANNOTATION_STATES,
  hasMaskRegions,
  isMask,
  resolveAnnotationState
} from '../utils/segmentation';

function restoreHistoryEntry(entry, current) {
  const regionsValue = Array.isArray(entry) ? entry : entry.regions;
  const rawState = Array.isArray(entry) ? null : entry.annotationState;
  const stateValue = rawState === ANNOTATION_STATES.NEGATIVE && !hasMaskRegions(regionsValue)
    ? ANNOTATION_STATES.NEGATIVE
    : (hasMaskRegions(regionsValue) ? ANNOTATION_STATES.ANNOTATED : ANNOTATION_STATES.UNANNOTATED);
  return {
    ...current,
    regions: regionsValue,
    annotationState: stateValue,
    maskPixelCount: stateValue === ANNOTATION_STATES.NEGATIVE ? 0 : null,
    maskClassIds: [],
    dirty: true
  };
}

export function useSegmentationHistory({ busyRef, pendingDraft, cancelSam, persistDraft, noDraftGesture, setStatus }) {
  const [document, setDocument] = useState(null);
  const documentRef = useRef(null);
  const [savedAnnotation, setSavedAnnotation] = useState(null);
  const savedAnnotationRef = useRef(null);
  const [history, setHistory] = useState([]);
  const [future, setFuture] = useState([]);
  const [selectedId, setSelectedId] = useState(null);

  const replaceDocument = useCallback((value) => {
    documentRef.current = value;
    setDocument(value);
  }, []);

  const updateSavedAnnotation = useCallback((value) => {
    savedAnnotationRef.current = value;
    setSavedAnnotation(value);
  }, []);

  const clearHistoryState = useCallback(() => {
    replaceDocument(null);
    updateSavedAnnotation(null);
    setHistory([]);
    setFuture([]);
    setSelectedId(null);
  }, [replaceDocument, updateSavedAnnotation]);

  const pushHistory = useCallback((current) => {
    setHistory((items) => [...items.slice(-49), {
      regions: current.regions,
      annotationState: resolveAnnotationState(current)
    }]);
    setFuture([]);
  }, []);

  const editRegions = useCallback((next) => {
    const current = documentRef.current;
    if (!current || busyRef.current || pendingDraft) return;
    cancelSam();
    pushHistory(current);
    // Clearing all masks manually leaves the image unannotated, never auto-negative.
    // Invalidate stale server pixel metadata whenever geometry changes locally.
    const nextState = hasMaskRegions(next) ? ANNOTATION_STATES.ANNOTATED : ANNOTATION_STATES.UNANNOTATED;
    const value = {
      ...current,
      regions: next,
      annotationState: nextState,
      maskPixelCount: null,
      maskClassIds: [],
      dirty: true
    };
    replaceDocument(value);
    persistDraft(value);
    setStatus('Có thay đổi chưa lưu lên máy chủ.');
  }, [busyRef, pendingDraft, cancelSam, pushHistory, replaceDocument, persistDraft, setStatus]);

  const toggleNegativeConfirmation = useCallback(() => {
    const current = documentRef.current;
    if (!current || busyRef.current || pendingDraft || !noDraftGesture()) return;
    const currentState = resolveAnnotationState(current);
    if (currentState === ANNOTATION_STATES.NEGATIVE) {
      pushHistory(current);
      const nextState = hasMaskRegions(current.regions) ? ANNOTATION_STATES.ANNOTATED : ANNOTATION_STATES.UNANNOTATED;
      const next = {
        ...current,
        annotationState: nextState,
        maskPixelCount: null,
        maskClassIds: [],
        dirty: true
      };
      replaceDocument(next);
      persistDraft(next);
      setStatus('Đã hủy xác nhận âm tính. Bạn có thể tiếp tục vẽ mask và lưu lại.');
      return;
    }

    const maskCount = current.regions.filter(isMask).length;
    const roiCount = current.regions.length - maskCount;
    if (current.regions.length > 0) {
      const parts = [];
      if (maskCount > 0) parts.push(`${maskCount} vùng mask`);
      if (roiCount > 0) parts.push(`${roiCount} ROI`);
      const confirmed = window.confirm(
        `Ảnh đang có ${parts.join(' và ')}. Xác nhận "Không có vùng cần gán" sẽ xóa toàn bộ vùng hiện tại trên bản nháp này. Bạn có muốn tiếp tục không?`
      );
      if (!confirmed) return;
    }

    cancelSam();
    pushHistory(current);
    const next = {
      ...current,
      regions: [],
      annotationState: ANNOTATION_STATES.NEGATIVE,
      maskPixelCount: 0,
      maskClassIds: [],
      dirty: true
    };
    replaceDocument(next);
    persistDraft(next);
    setSelectedId(null);
    setStatus('Đã xác nhận ảnh không có vùng cần gán (âm tính). Nhấn Lưu hoặc Lưu & ảnh tiếp để ghi nhận.');
  }, [busyRef, pendingDraft, noDraftGesture, pushHistory, replaceDocument, persistDraft, setStatus, cancelSam]);

  const undo = useCallback(() => {
    if (!history.length || busyRef.current) return;
    const current = documentRef.current;
    setFuture((items) => [{ regions: current.regions, annotationState: resolveAnnotationState(current) }, ...items]);
    const next = restoreHistoryEntry(history.at(-1), current);
    setHistory((items) => items.slice(0, -1));
    replaceDocument(next);
    persistDraft(next);
    setSelectedId(null);
  }, [history, busyRef, replaceDocument, persistDraft]);

  const redo = useCallback(() => {
    if (!future.length || busyRef.current) return;
    const current = documentRef.current;
    setHistory((items) => [...items.slice(-49), { regions: current.regions, annotationState: resolveAnnotationState(current) }]);
    const next = restoreHistoryEntry(future[0], current);
    setFuture((items) => items.slice(1));
    replaceDocument(next);
    persistDraft(next);
    setSelectedId(null);
  }, [future, busyRef, replaceDocument, persistDraft]);

  return {
    document,
    documentRef,
    savedAnnotation,
    savedAnnotationRef,
    history,
    future,
    selectedId,
    setSelectedId,
    setHistory,
    setFuture,
    replaceDocument,
    updateSavedAnnotation,
    clearHistoryState,
    editRegions,
    toggleNegativeConfirmation,
    undo,
    redo
  };
}
