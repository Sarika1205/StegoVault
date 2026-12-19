/**
 * Web Share Target pickup. The service worker stashes a shared image in the
 * Cache API and redirects to ./?shared=1; we read it once and delete it.
 */
const SHARE_CACHE = 'sv-share';
const SHARE_KEY = './__shared-image__';

export async function takeSharedImage(): Promise<{ file: Blob; name: string } | 'none' | 'failed'> {
  const params = new URLSearchParams(location.search);
  const flag = params.get('shared');
  if (flag === null) return 'none';
  history.replaceState(null, '', `${location.pathname}#/reveal`);
  if (flag !== '1' || typeof caches === 'undefined') return 'failed';
  try {
    const cache = await caches.open(SHARE_CACHE);
    const url = new URL(SHARE_KEY, location.href).href;
    const res = await cache.match(url);
    await cache.delete(url);
    if (!res) return 'failed';
    const file = await res.blob();
    const name = decodeURIComponent(res.headers.get('x-file-name') ?? 'shared-image');
    return { file, name };
  } catch {
    return 'failed';
  }
}
