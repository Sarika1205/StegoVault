import { describe, expect, it, vi } from 'vitest';
import {
  MAX_IMAGE_BYTES,
  baseNameFromUrl,
  decodeDataUrl,
  loadImageFromUrl,
  originPattern,
  type SourceDeps,
} from '../src/shared/image-source';

const PNG_SIG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

function deps(over: Partial<SourceDeps> = {}): SourceDeps {
  return {
    fetch: vi.fn(async () => new Response(PNG_SIG, { headers: { 'content-type': 'image/png' } })),
    hasOrigin: vi.fn(async () => false),
    ...over,
  };
}

describe('originPattern', () => {
  it('scopes to one host, any port, same scheme', () => {
    expect(originPattern('https://cdn.example.org:8443/a/b.png?x=1')).toEqual({
      origin: 'https://cdn.example.org:8443',
      pattern: 'https://cdn.example.org/*',
    });
    expect(originPattern('http://localhost:5173/x.png')?.pattern).toBe('http://localhost/*');
  });
  it('never produces a broad pattern', () => {
    for (const u of [
      'data:image/png;base64,AA',
      'blob:https://a.example/uuid',
      'file:///x.png',
      'ftp://a/b',
      'nope',
    ]) {
      expect(originPattern(u)).toBeNull();
    }
  });
});

describe('decodeDataUrl', () => {
  it('decodes base64', () => {
    const d = decodeDataUrl('data:image/png;base64,iVBORw0KGgo=');
    expect(d?.mime).toBe('image/png');
    expect(Array.from(d?.bytes ?? [])).toEqual(Array.from(PNG_SIG));
  });
  it('decodes percent-encoding', () => {
    const d = decodeDataUrl('data:image/svg+xml,%3Csvg%3E');
    expect(new TextDecoder().decode(d?.bytes)).toBe('<svg>');
  });
  it('rejects garbage', () => {
    expect(decodeDataUrl('data:image/png;base64,***')).toBeNull();
    expect(decodeDataUrl('not a data url')).toBeNull();
  });
});

describe('baseNameFromUrl', () => {
  it('takes the file stem and strips odd characters', () => {
    expect(baseNameFromUrl('https://a.example/photos/Holiday%20Pic.JPG?w=200')).toBe('Holiday Pic');
    expect(baseNameFromUrl('https://a.example/')).toBe('image');
    expect(baseNameFromUrl('data:image/png;base64,AA')).toBe('image');
    expect(baseNameFromUrl('https://a.example/%3Cscript%3E.png')).toBe('script');
  });
});

describe('loadImageFromUrl', () => {
  it('reads data: URLs without any network access', async () => {
    const d = deps();
    const r = await loadImageFromUrl('data:image/png;base64,iVBORw0KGgo=', d);
    expect(r).toMatchObject({ ok: true, mime: 'image/png' });
    expect(d.fetch).not.toHaveBeenCalled();
  });

  it('fetches CORS-enabled images without cookies', async () => {
    const d = deps();
    const r = await loadImageFromUrl('https://img.example/cat.png', d);
    expect(r).toMatchObject({ ok: true, mime: 'image/png', name: 'cat' });
    expect(d.fetch).toHaveBeenCalledWith(
      'https://img.example/cat.png',
      expect.objectContaining({ credentials: 'omit' }),
    );
  });

  it('asks for the one origin when the fetch is blocked and no permission is held', async () => {
    const d = deps({ fetch: vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))) });
    const r = await loadImageFromUrl('https://img.example/cat.png', d);
    expect(r).toEqual({
      ok: false,
      reason: 'needs-permission',
      origin: 'https://img.example',
      pattern: 'https://img.example/*',
    });
    expect(d.hasOrigin).toHaveBeenCalledWith('https://img.example/*');
  });

  it('reports a network failure (not a permission problem) when the origin is already granted', async () => {
    const d = deps({
      fetch: vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))),
      hasOrigin: vi.fn(async () => true),
    });
    const r = await loadImageFromUrl('https://img.example/cat.png', d);
    expect(r).toMatchObject({ ok: false, reason: 'unreachable' });
  });

  it('treats a failing permissions check as "not granted"', async () => {
    const d = deps({
      fetch: vi.fn(async () => Promise.reject(new TypeError('x'))),
      hasOrigin: vi.fn(async () => Promise.reject(new Error('no permissions API'))),
    });
    expect(await loadImageFromUrl('https://img.example/a.png', d)).toMatchObject({
      reason: 'needs-permission',
    });
  });

  it('sends blob: URLs from another page to the drop zone', async () => {
    const d = deps({ fetch: vi.fn(async () => Promise.reject(new TypeError('x'))) });
    expect(await loadImageFromUrl('blob:https://a.example/1234', d)).toEqual({
      ok: false,
      reason: 'unsupported-scheme',
    });
    expect(d.hasOrigin).not.toHaveBeenCalled();
  });

  it('reads blob: URLs when the browser allows it', async () => {
    const d = deps();
    expect(await loadImageFromUrl('blob:chrome-extension://id/1234', d)).toMatchObject({
      ok: true,
    });
  });

  it('rejects other schemes outright', async () => {
    const d = deps();
    expect(await loadImageFromUrl('file:///C:/x.png', d)).toEqual({
      ok: false,
      reason: 'unsupported-scheme',
    });
    expect(d.fetch).not.toHaveBeenCalled();
  });

  it('passes HTTP errors through', async () => {
    const d = deps({ fetch: vi.fn(async () => new Response('nope', { status: 404 })) });
    expect(await loadImageFromUrl('https://img.example/missing.png', d)).toEqual({
      ok: false,
      reason: 'http-error',
      status: 404,
    });
  });

  it('refuses oversized images by declared length without reading the body', async () => {
    const d = deps({
      fetch: vi.fn(
        async () =>
          new Response(PNG_SIG, { headers: { 'content-length': String(MAX_IMAGE_BYTES + 1) } }),
      ),
    });
    expect(await loadImageFromUrl('https://img.example/huge.png', d)).toEqual({
      ok: false,
      reason: 'too-large',
    });
  });

  it('refuses oversized images while streaming when no length is declared', async () => {
    const chunk = new Uint8Array(8 * 1024 * 1024);
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        if (sent > MAX_IMAGE_BYTES + chunk.length) return c.close();
        sent += chunk.length;
        c.enqueue(chunk);
      },
    });
    const d = deps({ fetch: vi.fn(async () => new Response(body)) });
    expect(await loadImageFromUrl('https://img.example/stream.png', d)).toEqual({
      ok: false,
      reason: 'too-large',
    });
    expect(sent).toBeLessThanOrEqual(MAX_IMAGE_BYTES + 2 * chunk.length);
  });
});
