import en from './en.json';
import ta from './ta.json';

export type MessageKey = keyof typeof en;
type Dict = Record<MessageKey, string>;

const DICTS: Record<string, Dict> = { en, ta: ta satisfies Dict };

export function pickLocale(lang: string | undefined): 'en' | 'ta' {
  return lang?.toLowerCase().startsWith('ta') ? 'ta' : 'en';
}

let current: Dict = en;
let currentLocale: 'en' | 'ta' = 'en';

export function setLocale(lang: string | undefined): 'en' | 'ta' {
  currentLocale = pickLocale(lang);
  current = DICTS[currentLocale] ?? en;
  return currentLocale;
}

export function locale(): 'en' | 'ta' {
  return currentLocale;
}

export function t(key: MessageKey, vars?: Record<string, string | number>): string {
  const s = current[key] ?? en[key];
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
