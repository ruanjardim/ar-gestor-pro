'use client';

import { Moon, Sun } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useTheme } from './theme-provider';

export function ThemeToggle() {
  const { theme, toggleTheme } = useTheme();
  const nextLabel = theme === 'dark' ? 'Ativar tema claro' : 'Ativar tema escuro';

  return (
    <Button
      type="button"
      variant="outline"
      size="lg"
      className="theme-toggle"
      aria-label={nextLabel}
      title={nextLabel}
      onClick={toggleTheme}
    >
      {theme === 'dark' ? <Sun /> : <Moon />}
      <span className="theme-toggle-label">{theme === 'dark' ? 'Tema claro' : 'Tema escuro'}</span>
    </Button>
  );
}
