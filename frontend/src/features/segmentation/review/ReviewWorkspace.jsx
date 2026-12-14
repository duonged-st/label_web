import { Loader2 } from 'lucide-react';
import SegmentationCanvas from '../canvas/SegmentationCanvas';
import SavedSegmentationPreview from '../components/SavedSegmentationPreview';
import ReviewViewport from './ReviewViewport';

const FINAL_MASK_ALLOWED_TOOLS = ['select', 'polygon', 'brush', 'eraser', 'pan'];

export default function ReviewWorkspace({
  loadingImage,
  editSession,
  currentReview,
  selectedImageId,
  currentImage,
  currentImageUrl,
  imageSize,
  classes,
  mode,
  setMode,
  finalMask,
  previewSource,
  setPreviewSource,
  approvedPreviewPixels,
  previewImage,
  canUseMask,
  selectionKey,
  previewAnnotations,
  viewportRef,
  editCanvasRef,
  lockedIds,
  guardHistory,
  savingReview,
  onSelectEditCanvasRegion,
  onChangeEditRegions,
  onEditUndo,
  onEditRedo,
  onAdjustEditBrushSize,
  onEditStatus,
  onEditBaseErase,
  fillOpacity,
  onOpacityChange,
  visibleUserIds,
  layers,
  showHatching,
  threshold,
  isolatedData,
  activeClassId,
  annotations,
  onProbe,
  probeResult,
  onConflictClick
}) {
  const tabs = (
    <div className="flex text-sm bg-gray-50 border border-gray-300 rounded-md">
      {[['isolated', 'So sánh', 2], ['consensus', 'Chồng mask', 1], ['preview', 'Final Mask', 3]].map(([key, title, shortcut]) => (
        <button
          key={key}
          aria-pressed={mode === key}
          title={title + ' (' + shortcut + ')'}
          onClick={() => setMode(key)}
          className="whitespace-nowrap rounded-md px-3 xl:px-5 py-2 font-medium hover:bg-gray-100 aria-pressed:bg-blue-600 aria-pressed:text-white"
        >
          {title}
        </button>
      ))}
    </div>
  );

  return (
    <div className="flex flex-col flex-1 min-w-0 min-h-0">
      {loadingImage ? (
        <main className="flex-1 flex items-center justify-center bg-gray-900 text-white text-xs">
          <Loader2 size={24} className="animate-spin mr-2 text-blue-500" />
          Đang nạp ảnh và dữ liệu annotation...
        </main>
      ) : editSession && currentReview && imageSize.width > 0 ? (
        <SegmentationCanvas
          key={`fm-edit-${selectedImageId}-${editSession.sourceType}-${editSession.basedOnFinalMaskVersion || 0}`}
          ref={editCanvasRef}
          imageUrl={currentImageUrl}
          width={imageSize.width}
          height={imageSize.height}
          regions={editSession.regions}
          classes={classes}
          activeClassId={editSession.activeClassId}
          selectedId={editSession.selectedId}
          onSelect={onSelectEditCanvasRegion}
          onChange={onChangeEditRegions}
          lockedIds={lockedIds}
          onUndo={guardHistory(editSession.history.at(-1), onEditUndo)}
          onRedo={guardHistory(editSession.future[0], onEditRedo)}
          canUndo={editSession.history.length > 0}
          canRedo={editSession.future.length > 0}
          opacity={editSession.opacity}
          masksVisible={editSession.masksVisible}
          brushSize={editSession.brushSize}
          onAdjustBrushSize={onAdjustEditBrushSize}
          onStatus={onEditStatus}
          disabled={savingReview}
          active={true}
          allowedTools={FINAL_MASK_ALLOWED_TOOLS}
          baseMaskOverlayUrl={editSession.baseMaskOverlayUrl}
          baseEraseStrokes={editSession.baseEraseStrokes}
          onBaseErase={onEditBaseErase}
        />
      ) : currentReview && mode === 'preview' ? (
        <main className="flex-1 min-w-0 overflow-auto bg-gray-100">
          <div className="flex p-3 bg-white border-b">{tabs}</div>
          {finalMask && (
            <div className="flex flex-wrap items-center justify-between gap-2 bg-white border-b border-gray-200 px-4 py-2 text-xs">
              <span className="font-medium text-gray-700">Chế độ xem trước:</span>
              <div className="flex gap-1.5">
                <button
                  type="button"
                  onClick={() => setPreviewSource('approved')}
                  className={`px-2.5 py-1 rounded border font-medium ${
                    previewSource === 'approved'
                      ? 'border-emerald-600 bg-emerald-50 text-emerald-800'
                      : 'border-gray-300 text-gray-600 hover:bg-gray-50'
                  }`}
                >
                  Final Mask đã duyệt (v{finalMask.version})
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewSource('reference')}
                  className={`px-2.5 py-1 rounded border font-medium ${
                    previewSource === 'reference'
                      ? 'border-blue-600 bg-blue-50 text-blue-800'
                      : 'border-gray-300 text-gray-600 hover:bg-gray-50'
                  }`}
                >
                  Đồng thuận tham khảo (UI)
                </button>
              </div>
            </div>
          )}
          {finalMask && previewSource === 'approved' ? (
            approvedPreviewPixels ? (
              <SavedSegmentationPreview
                key={`fm-preview-${selectedImageId}:${finalMask.version}`}
                annotation={previewImage}
                imageUrl={currentImageUrl}
                rawPixels={approvedPreviewPixels}
                customTitle={`Xem trước Final Mask đã duyệt (v${finalMask.version})`}
                customSubtitle={`${currentImage.filename} · ${finalMask.reviewerName} · ${imageSize.width} × ${imageSize.height} px`}
                badgeText="Bản đã duyệt chính thức"
              />
            ) : (
              <div className="p-6 flex items-center gap-2 text-xs text-gray-600">
                <Loader2 size={16} className="animate-spin text-emerald-600" />
                <span>Đang nạp Final Mask đã duyệt...</span>
              </div>
            )
          ) : canUseMask ? (
            <SavedSegmentationPreview
              key={`${selectedImageId}:${currentReview.snapshot}:${selectionKey}`}
              annotation={previewImage}
              imageUrl={currentImageUrl}
              consensus={previewAnnotations}
              customTitle="Xem trước PNG tham khảo (lựa chọn hiện tại)"
            />
          ) : (
            <p className="p-4 text-sm text-gray-600">Chọn ít nhất một bản gán hợp lệ để xem trước PNG.</p>
          )}
        </main>
      ) : currentReview && imageSize.width > 0 ? (
        <ReviewViewport
          ref={viewportRef}
          tabs={tabs}
          onOpacityChange={onOpacityChange}
          visibleUserIds={visibleUserIds}
          imageUrl={currentImageUrl}
          width={imageSize.width}
          height={imageSize.height}
          mode={mode}
          layers={layers}
          fillOpacity={fillOpacity}
          showHatching={showHatching}
          threshold={threshold}
          isolatedData={isolatedData}
          activeClass={activeClassId}
          raters={annotations}
          onProbe={onProbe}
          probeResult={probeResult}
          onConflictClick={onConflictClick}
          classes={classes}
        />
      ) : (
        <main className="flex-1 flex items-center justify-center bg-gray-900 text-gray-400 text-xs">
          Chọn dataset và ảnh để bắt đầu duyệt đồng thuận.
        </main>
      )}
    </div>
  );
}
