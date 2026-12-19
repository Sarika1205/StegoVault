import { describe, expect, it } from 'vitest';
// @ts-expect-error -- plain JS build helper, no type declarations
import { VERSION, buildManifest, manifestVersion } from '../scripts/manifest.mjs';
import en from '../src/i18n/en.json';
import enLocale from '../public/_locales/en/messages.json';
import { t } from '../src/i18n';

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

  it('defaults to the 2.1.0 release version', () => {
    expect(VERSION).toBe('2.1.0');
    expect(buildManifest('chrome').version).toBe('2.1.0');
  });

  it('strips pre-release suffixes from the version', () => {
    expect(manifestVersion('2.0.0-dev')).toBe('2.0.0');
    expect(() => manifestVersion('dev')).toThrow();
  });
});

describe('locales', () => {
  it('ships English only', () => {
    expect(Object.keys(enLocale)).toContain('extName');
    expect(buildManifest('chrome', '2.1.0').default_locale).toBe('en');
  });

  it('substitutes placeholders', () => {
    expect(t('srcAllow', { origin: 'https://a.example' })).toBe(
      'Allow access to https://a.example',
    );
    expect(Object.keys(en).length).toBeGreaterThan(0);
  });
});
