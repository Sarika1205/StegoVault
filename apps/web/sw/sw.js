/* global self, caches, fetch, URL, Response */
/* StegoVault service worker — hand-written, no framework.
 *
 * - Precaches every built asset (list injected at build time by vite.config.ts)
 *   so the app works fully offline after the first visit.
 * - Handles the Web Share Target POST: the shared image is stashed in the Cache
 *   API under a private key and the page is redirected to ./?shared=1, where the
 *   app reads it once and deletes it. Nothing leaves the device.
 */
const VERSION = '__VERSION__';
const CACHE = `sv-assets-${VERSION}`;
const SHARE_CACHE = 'sv-share';
const SHARE_KEY = './__shared-image__';
const PRECACHE = self.__PRECACHE__;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith('sv-assets-') && k !== CACHE)
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

async function handleShare(request) {
  const scope = self.registration.scope;
  try {
    const form = await request.formData();
    const file = form.get('image');
    if (file && typeof file === 'object' && /^image\//.test(file.type)) {
      const cache = await caches.open(SHARE_CACHE);
      await cache.put(
        new URL(SHARE_KEY, scope).href,
        new Response(file, {
          headers: {
            'content-type': file.type,
            'x-file-name': encodeURIComponent(file.name || 'shared-image'),
          },
        }),
      );
      return Response.redirect(new URL('./?shared=1', scope).href, 303);
    }
  } catch {
    /* fall through */
  }
  return Response.redirect(new URL('./?shared=0', scope).href, 303);
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.method === 'POST' && url.pathname.endsWith('/share-target')) {
    event.respondWith(handleShare(request));
    return;
  }
  if (request.method !== 'GET') return;

  if (request.mode === 'navigate') {
    // Network first for the page so updates arrive; cached shell when offline.
    event.respondWith(
      fetch(request).catch(() =>
        caches.match(new URL('./', self.registration.scope).href, { ignoreSearch: true }),
      ),
    );
    return;
  }
  event.respondWith(
    caches.match(request, { ignoreSearch: true }).then((hit) => hit || fetch(request)),
  );
});
