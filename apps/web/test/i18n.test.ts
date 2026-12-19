import { describe, expect, it } from 'vitest';
import en from '../src/i18n/en.json';
import ta from '../src/i18n/ta.json';
import { format, translate } from '../src/i18n';

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe('i18n', () => {
  it('English and Tamil have exactly the same keys', () => {
    expect(Object.keys(ta).sort()).toEqual(Object.keys(en).sort());
  });

  it('every translation keeps the same placeholders', () => {
    for (const [k, v] of Object.entries(en)) {
      expect(placeholders((ta as Record<string, string>)[k] ?? ''), k).toEqual(placeholders(v));
    }
  });

  it('no empty strings', () => {
    for (const dict of [en, ta])
      for (const [k, v] of Object.entries(dict)) expect(v.trim(), k).not.toBe('');
  });

  it('Tamil strings are actually Tamil where English has words', () => {
    const tamil = /[\u0B80-\u0BFF]/;
    const skip = new Set([
      'app.name',
      'detect.chiValue',
      'stage.progress',
      'footer.version',
      'result.psnr',
      'mark.strengthValue',
    ]);
    for (const [k, v] of Object.entries(ta)) {
      if (skip.has(k) || k.startsWith('unit.')) continue;
      expect(tamil.test(v), k).toBe(true);
    }
  });

  it('formats parameters', () => {
    expect(format('{a} of {b}', { a: 1, b: 2 })).toBe('1 of 2');
    expect(translate('en', 'reveal.download', { name: 'x.pdf' })).toBe('Download x.pdf');
  });

  it('copy avoids hype words', () => {
    const banned =
      /\b(revolutionary|seamless(ly)?|unleash|cutting-edge|blazing|game-chang|supercharge|effortless)\b/i;
    for (const [k, v] of Object.entries(en)) expect(banned.test(v), k).toBe(false);
  });
});
