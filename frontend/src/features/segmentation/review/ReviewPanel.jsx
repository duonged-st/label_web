import { useState } from 'react';
import { ChevronLeft, ChevronRight, Download, Eye, EyeOff, LocateFixed, Sliders, Filter, FileText, Loader2, AlertTriangle, ShieldCheck } from 'lucide-react';
import { ALL_CLASSES_ID, formatAgreement, isEmptyMaskAnnotation, isExplicitNegativeAnnotation, raterStyle } from '../utils/consensus';
import { filterDisagreementRegions } from '../utils/reviewAgreement';

const percent = value => Number.isFinite(value) ? (value * 100).toLocaleString('vi-VN', { maximumFractionDigits: 1 }) + '%' : '—';

const SOURCE_TYPE_LABELS = {
  consensus: 'Đồng thuận',
  single_rater: 'Cá nhân đã chọn',
  edited_consensus: 'Chỉnh sửa từ đồng thuận',
  edited_single_rater: 'Chỉnh sửa từ cá nhân',
  edited_final: 'Chỉnh sửa lại Final Mask'
};

export default function ReviewPanel({
  mode,
  setMode,
  raters = [], // array of { userId, username, revision, updatedAt, annotationState }
  incompleteAnnotations = [],
  raterMaskPixels = null,
  includedUserIds = new Set(),
  onToggleRater,
  onSelectAllRaters,
  threshold = 0.7,
  setThreshold,
  analysis,
  filterSmallDisagreements = false,
  onToggleFilterSmallDisagreements,
  minDisagreementAreaPx = 25,
  onChangeMinDisagreementAreaPx,
  visibleUserIds,
  onToggleVisibility,
  onFocusRegion,
  saving,
  showHatching = false,
  setShowHatching,
  classes = [],
  activeClassId = null,
  setActiveClassId,
  classStats = [], // array of { classId, any, majority, conflict }
  workPixelCount = 1,
  isolatedData = null, // { perUser: [...] }
  onExportPng,
  onExportJson,
  onExportApprovedPng,
  onExportApprovedJson,
  onExportApprovedPair,
  approvedFinalMask = null,
  reviewStatus = 'unlabeled',
  finalMaskHistory = [],
  exporting = false,
  exportingApproved = false,
  canExport,
  decisionPanel
}) {
  const R = includedUserIds.size;
  const totalRaters = raters.length;
  const isRaterEmpty = (rater) => isEmptyMaskAnnotation(rater, raterMaskPixels ? raterMaskPixels[rater.userId] : null);
  const includedRaters = raters.filter((r) => includedUserIds.has(r.userId));
  const includedNegativeCount = includedRaters.filter(isExplicitNegativeAnnotation).length;
  const includedEmptyNonNegativeCount = includedRaters.filter((r) => !isExplicitNegativeAnnotation(r) && isRaterEmpty(r)).length;
  const hasNegativeDisagreement = includedNegativeCount > 0 && includedNegativeCount < includedRaters.length;
  const hasMixedEmptyVotes = includedEmptyNonNegativeCount > 0 && (includedEmptyNonNegativeCount + includedNegativeCount) < includedRaters.length;

  // Build rater index map for styling
  const raterIndexMap = new Map();
  raters.forEach((r, idx) => raterIndexMap.set(r.userId, idx));

  // Dynamic explanation for threshold
  const getThresholdNote = () => {
    if (R <= 1) return 'Cần ít nhất 2 người gán để phát hiện xung đột.';
    const k = Math.ceil(threshold * R);
    if (k <= 1) return 'Không có phiếu dương nào dưới ngưỡng cảnh báo.';
    return `Gạch vàng khi một nhãn nhận từ 1 đến ${k - 1} phiếu. PNG chỉ giữ nhãn có trên ${R / 2} phiếu.`;
  };

  const isAllClasses = mode === 'consensus' && activeClassId === ALL_CLASSES_ID;
  const active = isAllClasses ? null : classes.find(cls => cls.id === activeClassId);
  const visible = visibleUserIds.length;
  const marked = new Set(classStats.filter(item => item.any).map(item => item.classId));
  const { regions: displayedRegions, hiddenCount: hiddenRegionCount } = filterDisagreementRegions(
    analysis?.regions || [],
    { enabled: filterSmallDisagreements, minAreaPx: minDisagreementAreaPx }
  );
  const [regionCursor, setRegionCursor] = useState(-1);
  const navigateRegion = (delta) => {
    if (!displayedRegions.length) return;
    const base = regionCursor >= 0 && regionCursor < displayedRegions.length ? regionCursor : (delta > 0 ? -1 : 0);
    const next = (base + delta + displayedRegions.length) % displayedRegions.length;
    setRegionCursor(next);
    onFocusRegion(displayedRegions[next]);
  };
  return (
    <aside className="w-72 xl:w-80 2xl:w-[330px] h-full bg-white dark:bg-gray-900 border-l border-gray-200 dark:border-gray-700 text-sm text-gray-900 dark:text-gray-100 overflow-y-auto">
      {mode !== 'preview' && (
        <div className="px-4 pt-4 pb-3">
          <label htmlFor="review-label" className="block font-bold text-base mb-2">Nhãn đang xem</label>
          <div className="relative">
            {isAllClasses ? (
              <span
                className="absolute left-3 top-1/2 -translate-y-1/2 rounded-full w-3.5 h-3.5 pointer-events-none"
                style={{ background: 'conic-gradient(#ef4444, #eab308, #22c55e, #3b82f6, #a855f7, #ef4444)' }}
              />
            ) : (
              <span style={{ backgroundColor: active?.color }} className="absolute left-3 top-1/2 -translate-y-1/2 rounded-full w-3.5 h-3.5 pointer-events-none" />
            )}
            <select
              id="review-label"
              value={isAllClasses ? ALL_CLASSES_ID : (activeClassId ?? '')}
              onChange={(e) => setActiveClassId(e.target.value === ALL_CLASSES_ID ? ALL_CLASSES_ID : Number(e.target.value))}
              className="pl-9 pr-2 py-2 w-full font-medium bg-white dark:bg-gray-800 rounded-md border border-gray-300 dark:border-gray-600 text-gray-900 dark:text-gray-100"
            >
              {mode === 'consensus' && (
                <option value={ALL_CLASSES_ID}>Tất cả nhãn</option>
              )}
              {classes.map(cls => <option key={cls.id} value={cls.id}>{cls.name}{marked.size > 1 && marked.has(cls.id) ? ' •' : ''}</option>)}
            </select>
          </div>
          {isAllClasses ? (
            <p className="mt-2 text-xs text-gray-600 dark:text-gray-400">
              Hiển thị đồng thời tất cả mask theo màu nhãn. Vùng trùng hoặc bằng phiếu được gạch chéo trắng/đen. Chọn từng nhãn để xem phân tích Dice/IoU chi tiết.
            </p>
          ) : marked.size > 1 && (
            <p className="mt-2 text-xs text-gray-600 dark:text-gray-400">Đang xem một nhãn. Khi duyệt, Final Mask sẽ gộp tất cả nhãn theo các phiếu đã chọn.</p>
          )}
        </div>
      )}
      <section className="mx-4 border-y border-gray-200 dark:border-gray-700 py-3">
        <div className="flex justify-between items-center mb-1">
          <h2 className="font-bold text-base">Người gán ({R}/{totalRaters})</h2>
          {totalRaters > 1 && <button disabled={saving} onClick={onSelectAllRaters} className="text-xs text-blue-600 dark:text-blue-400 hover:underline">{R === totalRaters ? 'Bỏ chọn' : 'Chọn tất cả'}</button>}
        </div>
        <div className="divide-y divide-gray-100 dark:divide-gray-800 max-h-52 overflow-y-auto">
          {raters.map((rater, i) => {
            const id = rater.userId;
            const included = includedUserIds.has(id);
            const shown = visibleUserIds.includes(id);
            const name = rater.username || 'Người gán ' + (i + 1);
            const toggleText = (shown ? 'Ẩn mask ' : 'Hiện mask ') + name;
            return (
              <div key={id} className="flex items-center gap-2 py-1.5">
                <label className="flex items-center gap-3 min-w-0 flex-1 cursor-pointer" title={name + ' · v' + rater.revision}>
                  <input type="checkbox" aria-label={'Tính phiếu ' + name} className="accent-blue-600 w-4 h-4 shrink-0" checked={included} disabled={saving} onChange={() => onToggleRater(id)} />
                  <span className="w-7 h-7 flex items-center justify-center rounded-full bg-gray-200 dark:bg-gray-700 font-medium shrink-0"
                    style={mode === 'isolated' ? {backgroundColor: raterStyle(i).color, color: 'white'} : undefined}>{name[0].toUpperCase()}</span>
                  <span className="truncate">{name}{isExplicitNegativeAnnotation(rater) ? ' · Âm tính' : isRaterEmpty(rater) ? ' · Rỗng' : ''}</span>
                </label>
                {mode !== 'preview' && (
                  <button title={toggleText} aria-label={toggleText} disabled={!included} onClick={() => onToggleVisibility(id)}
                    className="p-1 hover:text-blue-600 dark:hover:text-blue-400 disabled:opacity-30">{shown ? <Eye size={18}/> : <EyeOff size={18}/>}</button>
                )}
              </div>
            );
          })}
        </div>
        {R > visible && mode !== 'preview' && (
          <p className="text-xs text-amber-800 dark:text-amber-300 mt-2">Đang hiện {visible}/{R} mask. Điểm và kết quả duyệt vẫn tính đủ {R} phiếu.</p>
        )}
        {!R && <p className="text-gray-500 text-xs mt-2">{totalRaters ? 'Chọn người gán để tính đồng thuận.' : 'Chưa có bản gán hoàn thành.'}</p>}
        {R === 1 && (
          <div className="mt-2.5 p-2 bg-amber-50 border border-amber-200 rounded text-[11px] text-amber-800 flex items-start gap-1.5">
            <AlertTriangle size={14} className="shrink-0 text-amber-600 mt-0.5" />
            <span>Cần ≥ 2 người để đánh giá đồng thuận. Hiện chỉ có 1 người được chọn.</span>
          </div>
        )}

        {hasNegativeDisagreement && (
          <div className="mt-2.5 p-2 bg-amber-50 border border-amber-200 rounded text-[11px] text-amber-900 flex items-start gap-1.5">
            <AlertTriangle size={14} className="shrink-0 text-amber-600 mt-0.5" />
            <span>Có bất đồng giữa {includedNegativeCount} phiếu xác nhận âm tính và phiếu khoanh vùng trong tổng R={R}. Theo quy tắc đa số &gt; 50%, pixel chỉ đạt khi số phiếu vùng &gt; {R / 2}.</span>
          </div>
        )}

        {hasMixedEmptyVotes && (
          <div className="mt-2.5 p-2 bg-amber-50 border border-amber-200 rounded text-[11px] text-amber-800 flex items-start gap-1.5">
            <AlertTriangle size={14} className="shrink-0 text-amber-600 mt-0.5" />
            <span>Đang tính {includedEmptyNonNegativeCount} phiếu rỗng vào tổng R={R}. Với 2 người, vùng chỉ 1 người tô đạt đúng 50% sẽ bị bỏ khỏi PNG đồng thuận.</span>
          </div>
        )}

        {incompleteAnnotations.length > 0 && (
          <p className="mt-2 text-[11px] text-gray-500">
            Có {incompleteAnnotations.length} bản gán chưa hoàn thành (chỉ có ROI hoặc mask rỗng) không được tính vào đồng thuận.
          </p>
        )}
      </section>

      {mode !== 'preview' && R >= 2 && (
        <>
          <section className="mx-4 border-b border-gray-200 dark:border-gray-700 py-3">
            <h2 className="font-bold text-base">Độ đồng thuận</h2>
            {isAllClasses ? (
              <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                Đang tổng hợp không trùng lặp trên tất cả nhãn. Chọn từng nhãn cụ thể để xem chỉ số Dice/IoU theo cặp.
              </p>
            ) : (
              <>
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-1" title="Bỏ qua các cặp cùng để trống nhãn này">
                  Trung bình theo cặp{analysis?.scaled ? ' · Ảnh thu nhỏ' : ''}
                </p>
                <div className="grid grid-cols-2 divide-x dark:divide-gray-700 mt-2">
                  {['dice','iou'].map(key => <div key={key} className="pl-3">
                    <div className="text-gray-600 dark:text-gray-400">{key === 'iou' ? 'IoU' : 'Dice'}</div>
                    <strong className="text-xl">{percent(analysis?.[key])}</strong>
                  </div>)}
                </div>
                {analysis?.pairs === 0 && <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">Không có mask cho nhãn này.</p>}
              </>
            )}
            <div
              className="mt-2.5 flex items-center justify-between gap-2 rounded-md border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800/60 px-2.5 py-2 text-xs"
              title="Tỷ lệ diện tích bất đồng = số pixel bất đồng / số pixel thuộc hợp các mask đang xét × 100"
              data-testid="disagreement-area-ratio"
            >
              <span className="text-gray-600 dark:text-gray-300">Tỷ lệ diện tích bất đồng</span>
              <strong className={`tabular-nums text-sm ${
                Number.isFinite(analysis?.disagreementRatio) && analysis.disagreementRatio > 0
                  ? 'text-amber-700 dark:text-amber-300'
                  : 'text-emerald-700 dark:text-emerald-300'
              }`}>
                {percent(analysis?.disagreementRatio)}
              </strong>
            </div>
            {isAllClasses && analysis?.unionPixels === 0 && (
              <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">Chưa có pixel mask nào.</p>
            )}
          </section>
          <section className="px-4 pt-3 pb-1">
            <div className="flex items-center justify-between gap-2 mb-2">
              <h2 className="font-bold text-base">
                Vùng bất đồng{' '}
                <span className="rounded bg-amber-100 dark:bg-amber-900/60 px-2 text-amber-900 dark:text-amber-200 text-sm ml-1">
                  {analysis?.total ?? '…'}
                </span>
              </h2>
              {displayedRegions.length > 0 && (
                <div className="flex items-center gap-0.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => navigateRegion(-1)}
                    title="Vùng bất đồng trước"
                    aria-label="Vùng bất đồng trước"
                    className="p-1 rounded border border-gray-200 dark:border-gray-700 hover:bg-gray-100 dark:hover:bg-gray-800"
                  >
                    <ChevronLeft size={14} />
                  </button>
                  <button
                    type="button"
                    onClick={() => navigateRegion(1)}
                    title="Vùng bất đồng tiếp"
                    aria-label="Vùng bất đồng tiếp"
                    className="p-1 rounded border border-gray-200 dark:border-gray-700 hover:bg-gray-100 dark:hover:bg-gray-800"
                  >
                    <ChevronRight size={14} />
                  </button>
                </div>
              )}
            </div>
            <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-gray-600 dark:text-gray-300">
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  aria-label="Lọc vùng bất đồng nhỏ"
                  checked={filterSmallDisagreements}
                  onChange={(e) => {
                    setRegionCursor(-1);
                    onToggleFilterSmallDisagreements?.(e.target.checked);
                  }}
                  className="accent-blue-600"
                />
                <span>Ẩn vùng nhỏ</span>
              </label>
              {filterSmallDisagreements && (
                <label className="inline-flex items-center gap-1">
                  <span>≥</span>
                  <input
                    type="number"
                    min={1}
                    step={1}
                    aria-label="Diện tích vùng bất đồng tối thiểu (px²)"
                    value={minDisagreementAreaPx}
                    onChange={(e) => {
                      const val = Math.max(1, Math.floor(Number(e.target.value) || 1));
                      setRegionCursor(-1);
                      onChangeMinDisagreementAreaPx?.(val);
                    }}
                    className="w-16 rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 px-1.5 py-0.5 text-xs tabular-nums"
                  />
                  <span>px²</span>
                </label>
              )}
            </div>
            {filterSmallDisagreements && hiddenRegionCount > 0 && (
              <p className="text-[11px] text-gray-500 dark:text-gray-400 mb-1.5">
                Đang hiển thị {displayedRegions.length}/{analysis?.regions?.length || 0} vùng (ẩn {hiddenRegionCount} vùng nhỏ; không đổi số liệu gốc).
              </p>
            )}
            <div className="space-y-1.5 max-h-44 overflow-y-auto" data-testid="disagreement-region-list">
              {displayedRegions.map((region, index) => (
                <button
                  key={index}
                  type="button"
                  onClick={() => {
                    setRegionCursor(index);
                    onFocusRegion(region);
                  }}
                  className={`flex items-center w-full gap-2 rounded-md px-3 py-2 border text-left ${
                    regionCursor === index
                      ? 'border-blue-400 bg-blue-50 dark:bg-blue-950/70'
                      : 'border-gray-200 dark:border-gray-700 hover:bg-blue-50 dark:hover:bg-blue-950/60 focus:bg-blue-100 dark:focus:bg-blue-950 focus:border-blue-300'
                  }`}
                >
                  <span className="tabular-nums shrink-0">{String(index + 1).padStart(2, '0')}</span>
                  <span className="truncate flex-1">{region.label}</span>
                  {Number.isFinite(region.fullArea) && (
                    <span className="text-[11px] text-gray-500 dark:text-gray-400 tabular-nums shrink-0">
                      {region.fullArea.toLocaleString('vi-VN')} px²
                    </span>
                  )}
                  {isAllClasses && region.classIds?.length > 0 && (
                    <span className="flex items-center gap-0.5 shrink-0">
                      {region.classIds.slice(0, 4).map((cid) => {
                        const c = classes.find((item) => item.id === cid);
                        return (
                          <span
                            key={cid}
                            title={c?.name || `Lớp ${cid}`}
                            className="w-2.5 h-2.5 rounded-full border border-white/70"
                            style={{ backgroundColor: c?.color || '#9ca3af' }}
                          />
                        );
                      })}
                    </span>
                  )}
                  <LocateFixed className="shrink-0" size={16}/>
                </button>
              ))}
            </div>
            {filterSmallDisagreements && displayedRegions.length === 0 && (analysis?.total || 0) > 0 && (
              <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                Không có vùng hiển thị ≥ {minDisagreementAreaPx} px² (dữ liệu gốc vẫn có {analysis.total} vùng bất đồng).
              </p>
            )}
            {analysis?.total > analysis?.regions.length && <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">Hiện 30 vùng lớn nhất.</p>}
          </section>
        </>
      )}

      {decisionPanel}
      {mode === 'consensus' && <details className="border-b dark:border-gray-700">
        <summary className="cursor-pointer px-4 py-3 font-medium">Cảnh báo và thống kê theo nhãn</summary>
      {/* 2) Controls for Mode 3 */}
      {mode === 'consensus' && (
        <div className="p-3 border-b border-gray-200 dark:border-gray-700 space-y-3">
          <div className="flex items-center gap-1.5 font-semibold text-gray-800 dark:text-gray-200 text-xs">
            <Sliders size={14} className="text-blue-600 dark:text-blue-400" />
            <span>Tham số đồng thuận</span>
          </div>

          <div>
            <div className="flex justify-between text-xs mb-1">
              <span className="text-gray-600 dark:text-gray-400">Ngưỡng cảnh báo (gạch vàng)</span>
              <span className="font-semibold text-blue-700 dark:text-blue-400">{Math.round(threshold * 100)}%</span>
            </div>
            <input
              type="range"
              min="0.5"
              max="1.0"
              step="0.05"
              value={threshold}
              onChange={(e) => setThreshold(parseFloat(e.target.value))}
              className="w-full accent-blue-600"
            />
            <p className="mt-1 text-[11px] text-gray-500 dark:text-gray-400 leading-tight">
              {getThresholdNote()}
            </p>
          </div>

          <label className="flex items-center gap-2 text-xs text-gray-700 dark:text-gray-300 cursor-pointer pt-1">
            <input
              type="checkbox"
              checked={showHatching}
              onChange={(e) => setShowHatching(e.target.checked)}
              className="accent-blue-600 rounded"
            />
            <span>Hiện họa tiết gạch chéo vùng xung đột</span>
          </label>
        </div>
      )}

      {/* 3) Per-class stats (in Mode 3) */}
      {mode === 'consensus' && (
        <div className="p-3 border-b border-gray-200 dark:border-gray-700 flex-1">
          <div className="flex items-center justify-between mb-2">
            <span className="font-semibold text-gray-800 dark:text-gray-200 text-xs">Thống kê theo nhãn</span>
            <span className="text-[10px] text-gray-400">Click nhãn để soi chi tiết</span>
          </div>

          {classStats.length === 0 ? (
            <p className="text-xs text-gray-400 italic">Không có vùng gán nhãn nào.</p>
          ) : (
            <div className="space-y-1">
              {classStats.map((item) => {
                const cls = classes.find((c) => c.id === item.classId);
                const majPct = workPixelCount > 0 ? ((item.majority / workPixelCount) * 100).toFixed(1) : 0;
                const confPct = workPixelCount > 0 ? ((item.conflict / workPixelCount) * 100).toFixed(1) : 0;

                return (
                  <div
                    key={item.classId}
                    onClick={() => {
                      setActiveClassId(item.classId);
                      setMode('isolated');
                    }}
                    className="p-1.5 rounded border border-gray-100 dark:border-gray-800 hover:border-blue-300 dark:hover:border-blue-600 hover:bg-blue-50/50 dark:hover:bg-blue-950/40 cursor-pointer transition-colors"
                  >
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: cls?.color || '#6b7280' }}
                        />
                        <span className="font-medium text-xs truncate text-gray-800">
                          {cls?.name || `Lớp ${item.classId}`}
                        </span>
                      </div>
                      <Filter size={12} className="text-gray-400 hover:text-blue-600" />
                    </div>

                    <div className="flex items-center justify-between mt-1 text-[11px] text-gray-500">
                      <span>Đa số: <strong className="text-gray-700">{majPct}%</strong></span>
                      {item.conflict > 0 && (
                        <span className="text-amber-600 font-medium">Xung đột: {confPct}%</span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      </details>}
      {mode === 'isolated' && (
        <div className="p-4 border-b">
          {/* Rater Agreement Table */}
          <div>
            <span className="block font-semibold text-xs text-gray-800 mb-1.5">
              So sánh Dice / IoU
            </span>
            <p className="mb-2 text-[11px] text-gray-500">Mỗi người so với đa số những người còn lại, theo nhãn đang chọn.</p>
            {isolatedData?.perUser?.length > 0 ? (
              <div className="overflow-x-auto border border-gray-200 rounded text-[11px]">
                <table aria-label="So sánh Dice và IoU" className="w-full text-left divide-y divide-gray-200">
                  <thead className="bg-gray-50 text-gray-600">
                    <tr>
                      <th className="p-1.5">Người</th>
                      <th title="Dice = 2 × phần trùng / tổng diện tích hai mask" className="p-1.5 text-right">Dice</th>
                      <th title="IoU = phần trùng / phần gộp hai mask" className="p-1.5 text-right">IoU</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100 font-mono">
                    {isolatedData.perUser.map((u) => {
                      const rIdx = raterIndexMap.get(u.userId) ?? 0;
                      const st = raterStyle(rIdx);
                      // Keep equivalent warnings: IoU < 70% corresponds to Dice < 82.35…%.
                      const isLowAgreement = Number.isFinite(u.iou) && u.iou < 0.7;

                      return (
                        <tr key={u.userId} className="hover:bg-gray-50">
                          <td className="p-1.5 font-sans flex items-center gap-1 truncate max-w-[90px]">
                            <span
                              className="w-2 h-2 rounded-full shrink-0"
                              style={{ backgroundColor: st.color }}
                            />
                            <span className="truncate">{u.username}</span>
                          </td>
                          <td className={`p-1.5 text-right font-semibold ${isLowAgreement ? 'text-red-600' : 'text-gray-700'}`}>
                            {formatAgreement(u.dice)}
                          </td>
                          <td
                            className={`p-1.5 text-right font-semibold ${
                              isLowAgreement ? 'text-red-600' : 'text-gray-700'
                            }`}
                          >
                            {formatAgreement(u.iou)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-xs text-gray-400 italic">Không có dữ liệu so sánh.</p>
            )}
            <p className="mt-2 text-[10px] text-gray-400">“—”: chưa đủ người so sánh hoặc cả hai mask rỗng.</p>
          </div>
        </div>
      )}

      <details className="border-b">
        <summary className="px-4 py-3 cursor-pointer font-medium">Xuất dữ liệu và lịch sử Final Mask</summary>
      <div className="p-3 border-t border-gray-200 bg-gray-50 space-y-3">
        <div className="rounded border border-emerald-200 bg-emerald-50/70 p-2.5 space-y-2" data-testid="approved-export-section">
          <div className="flex items-center justify-between gap-1">
            <span className="flex items-center gap-1.5 text-xs font-bold text-emerald-900">
              <ShieldCheck size={14} className="text-emerald-700 shrink-0" />
              <span>Bản đã duyệt (chính thức)</span>
            </span>
            {approvedFinalMask && (
              <span className="rounded bg-emerald-700 px-1.5 py-0.5 text-[10px] font-mono font-semibold text-white">
                v{approvedFinalMask.version}
              </span>
            )}
          </div>

          {approvedFinalMask ? (
            <>
              <div className="text-[11px] text-emerald-900 space-y-0.5 leading-tight">
                <div>Nguồn: <strong>{SOURCE_TYPE_LABELS[approvedFinalMask.sourceType] || approvedFinalMask.sourceType}</strong></div>
                <div>Duyệt bởi: {approvedFinalMask.reviewerName} · {new Date(approvedFinalMask.approvedAt).toLocaleString('vi-VN')}</div>
                <div className="text-[10px] text-emerald-800">Không phụ thuộc checkbox người gán hay ngưỡng cảnh báo trên giao diện.</div>
              </div>
              <button
                type="button"
                onClick={onExportApprovedPng}
                disabled={exportingApproved}
                className="w-full flex items-center justify-center gap-1.5 rounded bg-emerald-700 hover:bg-emerald-800 text-white px-3 py-2 text-xs font-medium disabled:opacity-40 shadow-sm"
              >
                {exportingApproved ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
                <span>Tải PNG đã duyệt (16-bit)</span>
              </button>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={onExportApprovedJson}
                  disabled={exportingApproved}
                  className="flex items-center justify-center gap-1 rounded border border-emerald-300 bg-white hover:bg-emerald-50 text-emerald-900 px-2 py-1.5 text-[11px] font-medium disabled:opacity-40"
                >
                  <FileText size={13} />
                  <span>JSON đã duyệt</span>
                </button>
                <button
                  type="button"
                  onClick={onExportApprovedPair}
                  disabled={exportingApproved}
                  className="flex items-center justify-center gap-1 rounded border border-emerald-300 bg-white hover:bg-emerald-50 text-emerald-900 px-2 py-1.5 text-[11px] font-medium disabled:opacity-40"
                  title="Tải đồng bộ PNG 16-bit và JSON cùng một phiên bản"
                >
                  <Download size={13} />
                  <span>PNG + JSON</span>
                </button>
              </div>
            </>
          ) : (
            <p className="text-[11px] text-gray-600 leading-snug">
              {reviewStatus === 'approved'
                ? 'Ảnh được duyệt trước khi có Final Mask độc lập. Hãy nhấn Duyệt lại để tạo bản chính thức.'
                : finalMaskHistory.some((item) => item.status === 'stale')
                  ? 'Bản duyệt cũ đã lỗi thời do annotation nguồn thay đổi. Không thể xuất bản cũ dưới danh nghĩa bản hiện hành.'
                  : 'Cần phê duyệt ảnh để tạo Final Mask chính thức trước khi tải bản đã duyệt.'}
            </p>
          )}
        </div>

        <div className="space-y-2 pt-1 border-t border-gray-200" data-testid="reference-export-section">
          <span className="block text-xs font-semibold text-gray-700">Bản tham khảo (lựa chọn hiện tại)</span>

          <button
            type="button"
            onClick={onExportPng}
            disabled={exporting || !canExport}
            className="w-full flex items-center justify-center gap-1.5 rounded bg-blue-600 hover:bg-blue-700 text-white px-3 py-2 text-xs font-medium disabled:opacity-40 shadow-sm"
            title="Xuất mask 16-bit tham khảo theo các checkbox người gán đang chọn"
          >
            {exporting ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
            <span>Tải PNG tham khảo (16-bit)</span>
          </button>

          <button
            type="button"
            onClick={onExportJson}
            disabled={exporting || !canExport}
            className="w-full flex items-center justify-center gap-1.5 rounded border border-gray-300 bg-white hover:bg-gray-50 text-gray-700 px-3 py-1.5 text-xs font-medium disabled:opacity-40"
            title="Xuất báo cáo JSON tham khảo gồm thống kê đồng thuận và độ tương đồng của lựa chọn hiện tại"
          >
            <FileText size={14} />
            <span>Báo cáo tham khảo JSON</span>
          </button>

          <p className="text-[10px] text-gray-500 leading-tight">
            Bản tham khảo tính từ lựa chọn hiện tại trên giao diện (quy tắc đa số &gt; 50%, nền = 0, bỏ qua ROI chưa chuyển mask) và không phải dữ liệu đã duyệt.
          </p>
        </div>
      </div>
      </details>
    </aside>
  );
}
