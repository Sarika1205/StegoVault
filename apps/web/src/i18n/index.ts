import { createContext } from 'preact';
import { useContext } from 'preact/hooks';
import en from './en.json';

/** English is the single string source. */
export type Key = keyof typeof en;
export type Params = Record<string, string | number>;

const DICT = en as Record<string, string>;

export function format(template: string, params?: Params): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (m, k: string) => (k in params ? String(params[k]) : m));
}

export function translate(key: Key, params?: Params): string {
  return format(DICT[key] ?? key, params);
}

export interface I18n {
  t: (key: Key, params?: Params) => string;
  num: (n: number, digits?: number) => string;
  pct: (fraction: number, digits?: number) => string;
  bytes: (n: number) => string;
}

export function makeI18n(): I18n {
  const nf = new Map<number, Intl.NumberFormat>();
  const num = (n: number, digits = 0) => {
    let f = nf.get(digits);
    if (!f) {
      f = new Intl.NumberFormat('en-GB', {
        maximumFractionDigits: digits,
        minimumFractionDigits: digits,
      });
      nf.set(digits, f);
    }
    return f.format(n);
  };
  const t = translate;
  return {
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

export const I18nContext = createContext<I18n>(makeI18n());
export const useI18n = () => useContext(I18nContext);
