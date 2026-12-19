import { createContext } from 'preact';
import { useContext } from 'preact/hooks';
import en from './en.json';
import ta from './ta.json';

export type Lang = 'en' | 'ta';
export type Key = keyof typeof en;
export type Params = Record<string, string | number>;

export const LANGS: Record<Lang, { label: string; native: string; dict: Record<string, string> }> =
  {
    en: { label: 'English', native: 'EN', dict: en },
    ta: { label: 'தமிழ்', native: 'த', dict: ta },
  };

const STORAGE_KEY = 'sv.lang';

export function initialLang(): Lang {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === 'en' || saved === 'ta') return saved;
  } catch {
    /* storage may be unavailable */
  }
  return typeof navigator !== 'undefined' && navigator.language?.toLowerCase().startsWith('ta')
    ? 'ta'
    : 'en';
}

export function saveLang(lang: Lang): void {
  try {
    localStorage.setItem(STORAGE_KEY, lang);
  } catch {
    /* ignore */
  }
}

export function format(template: string, params?: Params): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (m, k: string) => (k in params ? String(params[k]) : m));
}

export function translate(lang: Lang, key: Key, params?: Params): string {
  const s = LANGS[lang].dict[key] ?? (en as Record<string, string>)[key] ?? key;
  return format(s, params);
}

export interface I18n {
  lang: Lang;
  t: (key: Key, params?: Params) => string;
  setLang: (l: Lang) => void;
  num: (n: number, digits?: number) => string;
  pct: (fraction: number, digits?: number) => string;
  bytes: (n: number) => string;
}

export function makeI18n(lang: Lang, setLang: (l: Lang) => void): I18n {
  const locale = lang === 'ta' ? 'ta-IN' : 'en-GB';
  const nf = new Map<number, Intl.NumberFormat>();
  const num = (n: number, digits = 0) => {
    let f = nf.get(digits);
    if (!f) {
      f = new Intl.NumberFormat(locale, {
        maximumFractionDigits: digits,
        minimumFractionDigits: digits,
        numberingSystem: 'latn',
      });
      nf.set(digits, f);
    }
    return f.format(n);
  };
  const t = (key: Key, params?: Params) => translate(lang, key, params);
  return {
    lang,
    setLang,
    t,
    num,
    pct: (fraction, digits = 1) =>
      `${num(fraction * 100, fraction < 0.1 && digits < 2 ? 2 : digits)}%`,
    bytes: (n) =>
      n < 1024
        ? t('unit.B', { n: num(n) })
        : n < 1024 * 1024
          ? t('unit.KB', { n: num(n / 1024, n < 10240 ? 1 : 0) })
          : t('unit.MB', { n: num(n / 1048576, 1) }),
  };
}

export const I18nContext = createContext<I18n>(makeI18n('en', () => {}));
export const useI18n = () => useContext(I18nContext);
