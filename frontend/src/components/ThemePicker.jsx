import { ChevronDown, Monitor, Moon, Sun } from 'lucide-react';
import { useTheme } from '../utils/theme';

const choices = {
  light: { icon: Sun, label: 'Sáng' },
  dark: { icon: Moon, label: 'Tối' },
  system: { icon: Monitor, label: 'Hệ thống' },
};

export default function ThemePicker({ compact = false }) {
  const { mode, choose } = useTheme();
  const { icon: Icon, label } = choices[mode];
  return (
    <label title={`Giao diện: ${label}`}
      className={`relative flex h-9 items-center gap-3 rounded-md bg-white px-3 text-sm text-gray-700 hover:bg-gray-100 focus-within:ring-2 focus-within:ring-blue-500 ${compact ? 'lg:justify-center lg:px-0' : ''}`}>
      <Icon size={19} aria-hidden="true" />
      <span className={`flex flex-1 items-center gap-2 ${compact ? 'lg:hidden' : ''}`}>
        Giao diện <span className="ml-auto text-xs text-gray-500">{label}</span>
        <ChevronDown size={14} aria-hidden="true" />
      </span>
      <select aria-label="Giao diện" value={mode} onChange={event => choose(event.target.value)}
        onKeyDown={event => event.stopPropagation()}
        className="absolute inset-0 h-full w-full cursor-pointer opacity-0">
        {Object.entries(choices).map(([value, item]) => (
          <option key={value} value={value}>{item.label}</option>
        ))}
      </select>
    </label>
  );
}
