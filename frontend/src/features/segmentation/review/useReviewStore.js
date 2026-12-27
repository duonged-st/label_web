import { create } from 'zustand';

const INITIAL_REVIEW_STATE = {
  selectedImageId: '',
  mode: 'consensus',
  threshold: 0.7,
  fillOpacity: 0.7,
  showHatching: false,
  reload: 0,
  savingReview: false,
  error: '',
  status: 'Chọn dataset và ảnh để bắt đầu duyệt.',
  filterMinTwoRaters: false,
  filterSmallDisagreements: false,
  minDisagreementAreaPx: 25,
  reviewFilter: 'all',
  conflictOnly: false,
  search: '',
  editSession: null
};

export const useReviewStore = create((set) => ({
  ...INITIAL_REVIEW_STATE,
  setSelectedImageId: (selectedImageId) => set({ selectedImageId }),
  setMode: (mode) => set({ mode }),
  setThreshold: (threshold) => set({ threshold }),
  setFillOpacity: (fillOpacity) => set({ fillOpacity }),
  setShowHatching: (showHatching) => set({ showHatching }),
  triggerReload: () => set((state) => ({ reload: state.reload + 1 })),
  setSavingReview: (savingReview) => set({ savingReview }),
  setError: (error) => set({ error }),
  setStatus: (status) => set({ status }),
  setFilterMinTwoRaters: (filterMinTwoRaters) => set({ filterMinTwoRaters }),
  setFilterSmallDisagreements: (filterSmallDisagreements) => set({ filterSmallDisagreements }),
  setMinDisagreementAreaPx: (minDisagreementAreaPx) => set({ minDisagreementAreaPx }),
  setReviewFilter: (reviewFilter) => set({ reviewFilter }),
  setConflictOnly: (conflictOnly) => set({ conflictOnly }),
  setSearch: (search) => set({ search }),
  updateEditSession: (updater) => set((state) => ({
    editSession: typeof updater === 'function' ? updater(state.editSession) : updater
  })),
  reset: () => set(INITIAL_REVIEW_STATE)
}));
