import Navigation from '../components/Navigation';
import { SegmentationQueryProvider } from '../features/segmentation/queryClient';
import FinalMaskEditorPanel from '../features/segmentation/review/FinalMaskEditorPanel';
import ReviewActions from '../features/segmentation/review/ReviewActions';
import ReviewDecision from '../features/segmentation/review/ReviewDecision';
import ReviewHeader from '../features/segmentation/review/ReviewHeader';
import ReviewImageList from '../features/segmentation/review/ReviewImageList';
import ReviewPanel from '../features/segmentation/review/ReviewPanel';
import ReviewWorkspace from '../features/segmentation/review/ReviewWorkspace';
import { useSegmentationReviewController } from '../features/segmentation/review/useSegmentationReviewController';

function SegmentationReviewInner() {
  const controller = useSegmentationReviewController();
  const {
    selectedImageId,
    mode,
    setMode,
    threshold,
    setThreshold,
    fillOpacity,
    setFillOpacity,
    showHatching,
    setShowHatching,
    savingReview,
    error,
    setError,
    status,
    setStatus,
    editSession,
    filterMinTwoRaters,
    setFilterMinTwoRaters,
    filterSmallDisagreements,
    setFilterSmallDisagreements,
    minDisagreementAreaPx,
    setMinDisagreementAreaPx,
    reviewFilter,
    setReviewFilter,
    conflictOnly,
    setConflictOnly,
    search,
    setSearch,
    focused,
    setFocused,
    listOpen,
    setListOpen,
    panelOpen,
    setPanelOpen,
    viewportRef,
    editCanvasRef,
    lockedIds,
    guardHistory,
    project,
    session,
    decisionAndExport,
    currentReview,
    canUseMask,
    previewAnnotations,
    previewImage,
    analysis,
    startEditFinalMask,
    applyEditChange,
    handleEditUndo,
    handleEditRedo,
    handleCancelEdit,
    safeSelectImage,
    selectFromList,
    handleSelectProject,
    handleReloadData,
    saveOrOpenDraft,
    handleSelectEditCanvasRegion,
    handleAdjustEditBrushSize,
    handleEditBaseErase,
    handleToggleEditLock,
    handleSelectEditClass,
    handleSelectEditRegion,
    handleChangeEditRegion,
    handleToggleEditRegionVisible,
    handleDeleteEditRegion,
    handleToggleEditMasksVisible,
    handleChangeEditOpacity,
    handleChangeEditBrushSize,
    handleConflictClick
  } = controller;

  return (
    <div className="flex h-screen bg-white dark:bg-gray-950 text-gray-900 dark:text-gray-100 overflow-hidden">
      <Navigation compact />

      <div className="flex-1 min-w-0 flex flex-col h-full overflow-hidden">
        <ReviewHeader
          listOpen={listOpen}
          onOpenList={() => setListOpen(true)}
          focused={focused}
          onToggleFocused={() => setFocused((v) => !v)}
          panelOpen={panelOpen}
          onTogglePanel={() => setPanelOpen((v) => !v)}
          projects={project.projects}
          selectedProjectId={project.selectedProjectId}
          onSelectProject={handleSelectProject}
          minSegmentationRaters={project.minSegmentationRaters}
          savingReview={savingReview}
          jobTitle={project.jobTitle}
          currentFilename={project.currentImage?.filename}
          currentIndex={project.currentIndex}
          filteredImagesCount={project.filteredImages.length}
          loadingImage={session.loadingImage}
          exporting={session.exporting}
          exportingApproved={decisionAndExport.exportingApproved}
          error={error}
          onReloadData={handleReloadData}
          onClearError={() => setError('')}
          warnings={session.warnings}
        />

        <div className="relative flex-1 min-h-0 flex overflow-hidden">
          {!focused && listOpen && (
            <div className="max-lg:absolute max-lg:inset-y-0 max-lg:left-0 max-lg:z-30 max-lg:shadow-xl">
              <ReviewImageList
                onCollapse={() => setListOpen(false)}
                search={search}
                onSearchChange={setSearch}
                reviewFilter={reviewFilter}
                onReviewFilterChange={setReviewFilter}
                conflictOnly={conflictOnly}
                onConflictOnlyChange={setConflictOnly}
                threshold={threshold}
                scanning={project.scanning}
                scan={project.scan}
                conflictCandidatesCount={project.conflictCandidates.length}
                filterMinTwoRaters={filterMinTwoRaters}
                onFilterMinTwoRatersChange={setFilterMinTwoRaters}
                loadingList={project.loadingList}
                filteredImages={project.filteredImages}
                displayStatusById={project.displayStatusById}
                statusCounts={project.statusCounts}
                onVisibleIdsChange={project.setVisibleImageIds}
                selectedImageId={selectedImageId}
                onSelectImage={selectFromList}
                currentIndex={project.currentIndex}
                savingReview={savingReview}
              />
            </div>
          )}

          <ReviewWorkspace
            loadingImage={session.loadingImage}
            editSession={editSession}
            currentReview={currentReview}
            selectedImageId={selectedImageId}
            currentImage={project.currentImage}
            currentImageUrl={session.currentImageUrl}
            imageSize={session.imageSize}
            classes={project.classes}
            mode={mode}
            setMode={setMode}
            finalMask={session.finalMask}
            previewSource={session.previewSource}
            setPreviewSource={session.setPreviewSource}
            approvedPreviewPixels={session.approvedPreviewPixels}
            previewImage={previewImage}
            canUseMask={canUseMask}
            selectionKey={session.selectionKey}
            previewAnnotations={previewAnnotations}
            viewportRef={viewportRef}
            editCanvasRef={editCanvasRef}
            lockedIds={lockedIds}
            guardHistory={guardHistory}
            savingReview={savingReview}
            onSelectEditCanvasRegion={handleSelectEditCanvasRegion}
            onChangeEditRegions={applyEditChange}
            onEditUndo={handleEditUndo}
            onEditRedo={handleEditRedo}
            onAdjustEditBrushSize={handleAdjustEditBrushSize}
            onEditStatus={setStatus}
            onEditBaseErase={handleEditBaseErase}
            fillOpacity={fillOpacity}
            onOpacityChange={setFillOpacity}
            visibleUserIds={session.visibleUserIds}
            layers={session.layers}
            classStats={session.classStats}
            showHatching={showHatching}
            threshold={threshold}
            isolatedData={session.isolatedData}
            activeClassId={project.activeClassId}
            annotations={session.annotations}
            onProbe={session.handleProbe}
            probeResult={session.probeResult}
            onConflictClick={handleConflictClick}
          />

          <div className={focused || !panelOpen ? 'hidden' : 'flex max-md:absolute max-md:inset-y-0 max-md:right-0 max-md:z-20 max-md:shadow-xl'}>
            {editSession ? (
              <FinalMaskEditorPanel
                editSession={editSession}
                lockedIds={lockedIds}
                onToggleLock={handleToggleEditLock}
                classes={project.classes}
                width={session.imageSize.width}
                height={session.imageSize.height}
                saving={savingReview}
                onSelectClass={handleSelectEditClass}
                onSelectRegion={handleSelectEditRegion}
                onChangeRegion={handleChangeEditRegion}
                onToggleRegionVisible={handleToggleEditRegionVisible}
                onDeleteRegion={handleDeleteEditRegion}
                onToggleMasksVisible={handleToggleEditMasksVisible}
                onChangeOpacity={handleChangeEditOpacity}
                onChangeBrushSize={handleChangeEditBrushSize}
                onCancelEdit={handleCancelEdit}
              />
            ) : (
              <ReviewPanel
                mode={mode}
                setMode={setMode}
                raters={session.annotations}
                incompleteAnnotations={session.incompleteAnnotations}
                raterMaskPixels={session.raterMaskPixels}
                includedUserIds={session.includedUserIds}
                onToggleRater={session.handleToggleRater}
                onSelectAllRaters={session.handleSelectAllRaters}
                threshold={threshold}
                setThreshold={setThreshold}
                saving={savingReview}
                analysis={analysis}
                filterSmallDisagreements={filterSmallDisagreements}
                onToggleFilterSmallDisagreements={setFilterSmallDisagreements}
                minDisagreementAreaPx={minDisagreementAreaPx}
                onChangeMinDisagreementAreaPx={setMinDisagreementAreaPx}
                visibleUserIds={session.visibleUserIds}
                onToggleVisibility={session.toggleVisibility}
                onFocusRegion={(region) => viewportRef.current?.focusRegion(region)}
                showHatching={showHatching}
                setShowHatching={setShowHatching}
                classes={project.classes}
                activeClassId={project.activeClassId}
                setActiveClassId={project.setActiveClassId}
                classStats={session.classStats}
                workPixelCount={session.workPixelCount}
                isolatedData={session.isolatedData}
                onExportPng={decisionAndExport.handleExportPng}
                onExportJson={decisionAndExport.handleExportJson}
                onExportApprovedPng={decisionAndExport.handleExportApprovedPng}
                onExportApprovedJson={decisionAndExport.handleExportApprovedJson}
                onExportApprovedPair={decisionAndExport.handleExportApprovedPair}
                approvedFinalMask={session.finalMask}
                reviewStatus={currentReview?.status || 'unlabeled'}
                finalMaskHistory={session.finalMaskHistory}
                exporting={session.exporting}
                exportingApproved={decisionAndExport.exportingApproved}
                canExport={canUseMask}
                decisionPanel={currentReview && (
                  <ReviewDecision
                    key={`${selectedImageId}:${currentReview.version}:${currentReview.snapshot}`}
                    review={currentReview}
                    saving={savingReview || !session.workerReady}
                    raters={session.annotations}
                    includedCount={session.includedUserIds.size}
                    meetsMinRaters={controller.meetsMinRaters}
                    validRaterCount={controller.validRaterCount}
                    minSegmentationRaters={controller.minSegmentationRaters}
                    finalMask={session.finalMask}
                    draftFinalMask={session.draftFinalMask}
                    finalMaskHistory={session.finalMaskHistory}
                    onStartEdit={startEditFinalMask}
                  />
                )}
              />
            )}
          </div>
        </div>

        <ReviewActions
          key={selectedImageId + ':' + currentReview?.version}
          hasPrevious={project.currentIndex > 0}
          onPrevious={() => safeSelectImage(project.filteredImages[project.currentIndex - 1]._id)}
          hasNext={Boolean(project.nextPending)}
          count={mode !== 'preview' && !editSession ? analysis?.total : null}
          status={status}
          review={currentReview}
          saving={savingReview}
          canUseMask={canUseMask}
          meetsMinRaters={controller.meetsMinRaters}
          validRaterCount={controller.validRaterCount}
          minSegmentationRaters={controller.minSegmentationRaters}
          editSession={editSession}
          finalMask={session.finalMask}
          draftFinalMask={session.draftFinalMask}
          onDraft={saveOrOpenDraft}
          onDecision={decisionAndExport.saveDecision}
        />
      </div>
    </div>
  );
}

export default function SegmentationReview() {
  return (
    <SegmentationQueryProvider>
      <SegmentationReviewInner />
    </SegmentationQueryProvider>
  );
}
