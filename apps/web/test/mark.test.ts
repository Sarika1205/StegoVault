import { describe, expect, it } from 'vitest';
import * as core from '@stegovault/core';
import { createHandler } from '../src/engine/handler';
import { type FromWorker, MARK_DEFAULT_STRENGTH } from '../src/engine/types';
import { idAsText, parseMarkId, toHex } from '../src/ui/markId';

describe('mark ID parsing', () => {
  it('text: UTF-8 byte count, 1..8 bytes', () => {
    const a = parseMarkId('ACME-07', 'text');
    expect(a.ok && [...a.bytes]).toEqual([...new TextEncoder().encode('ACME-07')]);
    expect(parseMarkId('', 'text')).toMatchObject({ ok: false, reason: 'empty' });
    expect(parseMarkId('தமிழ்', 'text')).toMatchObject({ ok: false, reason: 'tooLong', count: 15 });
    expect(parseMarkId('12345678', 'text').ok).toBe(true);
    expect(parseMarkId('123456789', 'text').ok).toBe(false);
  });

  it('hex: pairs, spaces and colons allowed', () => {
    const h = parseMarkId('0a:1B 2c', 'hex');
    expect(h.ok && toHex(h.bytes)).toBe('0a 1b 2c');
    expect(parseMarkId('abc', 'hex')).toMatchObject({ ok: false, reason: 'badHex' });
    expect(parseMarkId('zz', 'hex')).toMatchObject({ ok: false, reason: 'badHex' });
    expect(parseMarkId('00'.repeat(9), 'hex')).toMatchObject({ ok: false, reason: 'tooLong' });
  });

  it('shows printable IDs as text only', () => {
    expect(idAsText(new TextEncoder().encode('ID-7'))).toBe('ID-7');
    expect(idAsText(Uint8Array.of(0, 1, 2))).toBeNull();
    expect(idAsText(Uint8Array.of(0xff, 0xfe))).toBeNull();
  });

  it('UI default strength matches the core', () => {
    expect(MARK_DEFAULT_STRENGTH).toBe(core.DEFAULT_STRENGTH);
  });
});

describe('worker handler: markEmbed / markDetect with the real core', () => {
  it('embeds, reads back, and finds nothing with a wrong key', async () => {
    const w = 320,
      h = 256;
    const data = new Uint8ClampedArray(w * h * 4);
    let s = 12345;
    const rnd = () => ((s = (s * 1103515245 + 12345) >>> 0) >>> 16) % 41;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = 4 * (y * w + x);
        const base = 60 + (x * 120) / w + (y * 40) / h;
        data[i] = base + rnd();
        data[i + 1] = base * 0.9 + rnd();
        data[i + 2] = base * 0.7 + rnd();
        data[i + 3] = 255;
      }
    const png = core.encodePng({ width: w, height: h, data });
    const results = new Map<number, FromWorker>();
    const { run } = createHandler(core, (m) => {
      if (m.kind !== 'progress' && m.kind !== 'ready') results.set(m.id, m);
    });
    const call = async (id: number, req: Parameters<typeof run>[0] & { kind: 'call' }) => {
      await run(req);
      const r = results.get(id);
      if (r?.kind !== 'result') throw new Error(`call ${id} failed: ${JSON.stringify(r)}`);
      return r.value as never;
    };
    const buf = png.slice().buffer;
    const info: { id: string } = await call(1, {
      kind: 'call',
      id: 1,
      req: { op: 'load', bytes: buf, mime: 'image/png' },
    });
    const id = new TextEncoder().encode('ACME-07');
    const out: { markedId: string; verified: boolean; psnr: number; png: ArrayBuffer } = await call(
      2,
      {
        kind: 'call',
        id: 2,
        req: {
          op: 'markEmbed',
          input: { imageId: info.id, key: 'k1', id, strength: MARK_DEFAULT_STRENGTH },
        },
      },
    );
    expect(out.verified).toBe(true);
    expect(out.psnr).toBeGreaterThan(30);
    expect(new Uint8Array(out.png).subarray(0, 4)).toEqual(Uint8Array.of(0x89, 0x50, 0x4e, 0x47));
    const hit: { found: boolean; id?: Uint8Array } = await call(3, {
      kind: 'call',
      id: 3,
      req: { op: 'markDetect', imageId: out.markedId, key: 'k1' },
    });
    expect(hit.found).toBe(true);
    expect([...(hit.id ?? [])]).toEqual([...id]);
    const miss: { found: boolean; id?: Uint8Array } = await call(4, {
      kind: 'call',
      id: 4,
      req: { op: 'markDetect', imageId: out.markedId, key: 'k2' },
    });
    expect(miss.found).toBe(false);
    expect(miss.id).toBeUndefined();
  });
});
