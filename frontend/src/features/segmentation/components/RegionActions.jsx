import { Eye, EyeOff, Lock, LockOpen, Trash2 } from 'lucide-react';

export default function RegionActions({ region, index, disabled, locked, onToggleLock, onToggleVisible, onDelete }) {
  const actions = [
    [region.visible ? 'Ẩn' : 'Hiện', region.visible ? Eye : EyeOff, onToggleVisible, 'hover:text-blue-600'],
    [locked ? 'Mở khóa' : 'Khóa', locked ? Lock : LockOpen, onToggleLock, locked ? 'text-blue-700 bg-blue-100' : 'hover:text-blue-600'],
    ['Xóa', Trash2, onDelete, 'enabled:hover:text-red-600', locked]
  ];
  return actions.map(([name, icon, run, style, blocked]) => {
    const Icon = icon;
    const label = `${name} vùng ${index + 1}`;
    return (
      <button key={name} type="button" title={label} aria-label={label}
        disabled={disabled || blocked}
        onClick={() => run(region.id)}
        className={`shrink-0 rounded p-1 text-gray-500 disabled:opacity-40 ${style}`}>
        <Icon size={14} />
      </button>
    );
  });
}
