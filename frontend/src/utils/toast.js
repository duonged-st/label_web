import { toast as sonner } from 'sonner';

const DEFAULT_DURATION = {
  success: 3200,
  info: 3200,
  warning: 4200,
  error: 4800,
  loading: Infinity
};

function normalizeDuration(type, options = {}) {
  if (options.duration !== undefined) {
    return options.duration === 0 ? Infinity : options.duration;
  }
  return DEFAULT_DURATION[type] ?? 3200;
}

function show(type, message, options = {}) {
  const text = String(message || '').trim();
  if (!text) return null;
  const fn = sonner[type] || sonner.info;
  return fn(text, { ...options, duration: normalizeDuration(type, options) });
}

export const toast = {
  success: (message, options) => show('success', message, options),
  error: (message, options) => show('error', message, options),
  warning: (message, options) => show('warning', message, options),
  info: (message, options) => show('info', message, options),
  loading: (message, options) => show('loading', message, { duration: Infinity, ...options }),
  update: (id, { type = 'info', message = '', duration } = {}) => {
    if (!id) return null;
    const text = String(message || '').trim();
    if (!text) return null;
    const fn = sonner[type] || sonner.info;
    return fn(text, { id, duration: normalizeDuration(type, { duration }) });
  },
  dismiss: (id) => sonner.dismiss(id),
  clear: () => sonner.dismiss()
};
