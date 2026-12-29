import { useEffect, useSyncExternalStore } from 'react';

export const THEMES = ['system', 'light', 'dark'] as const;
export type Theme = (typeof THEMES)[number];

export const THEME_KEY = 'datapilot.theme';

/** Runs before the first paint, so a dark reader never sees a light flash. */
export const themeScript = `(function(){try{var t=localStorage.getItem('${THEME_KEY}');var d=t==='dark'||(t!=='light'&&matchMedia('(prefers-color-scheme: dark)').matches);document.documentElement.classList.toggle('dark',d)}catch(e){}})()`;

function stored(): Theme {
  const value = localStorage.getItem(THEME_KEY);
  return value === 'light' || value === 'dark' ? value : 'system';
}

const prefersDark = () => window.matchMedia('(prefers-color-scheme: dark)');

function apply() {
  const theme = stored();
  const dark = theme === 'dark' || (theme === 'system' && prefersDark().matches);
  document.documentElement.classList.toggle('dark', dark);
}

const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function setTheme(theme: Theme) {
  localStorage.setItem(THEME_KEY, theme);
  apply();
  for (const listener of listeners) listener();
}

/** One choice for every switcher on the page, kept in the browser. */
export function useTheme() {
  const theme = useSyncExternalStore(subscribe, stored, () => 'system' as const);
  useEffect(() => {
    const media = prefersDark();
    apply();
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, []);
  return [theme, setTheme] as const;
}
