import en from './en.json';

export type MessageKey = keyof typeof en;

/** English only: every page string comes from en.json. */
export function t(key: MessageKey, vars?: Record<string, string | number>): string {
  const s = en[key];
  if (!vars) return s;
  return s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
}

/** Fill every `[data-i18n]` element's text (and `[data-i18n-placeholder]`) under `root`. */
export function applyI18n(root: ParentNode = document): void {
  root.querySelectorAll<HTMLElement>('[data-i18n]').forEach((el) => {
    el.textContent = t(el.dataset.i18n as MessageKey);
  });
  root.querySelectorAll<HTMLElement>('[data-i18n-placeholder]').forEach((el) => {
    el.setAttribute('placeholder', t(el.dataset.i18nPlaceholder as MessageKey));
  });
}
