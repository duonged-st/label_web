import { useState } from 'react';
import { requestJson as api, downloadBlob } from '../../../utils/api';
import { createClientId } from '../utils/segmentation';
import { toast } from '../../../utils/toast';
import { fetchApprovedExportFile } from './finalMaskLoader';
import { useReviewStore } from './useReviewStore';

export const REVIEW_LABELS = {
  pending: 'Chờ duyệt',
  approved: 'Đã duyệt',
  changes_requested: 'Yêu cầu sửa',
  unlabeled: 'Chưa có bản gán'
};

export function useReviewDecisionAndExport({
  selectedProjectId,
  currentImage,
  currentReview,
  canUseMask,
  meetsMinRaters = true,
  validRaterCount = 0,
  minSegmentationRaters = 1,
  annotations,
  includedUserIds,
  imageSize,
  layers,
  selectionKey,
  classStats,
  isolatedData,
  activeClassId,
  classes,
  finalMask,
  nextPending,
  editCanvasRef,
  decisionInFlight,
  setReview,
  setFinalMask,
  setDraftFinalMask,
  setFinalMaskHistory,
  setPreviewSource,
  setImages,
  revokeBaseOverlayUrl,
  startReferencePngExport
}) {
  const selectedImageId = useReviewStore((s) => s.selectedImageId);
  const setSelectedImageId = useReviewStore((s) => s.setSelectedImageId);
  const threshold = useReviewStore((s) => s.threshold);
  const savingReview = useReviewStore((s) => s.savingReview);
  const setSavingReview = useReviewStore((s) => s.setSavingReview);
  const triggerReload = useReviewStore((s) => s.triggerReload);
  const updateEditSession = useReviewStore((s) => s.updateEditSession);
  const setError = useReviewStore((s) => s.setError);
  const setStatus = useReviewStore((s) => s.setStatus);
  const [exportingApproved, setExportingApproved] = useState(false);

  const handleExportPng = () => {
    if (!canUseMask) return;
    const filename = `${currentImage.filename.replace(/\.[^/.]+$/, '')}_reference_consensus_ids_16bit.png`;
    if (startReferencePngExport(createClientId(), filename, Array.from(includedUserIds))) {
      setStatus('Đang tổng hợp mask tham khảo full-resolution...');
    }
  };

  const handleExportJson = () => {
    if (!canUseMask) return;
    const includedList = annotations.filter((a) => includedUserIds.has(a.userId));
    const baseName = (currentImage?.filename || 'image').replace(/\.[^/.]+$/, '');
    const payload = {
      exportType: 'reference',
      isApproved: false,
      warning: 'Bản tham khảo tính từ lựa chọn hiện tại trên giao diện, không phải dữ liệu Final Mask đã duyệt.',
      datasetId: selectedProjectId,
      imageId: currentImage._id,
      filename: currentImage.filename,
      exportedAt: new Date().toISOString(),
      dimensions: { width: imageSize.width, height: imageSize.height },
      reviewStatus: currentReview.status,
      annotationSnapshot: currentReview.snapshot,
      consensusRule: 'Majority (> 50% of active raters)',
      activeRatersCount: includedList.length,
      threshold,
      raters: includedList.map((a) => ({
        userId: a.userId,
        username: a.username,
        revision: a.revision,
        annotationState: a.annotationState || 'annotated',
        updatedAt: a.updatedAt
      })),
      classCatalog: classes,
      classStatistics: layers?.threshold === threshold && layers.selectionKey === selectionKey ? classStats : null,
      isolatedMetricsByClass: isolatedData?.classId === activeClassId && isolatedData.selectionKey === selectionKey
        ? { [activeClassId]: isolatedData.perUser }
        : {}
    };

    downloadBlob(
      new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }),
      `${baseName}_reference_consensus_report.json`
    );
    setStatus('Đã xuất báo cáo tham khảo JSON.');
    toast.success(`Đã xuất ${baseName}_reference_consensus_report.json`);
  };

  const runApprovedExport = async (actionFn) => {
    if (!finalMask || exportingApproved) return;
    setExportingApproved(true);
    setError('');
    try {
      await actionFn();
    } catch (err) {
      setError(err.message);
      toast.error(err.message);
      if (err.status === 409) triggerReload();
    } finally {
      setExportingApproved(false);
    }
  };

  const handleExportApprovedPng = () => runApprovedExport(async () => {
    const file = await fetchApprovedExportFile({
      imageId: selectedImageId,
      kind: 'png',
      pinnedVersion: finalMask.version,
      filename: currentImage?.filename,
      token: localStorage.getItem('token')
    });
    downloadBlob(file.blob, file.filename);
    setStatus(`Đã tải PNG đã duyệt (v${file.version}).`);
    toast.success(`Đã tải ${file.filename}`);
  });

  const handleExportApprovedJson = () => runApprovedExport(async () => {
    const file = await fetchApprovedExportFile({
      imageId: selectedImageId,
      kind: 'json',
      pinnedVersion: finalMask.version,
      filename: currentImage?.filename,
      token: localStorage.getItem('token')
    });
    downloadBlob(file.blob, file.filename);
    setStatus(`Đã tải JSON đã duyệt (v${file.version}).`);
    toast.success(`Đã tải ${file.filename}`);
  });

  const handleExportApprovedPair = () => runApprovedExport(async () => {
    const pinnedVersion = finalMask.version;
    const token = localStorage.getItem('token');
    const [jsonFile, pngFile] = await Promise.all([
      fetchApprovedExportFile({ imageId: selectedImageId, kind: 'json', pinnedVersion, filename: currentImage?.filename, token }),
      fetchApprovedExportFile({ imageId: selectedImageId, kind: 'png', pinnedVersion, filename: currentImage?.filename, token })
    ]);
    const jsonObj = JSON.parse(await jsonFile.blob.text());
    if (jsonObj.finalMask?.version !== pngFile.version || jsonObj.finalMask?.maskFile?.sha256 !== pngFile.sha256) {
      throw new Error('Phiên bản PNG và JSON không khớp nhau. Hãy tải lại dữ liệu.');
    }
    downloadBlob(pngFile.blob, pngFile.filename);
    downloadBlob(jsonFile.blob, jsonFile.filename);
    setStatus(`Đã tải trọn bộ PNG + JSON đã duyệt (v${pinnedVersion}).`);
    toast.success(`Đã tải đồng bộ PNG & JSON v${pinnedVersion}`);
  });

  const saveDecision = async (decisionStatus, note, fromEdit = false) => {
    if (!currentReview || decisionInFlight.current) return;
    if (fromEdit && editCanvasRef.current?.hasDraft()) {
      toast.warning('Hãy đóng Polygon hoặc hủy nét đang vẽ (Esc) trước khi duyệt.');
      return;
    }
    if (!fromEdit && !canUseMask) return;
    if (decisionStatus === 'approved' && !meetsMinRaters) {
      const msg = `Cần tối thiểu ${minSegmentationRaters} người gán hợp lệ trước khi duyệt (hiện có ${validRaterCount}/${minSegmentationRaters}).`;
      setError(msg);
      toast.warning(msg);
      return;
    }

    decisionInFlight.current = true;
    setSavingReview(true);
    setError('');
    const nextImage = decisionStatus === 'approved' ? nextPending : null;
    const sess = fromEdit ? useReviewStore.getState().editSession : null;

    try {
      const bodyPayload = {
        status: decisionStatus,
        note,
        snapshot: currentReview.snapshot,
        version: currentReview.version,
        raterIds: sess
          ? (sess.sourceRaterIds.length > 0 ? sess.sourceRaterIds : Array.from(includedUserIds))
          : Array.from(includedUserIds)
      };

      if (decisionStatus === 'approved') {
        if (sess) {
          bodyPayload.sourceType = sess.sourceType;
          bodyPayload.regions = sess.regions;
          bodyPayload.baseEraseStrokes = sess.baseEraseStrokes;
          bodyPayload.basedOnFinalMaskVersion = sess.basedOnFinalMaskVersion;
          bodyPayload.useBaseRasterFromVersion = sess.useBaseRasterFromVersion;
          bodyPayload.useBaseRasterFromConsensus = sess.useBaseRasterFromConsensus;
          bodyPayload.width = imageSize.width;
          bodyPayload.height = imageSize.height;
        } else {
          bodyPayload.sourceType = includedUserIds.size === 1 ? 'single_rater' : 'consensus';
        }
      }

      const saved = await api(`/segmentation/review/images/${selectedImageId}`, {
        method: 'PUT',
        body: JSON.stringify(bodyPayload)
      });

      setReview({ ...saved, imageId: selectedImageId });
      if (saved.finalMask) {
        setFinalMask(saved.finalMask);
        setDraftFinalMask(null);
        setFinalMaskHistory((prev) => [
          saved.finalMask,
          ...prev.filter((item) => item.version !== saved.finalMask.version)
        ]);
        setPreviewSource('approved');
      } else {
        setFinalMask(null);
      }

      if (sess) {
        revokeBaseOverlayUrl();
        updateEditSession(null);
      }

      setImages((items) => items.map((image) => image._id === selectedImageId
        ? {
            ...image,
            reviewStatus: saved.status,
            hasCurrentFinalMask: Boolean(saved.finalMask),
            finalMaskVersion: saved.finalMask?.version || null
          }
        : image));

      const msg = nextImage
        ? `Đã duyệt${saved.finalMask ? ` (Final Mask v${saved.finalMask.version})` : ''}. Đang mở ${nextImage.filename}.`
        : `Đã lưu: ${REVIEW_LABELS[saved.status]}${saved.finalMask ? ` · Final Mask v${saved.finalMask.version}` : ''}.`;
      setStatus(msg);
      toast.success(msg);
      if (nextImage) setSelectedImageId(nextImage._id);
      return true;
    } catch (failure) {
      setError(failure.message);
      toast.error(failure.message);
    } finally {
      decisionInFlight.current = false;
      setSavingReview(false);
    }
  };

  return {
    savingReview,
    exportingApproved,
    handleExportPng,
    handleExportJson,
    handleExportApprovedPng,
    handleExportApprovedJson,
    handleExportApprovedPair,
    saveDecision
  };
}
