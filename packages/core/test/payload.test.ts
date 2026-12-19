import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { StegoError } from '../src/errors.js';
import { decodePayload, encodePayload, inflateCapped, type Payload } from '../src/payload.js';

describe('payload container', () => {
  const cases: Payload[] = [
    { kind: 'text', text: '' },
    { kind: 'text', text: 'hello' },
    { kind: 'text', text: 'வணக்கம் உலகம் 🌏 '.repeat(40) },
    { kind: 'text', text: '\ufeffBOM kept' },
    { kind: 'file', name: 'notes.txt', mime: 'text/plain', bytes: new TextEncoder().encode('x'.repeat(5000)) },
    { kind: 'file', name: 'கோப்பு.bin', mime: 'application/octet-stream', bytes: new Uint8Array([0, 1, 2, 255]) },
    { kind: 'file', name: '', mime: '', bytes: new Uint8Array(0) },
  ];

  it('roundtrips with auto and never', () => {
    for (const p of cases) {
      for (const mode of ['auto', 'never'] as const) {
        expect(decodePayload(encodePayload(p, mode))).toEqual(p);
      }
    }
  });

  it('auto compresses only when smaller', () => {
    const rep = encodePayload({ kind: 'text', text: 'a'.repeat(1000) }, 'auto');
    expect(rep[1]).toBe(1);
    expect(rep.length).toBeLessThan(100);
    const tiny = encodePayload({ kind: 'text', text: 'hi' }, 'auto');
    expect(tiny[1]).toBe(0);
    expect(Array.from(tiny)).toEqual([1, 0, 0, 0, 0, 2, 0x68, 0x69]);
  });

  it('file layout is exact', () => {
    const b = encodePayload({ kind: 'file', name: 'a', mime: 'b/c', bytes: new Uint8Array([9]) }, 'never');
    expect(Array.from(b)).toEqual([2, 0, 0, 0, 0, 1, 0, 1, 0x61, 0, 3, 0x62, 0x2f, 0x63, 9]);
  });

  it('decodes deflate produced by zlib (as Python would)', () => {
    const data = new TextEncoder().encode('zlib '.repeat(200));
    const z = deflateRawSync(data, { level: 9 });
    const buf = new Uint8Array(6 + z.length);
    buf[0] = 1;
    buf[1] = 1;
    new DataView(buf.buffer).setUint32(2, data.length);
    buf.set(z, 6);
    expect(decodePayload(buf)).toEqual({ kind: 'text', text: 'zlib '.repeat(200) });
  });

  it('rejects malformed containers with StegoError', () => {
    const good = encodePayload({ kind: 'text', text: 'a'.repeat(1000) }, 'auto');
    const bad: Uint8Array[] = [
      new Uint8Array(0),
      new Uint8Array([1, 0, 0, 0, 0]),
      new Uint8Array([3, 0, 0, 0, 0, 0]), // kind
      new Uint8Array([1, 2, 0, 0, 0, 0]), // flags
      new Uint8Array([1, 0, 0, 0, 0, 5, 1]), // length mismatch
      new Uint8Array([1, 0, 0x04, 0, 0, 1]), // > 64 MiB
      new Uint8Array([1, 0, 0, 0, 0, 1, 0xff]), // invalid UTF-8
      new Uint8Array([2, 0, 0, 0, 0, 0, 0]), // truncated name len
      new Uint8Array([2, 0, 0, 0, 0, 0, 1, 0, 0x61, 0, 0x80]), // mime len > 127
      new Uint8Array([2, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0xc3]), // non-ASCII mime
      Uint8Array.from([...good.subarray(0, 2), 0, 0, 0x03, 0xe7, ...good.subarray(6)]), // declared 999
      Uint8Array.from([...good.subarray(0, 2), 0, 0, 0x03, 0xe9, ...good.subarray(6)]), // declared 1001
      good.subarray(0, good.length - 3), // truncated deflate
      new Uint8Array([1, 1, 0, 0, 0, 1, 0xff, 0xff]), // garbage deflate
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
    expect(() => encodePayload({ kind: 'file', name: 'x', mime: 'é', bytes: new Uint8Array(1) })).toThrow(
      StegoError,
    );
  });
});
