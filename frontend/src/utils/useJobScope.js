import { useMemo } from 'react';
import { useLocation } from 'react-router-dom';

// Narrow an already authorized image list without putting job-specific data in the project cache.
export function useJobScope(projectId) {
  const { state } = useLocation();
  return useMemo(() => {
    if (!projectId || state?.projectId !== projectId || !Array.isArray(state.imageIds)) return null;
    const ids = new Set(state.imageIds);
    return { title: state.title, submission: state.submission, total: ids.size, filter: rows => rows.filter(row => ids.has(row._id)) };
  }, [projectId, state]);
}
