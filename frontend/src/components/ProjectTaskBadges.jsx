import { TASK_TYPE_META, getProjectTaskTypes } from '../utils/projectTaskTypes';

export default function ProjectTaskBadges({ project, taskTypes, compact = false, className = '' }) {
  const list = Array.isArray(taskTypes) && taskTypes.length > 0
    ? taskTypes.filter((type) => Boolean(TASK_TYPE_META[type]))
    : getProjectTaskTypes(project);

  return (
    <span className={`inline-flex flex-wrap items-center gap-1 ${className}`}>
      {list.map((type) => {
        const meta = TASK_TYPE_META[type];
        return (
          <span
            key={type}
            className={`inline-flex items-center px-1.5 py-0.5 rounded border font-medium leading-tight ${
              compact ? 'text-[10px]' : 'text-[11px]'
            } ${meta.badgeClass}`}
          >
            {compact ? meta.shortLabel : meta.label}
          </span>
        );
      })}
    </span>
  );
}
