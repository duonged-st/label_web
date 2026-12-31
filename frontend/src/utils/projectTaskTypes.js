export const PROJECT_TASK_TYPES = Object.freeze(['classification', 'segmentation']);

export const TASK_TYPE_META = Object.freeze({
  classification: {
    label: 'Classification',
    shortLabel: 'Cls',
    badgeClass: 'bg-blue-50 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-700'
  },
  segmentation: {
    label: 'Segmentation',
    shortLabel: 'Seg',
    badgeClass: 'bg-emerald-50 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-700'
  }
});

export function getProjectTaskTypes(project) {
  const raw = project?.taskTypes;
  if (Array.isArray(raw) && raw.length > 0) {
    const valid = new Set();
    for (const item of raw) {
      if (typeof item !== 'string') continue;
      const normalized = item.trim().toLowerCase();
      if (PROJECT_TASK_TYPES.includes(normalized)) {
        valid.add(normalized);
      }
    }
    if (valid.size > 0) {
      return PROJECT_TASK_TYPES.filter((type) => valid.has(type));
    }
  }
  return [...PROJECT_TASK_TYPES];
}

export function hasTaskType(project, type) {
  return getProjectTaskTypes(project).includes(type);
}

export function getDefaultTaskType(project) {
  return getProjectTaskTypes(project)[0] || 'classification';
}

export function matchesTaskTypeFilter(project, filter) {
  if (!filter || filter === 'all') return true;
  return hasTaskType(project, filter);
}

export function toggleTaskTypeSelection(current, type) {
  const set = new Set(Array.isArray(current) ? current : []);
  if (set.has(type)) {
    if (set.size <= 1) return Array.from(set);
    set.delete(type);
  } else {
    set.add(type);
  }
  return PROJECT_TASK_TYPES.filter((item) => set.has(item));
}
