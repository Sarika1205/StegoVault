/**
 * Getting the bytes of a page image *without* standing host permissions.
 *
 *  1. data: URLs are decoded locally.
 *  2. http(s): and blob: URLs are fetched from the extension page. This succeeds when the
 *     server sends CORS headers, or when the extension already holds a permission for the
 *     image's origin (granted earlier via the optional "Allow access to this site" button).
 *  3. Otherwise the caller gets `needs-permission` (with an origin-scoped match pattern)
 *     and offers two choices: request that one origin, or drop the file instead.
 */

export const MAX_IMAGE_BYTES = 64 * 1024 * 1024;

export type SourceResult =
  | { ok: true; bytes: Uint8Array; mime: string; name: string }
  | { ok: false; reason: 'needs-permission'; origin: string; pattern: string }
  | { ok: false; reason: 'unreachable'; detail: string }
  | { ok: false; reason: 'unsupported-scheme' }
  | { ok: false; reason: 'too-large' }
  | { ok: false; reason: 'http-error'; status: number };

export interface SourceDeps {
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  hasOrigin: (pattern: string) => Promise<boolean>;
}

/** Origin-scoped match pattern for the optional permission request, e.g. `https://example.org/*`. */
export function originPattern(url: string): { origin: string; pattern: string } | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (!u.hostname) return null;
  // Match patterns cannot carry a port; the pattern covers the host on any port.
  return { origin: u.origin, pattern: `${u.protocol}//${u.hostname}/*` };
}

/** File name to suggest for an image URL ("photo.jpg" → "photo"). */
export function baseNameFromUrl(url: string): string {
  try {
    const u = new URL(url);
    if (u.protocol === 'data:' || u.protocol === 'blob:') return 'image';
    const last = decodeURIComponent(u.pathname.split('/').pop() ?? '');
    const stem = last.replace(/\.[A-Za-z0-9]{1,5}$/, '');
    const clean = stem
      .replace(/[^\p{L}\p{N}._ -]+/gu, '')
      .trim()
      .slice(0, 80);
    return clean || 'image';
  } catch {
    return 'image';
  }
}

export function decodeDataUrl(url: string): { bytes: Uint8Array; mime: string } | null {
  const m = /^data:([^,]*?),(.*)$/s.exec(url);
  if (!m) return null;
  const meta = m[1] ?? '';
  const body = m[2] ?? '';
  const isB64 = /;base64$/i.test(meta);
  const mime = (meta.replace(/;base64$/i, '').split(';')[0] || 'text/plain').toLowerCase();
  try {
    if (isB64) {
      const bin = atob(body.replace(/\s+/g, ''));
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return { bytes: out, mime };
    }
    const text = decodeURIComponent(body);
    const out = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff;
    return { bytes: out, mime };
  } catch {
    return null;
  }
}

async function readCapped(res: Response): Promise<Uint8Array | null> {
  const declared = Number(res.headers.get('content-length') ?? '0');
  if (declared > MAX_IMAGE_BYTES) return null;
  if (!res.body) {
    const buf = new Uint8Array(await res.arrayBuffer());
    return buf.length > MAX_IMAGE_BYTES ? null : buf;
  }
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_IMAGE_BYTES) {
      await reader.cancel();
      return null;
    }
    parts.push(value);
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export async function loadImageFromUrl(srcUrl: string, deps: SourceDeps): Promise<SourceResult> {
  const name = baseNameFromUrl(srcUrl);
  if (/^data:/i.test(srcUrl)) {
    const d = decodeDataUrl(srcUrl);
    if (!d) return { ok: false, reason: 'unreachable', detail: 'malformed data URL' };
    if (d.bytes.length > MAX_IMAGE_BYTES) return { ok: false, reason: 'too-large' };
    return { ok: true, bytes: d.bytes, mime: d.mime, name };
  }

  const isBlob = /^blob:/i.test(srcUrl);
  const scoped = isBlob ? null : originPattern(srcUrl);
  if (!isBlob && !scoped) return { ok: false, reason: 'unsupported-scheme' };

  let res: Response;
  try {
    // No cookies: the extension never sends the user's credentials to a third-party site.
    res = await deps.fetch(srcUrl, {
      credentials: 'omit',
      redirect: 'follow',
      cache: 'force-cache',
    });
  } catch (e) {
    // A blob: URL belongs to the page that created it; extensions cannot read it.
    if (isBlob || !scoped) return { ok: false, reason: 'unsupported-scheme' };
    // Fetch rejects with an opaque TypeError for both CORS refusals and network failures.
    const granted = await deps.hasOrigin(scoped.pattern).catch(() => false);
    if (!granted)
      return {
        ok: false,
        reason: 'needs-permission',
        origin: scoped.origin,
        pattern: scoped.pattern,
      };
    return { ok: false, reason: 'unreachable', detail: e instanceof Error ? e.message : String(e) };
  }
  if (!res.ok) return { ok: false, reason: 'http-error', status: res.status };
  const bytes = await readCapped(res);
  if (!bytes) return { ok: false, reason: 'too-large' };
  const mime = (res.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  return { ok: true, bytes, mime, name };
}
