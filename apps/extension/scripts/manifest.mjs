/**
 * Single source of truth for the extension manifest. `target` is 'chrome' or 'firefox'.
 * Permissions are deliberately tiny: contextMenus + activeTab. Host access exists only as
 * an optional permission, requested per origin with a user gesture.
 */

/** Release version of the extension (package.json keeps the workspace's dev version). */
export const VERSION = '2.1.0';

export const PERMISSIONS = ['contextMenus', 'activeTab'];
export const CSP = "script-src 'self'; object-src 'none'";
export const GECKO_ID = 'stegovault@sarika1205.github.io';

const ICONS = {
  16: 'icons/icon-16.png',
  32: 'icons/icon-32.png',
  48: 'icons/icon-48.png',
  128: 'icons/icon-128.png',
};

/** "2.0.0-dev" → "2.0.0" (manifest versions are dotted integers only). */
export function manifestVersion(pkgVersion) {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(pkgVersion);
  if (!m) throw new Error(`bad version ${pkgVersion}`);
  return `${m[1]}.${m[2]}.${m[3]}`;
}

export function buildManifest(target, pkgVersion = VERSION) {
  const base = {
    manifest_version: 3,
    name: '__MSG_extName__',
    short_name: 'StegoVault',
    description: '__MSG_extDescription__',
    version: manifestVersion(pkgVersion),
    default_locale: 'en',
    homepage_url: 'https://github.com/Sarika1205/StegoVault',
    icons: ICONS,
    action: {
      default_title: '__MSG_actionTitle__',
      default_popup: 'pages/popup.html',
      default_icon: { 16: ICONS[16], 32: ICONS[32] },
    },
    permissions: [...PERMISSIONS],
    optional_host_permissions: ['<all_urls>'],
    content_security_policy: { extension_pages: CSP },
  };
  if (target === 'chrome') {
    return {
      ...base,
      minimum_chrome_version: '116',
      background: { service_worker: 'background.js' },
    };
  }
  if (target === 'firefox') {
    return {
      ...base,
      background: { scripts: ['background.js'] },
      browser_specific_settings: {
        gecko: {
          id: GECKO_ID,
          strict_min_version: '128.0',
          data_collection_permissions: { required: ['none'] },
        },
      },
    };
  }
  throw new Error(`unknown target ${target}`);
}
