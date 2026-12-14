import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { requestJson as api } from '../../../utils/api';
import { findNextImageId } from '../../../utils/labelingHelpers';
import { toast } from '../../../utils/toast';
import { ANNOTATION_STATES, areRegionsEqual, resolveAnnotationState } from '../utils/segmentation';
import { draftKeyV1 } from '../utils/segmentationDraft';

export function useSegmentationSaveAndSubmit({
  document,
  documentRef,
  savedAnnotationRef,
  selectedId,
  setSelectedId,
  selectedImageId,
  setSelectedImageId,
  setClasses,
  replaceDocument,
  syncSavedAnnotation,
  pendingDraft,
  setPendingDraft,
  persistDraft,
  removeDraft,
  notifySaved,
  currentUserId,
  noDraftGesture,
  previewAnchor,
  jobScope,
  images,
  visibleImages,
  unlabeledCount,
  isSegLabeled,
  externalBusy,
  exporting,
  samActiveRef,
  cancelSamRef,
  setStatus,
  setError
}) {
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(null);
  const [submitting, setSubmitting] = useState(false);
  const navigate = useNavigate();

  const saveCurrent = async ({ explicit = false, showPreview = false } = {}) => {
    if (savingRef.current) return savingRef.current;
    const current = documentRef.current;
    if (!current) return true;
    if (!noDraftGesture()) return false;
    if (!explicit && !current.dirty) return true;

    const savedRegions = savedAnnotationRef.current?.regions || [];
    const currentState = resolveAnnotationState(current);
    const savedState = savedAnnotationRef.current ? resolveAnnotationState(savedAnnotationRef.current) : ANNOTATION_STATES.UNANNOTATED;
    const isSameAsSaved = current.revision > 0 && !savedAnnotationRef.current?.needsRegionCleanup &&
      areRegionsEqual(current.regions, savedRegions) && currentState === savedState;
    if (isSameAsSaved) {
      replaceDocument({ ...current, dirty: false });
      removeDraft(current);
      setStatus(`Không có thay đổi mới so với bản đã lưu · phiên bản ${current.revision}.`);
      toast.info(`Không có thay đổi mới · phiên bản ${current.revision}.`);
      if (showPreview) requestAnimationFrame(() => previewAnchor.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
      return true;
    }

    if (current.revision === 0 && current.regions.length === 0 && currentState !== ANNOTATION_STATES.NEGATIVE) {
      replaceDocument({ ...current, dirty: false });
      removeDraft(current);
      if (explicit) {
        const msg = 'Ảnh chưa có vùng gán. Hãy vẽ mask hoặc chọn "Không có vùng cần gán" để xác nhận ảnh âm tính.';
        setStatus(msg);
        toast.info(msg);
      } else {
        setStatus('Ảnh chưa có vùng gán — đã bỏ qua lưu phiếu rỗng.');
      }
      return true;
    }

    setSaving(true);
    setError('');
    const operation = (async () => {
      try {
        const saved = await api(`/segmentation/images/${current.imageId}`, {
          method: 'PUT',
          body: JSON.stringify({
            width: current.width,
            height: current.height,
            revision: current.revision,
            regions: current.regions,
            annotationState: currentState
          })
        });
        replaceDocument({ ...saved, dirty: false });
        if (!saved.regions.some((region) => region.id === selectedId)) setSelectedId(null);
        syncSavedAnnotation(saved);
        setClasses(saved.classes);
        removeDraft(current);
        if (!saved.unchanged) {
          notifySaved(current.projectId, current.imageId, saved.revision);
        }
        const msg = saved.unchanged
          ? `Không có thay đổi mới · phiên bản ${saved.revision}.`
          : saved.annotationState === ANNOTATION_STATES.NEGATIVE
            ? `Đã lưu xác nhận âm tính (không có vùng cần gán) · phiên bản ${saved.revision}.`
            : saved.emptyEffectiveMask
              ? `Đã lưu nhưng mask không còn pixel nào (bị tẩy hết hoặc rỗng), ảnh vẫn ở trạng thái chưa gán · phiên bản ${saved.revision}.`
              : `Đã lưu ${saved.regions.length} vùng lên máy chủ · phiên bản ${saved.revision}.`;
        setStatus(msg);
        if (saved.emptyEffectiveMask) toast.warning(msg);
        else if (saved.unchanged) toast.info(msg);
        else toast.success(msg);
        if (showPreview) requestAnimationFrame(() => previewAnchor.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
        return true;
      } catch (failure) {
        setError(failure.message);
        toast.error(failure.message);
        return false;
      } finally {
        setSaving(false);
        savingRef.current = null;
      }
    })();
    savingRef.current = operation;
    return operation;
  };

  const submission = jobScope?.submission;
  const canSubmit = submission && jobScope.total === images.length && images.length > 0 &&
    !unlabeledCount && !document?.dirty;

  const submitJob = async () => {
    const busy = submitting || saving || externalBusy;
    if (!canSubmit || busy || samActiveRef.current || !noDraftGesture()) return;
    if (!window.confirm('Gửi toàn bộ ' + images.length + ' ảnh của công việc này để duyệt?')) return;
    setSubmitting(true);
    try {
      await api('/jobs/' + submission.id, {
        method: 'PATCH',
        body: JSON.stringify({ action: 'submit', note: '', version: submission.version })
      });
      toast.success('Đã gửi công việc để duyệt.');
      navigate('/my-work');
    } catch (failure) {
      setError(failure.message);
    } finally {
      setSubmitting(false);
    }
  };

  const saveAndNext = async () => {
    const busy = submitting || saving || externalBusy;
    if (busy || samActiveRef.current || !noDraftGesture()) return;
    if (!(await saveCurrent({ explicit: false }))) return;
    const nextId = findNextImageId(visibleImages, selectedImageId, { preferUnlabeled: true, isLabeledFn: isSegLabeled });
    if (nextId && nextId !== selectedImageId) {
      setSelectedImageId(nextId);
    } else {
      toast.info('Đã đi hết danh sách ảnh trong bộ lọc hiện tại.');
    }
  };

  const restorePendingDraft = () => {
    if (!pendingDraft || !document) return;
    const restoredState = resolveAnnotationState({ ...pendingDraft, dirty: true, maskPixelCount: null });
    const next = {
      ...document,
      regions: pendingDraft.regions,
      annotationState: restoredState,
      maskPixelCount: restoredState === ANNOTATION_STATES.NEGATIVE ? 0 : null,
      maskClassIds: [],
      dirty: true
    };
    replaceDocument(next);
    persistDraft(next);
    if (pendingDraft.sourceKey === draftKeyV1(currentUserId(), document.projectId, document.imageId)) {
      removeDraft(document, pendingDraft.sourceKey, { extraOnly: true });
    }
    setPendingDraft(null);
  };

  const discardPendingDraft = () => {
    if (!pendingDraft || !document) return;
    removeDraft(document, pendingDraft.sourceKey);
    setPendingDraft(null);
  };

  const prepareLeave = async () => {
    // Read-only requests are cancelled on hide. A save or unfinished gesture must still finish first.
    if (submitting || saving || exporting || !noDraftGesture() || !(await saveCurrent())) return false;
    cancelSamRef.current();
    return true;
  };

  return {
    saving,
    submitting,
    canSubmit,
    saveCurrent,
    saveAndNext,
    submitJob,
    restorePendingDraft,
    discardPendingDraft,
    prepareLeave
  };
}
