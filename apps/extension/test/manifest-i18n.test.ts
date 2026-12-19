import { describe, expect, it } from 'vitest';
// @ts-expect-error -- plain JS build helper, no type declarations
import { buildManifest, manifestVersion } from '../scripts/manifest.mjs';
import en from '../src/i18n/en.json';
import ta from '../src/i18n/ta.json';
import enLocale from '../public/_locales/en/messages.json';
import taLocale from '../public/_locales/ta/messages.json';
import { pickLocale, setLocale, t } from '../src/i18n';

describe('manifest', () => {
  for (const target of ['chrome', 'firefox']) {
    it(`${target}: permissions are exactly contextMenus + activeTab`, () => {
      const m = buildManifest(target, '2.0.0-dev');
      expect(m.manifest_version).toBe(3);
      expect(m.permissions).toEqual(['contextMenus', 'activeTab']);
      expect(m.host_permissions).toBeUndefined();
      expect(m.optional_host_permissions).toEqual(['<all_urls>']);
      expect(m.content_security_policy).toEqual({
        extension_pages: "script-src 'self'; object-src 'none'",
      });
      expect(JSON.stringify(m)).not.toMatch(
        /content_scripts|web_accessible_resources|externally_connectable/,
      );
    });
  }

  it('chrome uses a service worker, firefox an event page with a gecko id', () => {
    expect(buildManifest('chrome', '2.0.0').background).toEqual({
      service_worker: 'background.js',
    });
    const ff = buildManifest('firefox', '2.0.0');
    expect(ff.background).toEqual({ scripts: ['background.js'] });
    expect(ff.browser_specific_settings.gecko.id).toBe('stegovault@sarika1205.github.io');
  });

  it('strips pre-release suffixes from the version', () => {
    expect(manifestVersion('2.0.0-dev')).toBe('2.0.0');
    expect(() => manifestVersion('dev')).toThrow();
  });
});

describe('locales', () => {
  it('_locales en and ta define the same manifest strings', () => {
    expect(Object.keys(taLocale).sort()).toEqual(Object.keys(enLocale).sort());
  });

  it('page dictionaries have the same keys and placeholders', () => {
    expect(Object.keys(ta).sort()).toEqual(Object.keys(en).sort());
    const ph = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();
    for (const k of Object.keys(en) as (keyof typeof en)[]) expect(ph(ta[k])).toEqual(ph(en[k]));
  });

  it('picks Tamil for ta* and English otherwise, and substitutes placeholders', () => {
    expect(pickLocale('ta-IN')).toBe('ta');
    expect(pickLocale('en-GB')).toBe('en');
    expect(pickLocale(undefined)).toBe('en');
    setLocale('en');
    expect(t('srcAllow', { origin: 'https://a.example' })).toBe(
      'Allow access to https://a.example',
    );
    setLocale('ta');
    expect(t('srcAllow', { origin: 'https://a.example' })).toContain('https://a.example');
    setLocale('en');
  });
});
