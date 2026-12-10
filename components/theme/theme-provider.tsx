'use client';

import * as React from 'react';

export type Theme = 'light' | 'dark';

type ThemeContextValue = {
  theme: Theme;
  setTheme: (theme: Theme) => void;
  toggleTheme: () => void;
};

const STORAGE_KEY = 'ar-gestor-theme';
const ThemeContext = React.createContext<ThemeContextValue | null>(null);

function applyTheme(theme: Theme) {
  const root = document.documentElement;
  const isDark = theme === 'dark';
  root.classList.toggle('dark', isDark);
  root.classList.toggle('theme-dark', isDark);
  root.classList.toggle('theme-light', !isDark);
  root.style.colorScheme = theme;
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [theme, setThemeState] = React.useState<Theme>('dark');

  React.useEffect(() => {
    const initialTheme: Theme = document.documentElement.classList.contains('theme-light')
      ? 'light'
      : 'dark';
    const frame = window.requestAnimationFrame(() => setThemeState(initialTheme));
    const scheme = window.matchMedia('(prefers-color-scheme: dark)');
    const syncDeviceTheme = (event: MediaQueryListEvent) => {
      try {
        const preferred = window.localStorage.getItem(STORAGE_KEY);
        if (preferred === 'light' || preferred === 'dark') return;
      } catch {
        // The device preference also works when storage is unavailable.
      }
      const nextTheme = event.matches ? 'dark' : 'light';
      applyTheme(nextTheme);
      setThemeState(nextTheme);
    };
    scheme.addEventListener('change', syncDeviceTheme);
    return () => {
      window.cancelAnimationFrame(frame);
      scheme.removeEventListener('change', syncDeviceTheme);
    };
  }, []);

  const setTheme = React.useCallback((nextTheme: Theme) => {
    setThemeState(nextTheme);
    applyTheme(nextTheme);
    try {
      window.localStorage.setItem(STORAGE_KEY, nextTheme);
    } catch {
      // Theme persistence is a progressive enhancement.
    }
  }, []);

  const toggleTheme = React.useCallback(() => {
    const isLight = document.documentElement.classList.contains('theme-light');
    setTheme(isLight ? 'dark' : 'light');
  }, [setTheme]);

  const value = React.useMemo(
    () => ({ theme, setTheme, toggleTheme }),
    [setTheme, theme, toggleTheme],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  const context = React.useContext(ThemeContext);
  if (!context) throw new Error('useTheme must be used within ThemeProvider');
  return context;
}
