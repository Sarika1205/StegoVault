export type Theme = 'light' | 'dark';
const KEY = 'sv.theme';
const COLORS: Record<Theme, string> = { light: '#F3EBDD', dark: '#1D1B18' };

function saved(): Theme | null {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'light' || v === 'dark' ? v : null;
  } catch {
    return null;
  }
}

export function effectiveTheme(): Theme {
  return saved() ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
}

export function saveTheme(t: Theme): void {
  try {
    localStorage.setItem(KEY, t);
  } catch {
    /* ignore */
  }
}

/** Explicit choice wins; otherwise CSS follows prefers-color-scheme. */
export function applyTheme(t: Theme | null = saved()): void {
  const root = document.documentElement;
  if (t) root.dataset.theme = t;
  else delete root.dataset.theme;
  const eff = t ?? effectiveTheme();
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.remove());
  const meta = document.createElement('meta');
  meta.name = 'theme-color';
  meta.content = COLORS[eff];
  document.head.appendChild(meta);
}
