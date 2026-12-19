import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { StegoError } from '../src/errors.js';
import {
  decodePayload,
  encodePayload,
  inflateCapped,
  paddedLength,
  padPayload,
  type Payload,
} from '../src/payload.js';

describe('payload container', () => {
  const cases: Payload[] = [
    { kind: 'text', text: '' },
    { kind: 'text', text: 'hello' },
    { kind: 'text', text: 'வணக்கம் உலகம் 🌏 '.repeat(40) },
    { kind: 'text', text: '\ufeffBOM kept' },
    {
      kind: 'file',
      name: 'notes.txt',
      mime: 'text/plain',
      bytes: new TextEncoder().encode('x'.repeat(5000)),
    },
    {
      kind: 'file',
      name: 'கோப்பு.bin',
      mime: 'application/octet-stream',
      bytes: new Uint8Array([0, 1, 2, 255]),
    },
    { kind: 'file', name: '', mime: '', bytes: new Uint8Array(0) },
  ];

  it('roundtrips with auto and never, padded and unpadded', () => {
    for (const p of cases) {
      for (const mode of ['auto', 'never'] as const) {
        const enc = encodePayload(p, mode);
        expect(decodePayload(enc)).toEqual(p);
        expect(decodePayload(padPayload(enc, paddedLength(enc.length, 1 << 20)))).toEqual(p);
      }
    }
  });

  it('pad(u) = max(256, ceil(u/256)*256) capped at capacity', () => {
    expect(paddedLength(0, 10_000)).toBe(256);
    expect(paddedLength(256, 10_000)).toBe(256);
    expect(paddedLength(257, 10_000)).toBe(512);
    expect(paddedLength(9_999, 10_000)).toBe(10_000);
    expect(paddedLength(10, 100)).toBe(100);
  });

  it('rejects non-zero padding', () => {
    const enc = padPayload(encodePayload({ kind: 'text', text: 'hi' }), 256);
    enc[255] = 1;
    expect(() => decodePayload(enc)).toThrow(StegoError);
  });

  it('auto compresses only when smaller', () => {
    const rep = encodePayload({ kind: 'text', text: 'a'.repeat(1000) }, 'auto');
    expect(rep[1]).toBe(1);
    expect(rep.length).toBeLessThan(100);
    const tiny = encodePayload({ kind: 'text', text: 'hi' }, 'auto');
    expect(tiny[1]).toBe(0);
    expect(Array.from(tiny)).toEqual([1, 0, 0, 0, 0, 2, 0, 0, 0, 2, 0x68, 0x69]);
  });

  it('file layout is exact', () => {
    const b = encodePayload(
      { kind: 'file', name: 'a', mime: 'b/c', bytes: new Uint8Array([9]) },
      'never',
    );
    expect(Array.from(b)).toEqual([
      2, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 0x61, 0, 3, 0x62, 0x2f, 0x63, 9,
    ]);
  });

  it('decodes deflate produced by zlib (as Python would)', () => {
    const data = new TextEncoder().encode('zlib '.repeat(200));
    const z = deflateRawSync(data, { level: 9 });
    const buf = new Uint8Array(10 + z.length + 40); // + zero padding
    buf[0] = 1;
    buf[1] = 1;
    new DataView(buf.buffer).setUint32(2, data.length);
    new DataView(buf.buffer).setUint32(6, z.length);
    buf.set(z, 10);
    expect(decodePayload(buf)).toEqual({ kind: 'text', text: 'zlib '.repeat(200) });
  });

  it('rejects malformed containers with StegoError', () => {
    const good = encodePayload({ kind: 'text', text: 'a'.repeat(1000) }, 'auto');
    const u32 = (v: number) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
    const body = good.subarray(10);
    const bad: Uint8Array[] = [
      new Uint8Array(0),
      new Uint8Array([1, 0, 0, 0, 0, 0, 0, 0, 0]), // 9 bytes
      new Uint8Array([3, 0, 0, 0, 0, 0, 0, 0, 0, 0]), // kind
      new Uint8Array([1, 2, 0, 0, 0, 0, 0, 0, 0, 0]), // flags
      new Uint8Array([1, 0, 0, 0, 0, 5, 0, 0, 0, 1, 1]), // orig != stored (uncompressed)
      new Uint8Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 2, 1]), // stored beyond end
      new Uint8Array([1, 0, 0x04, 0, 0, 1, 0, 0, 0, 1, 1]), // > 64 MiB
      new Uint8Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0xff]), // invalid UTF-8
      new Uint8Array([2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), // truncated name len
      new Uint8Array([2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0x61, 0, 0x80]), // mime len > 127
      new Uint8Array([2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0xc3]), // non-ASCII mime
      Uint8Array.from([1, 1, ...u32(999), ...u32(body.length), ...body]), // declared 999
      Uint8Array.from([1, 1, ...u32(1001), ...u32(body.length), ...body]), // declared 1001
      Uint8Array.from([1, 1, ...u32(1000), ...u32(body.length - 3), ...body.subarray(0, -3)]), // truncated
      new Uint8Array([1, 1, 0, 0, 0, 1, 0, 0, 0, 2, 0xff, 0xff]), // garbage deflate
    ];
    for (const b of bad) {
      expect(() => decodePayload(b), Buffer.from(b).toString('hex')).toThrow(StegoError);
    }
  });

  it('inflate cap stops decompression bombs early', () => {
    const bomb = deflateRawSync(new Uint8Array(32 * 1024 * 1024)); // ~32 KiB
    expect(() => inflateCapped(bomb, 1000)).toThrow(StegoError);
  });

  it('rejects bad encoder input', () => {
    expect(() =>
      encodePayload({ kind: 'file', name: 'x'.repeat(256), mime: 'a/b', bytes: new Uint8Array(1) }),
    ).toThrow(StegoError);
    expect(() =>
      encodePayload({ kind: 'file', name: 'x', mime: 'é', bytes: new Uint8Array(1) }),
    ).toThrow(StegoError);
  });
});

describe('payload rules shared with Python', () => {
  it('rejects trailing input after the deflate stream', () => {
    const data = new TextEncoder().encode('trail '.repeat(100));
    const z = deflateRawSync(data);
    const mk = (body: Uint8Array) => {
      const b = new Uint8Array(10 + body.length);
      b[0] = 1;
      b[1] = 1;
      new DataView(b.buffer).setUint32(2, data.length);
      new DataView(b.buffer).setUint32(6, body.length);
      b.set(body, 10);
      return b;
    };
    expect(decodePayload(mk(z))).toEqual({ kind: 'text', text: 'trail '.repeat(100) });
    expect(() => decodePayload(mk(Uint8Array.from([...z, 0])))).toThrow(StegoError);
  });

  it('mime must be printable ASCII; names and text must be well-formed', () => {
    const f = (name: string, mime: string) => () =>
      encodePayload({ kind: 'file', name, mime, bytes: new Uint8Array(1) });
    expect(f('a', 'text/plain')).not.toThrow();
    expect(f('a', 'text/\tplain')).toThrow(StegoError);
    expect(f('a', 'text/\u007f')).toThrow(StegoError);
    expect(f('bad\ud800', 'a/b')).toThrow(StegoError);
    expect(() => encodePayload({ kind: 'text', text: 'x\udc00' })).toThrow(StegoError);
    expect(() =>
      decodePayload(new Uint8Array([2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0x09])),
    ).toThrow(StegoError);
  });
});
