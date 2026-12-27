import { create } from 'zustand';

const key = 'labelweb:theme';
const media = window.matchMedia('(prefers-color-scheme: dark)');

function applyTheme(value) {
  const mode = value === 'dark' || value === 'system' ? value : 'light';
  const dark = mode === 'system' ? media.matches : mode === 'dark';
  document.documentElement.dataset.theme = mode;
  document.documentElement.classList.toggle('dark', dark);
  return { mode, resolved: dark ? 'dark' : 'light' };
}

// Only the picker and toast host subscribe. Editors and routers stay mounted.
export const useTheme = create((set) => ({
  ...applyTheme(document.documentElement.dataset.theme),
  choose(mode) {
    const next = applyTheme(mode);
    set(next);
    try {
      localStorage.setItem(key, next.mode);
    } catch {
      // Keep the in-memory choice when browser storage is disabled.
    }
  },
}));

function onSystemChange() {
  if (useTheme.getState().mode === 'system') useTheme.setState(applyTheme('system'));
}

function onStorage(event) {
  if (event.storageArea === window.localStorage && (event.key === key || event.key === null)) {
    useTheme.setState(applyTheme(event.newValue));
  }
}

media.addEventListener('change', onSystemChange);
window.addEventListener('storage', onStorage);
if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    media.removeEventListener('change', onSystemChange);
    window.removeEventListener('storage', onStorage);
  });
}
