import { describe, expect, it } from 'vitest';
import { sniffImage } from '../src/shared/image-sniff';
import { encodePng } from '../src/engine/stub-core';

function bytes(...parts: (number[] | string)[]): Uint8Array {
  const out: number[] = [];
  for (const p of parts) {
    if (typeof p === 'string') for (const ch of p) out.push(ch.charCodeAt(0));
    else out.push(...p);
  }
  return new Uint8Array(out);
}

describe('sniffImage', () => {
  it('reads PNG dimensions from IHDR', () => {
    const png = encodePng({ width: 20, height: 17, data: new Uint8ClampedArray(20 * 17 * 4) });
    expect(sniffImage(png)).toEqual({ format: 'png', width: 20, height: 17, lossy: false });
  });

  it('catches a decompression bomb by its header alone', () => {
    const png = encodePng({ width: 16, height: 16, data: new Uint8ClampedArray(16 * 16 * 4) });
    const bomb = png.slice();
    new DataView(bomb.buffer).setUint32(16, 100_000);
    new DataView(bomb.buffer).setUint32(20, 100_000);
    const s = sniffImage(bomb);
    expect(s && s.width * s.height).toBe(10_000_000_000);
  });

  it('reads JPEG SOF0 after APP segments', () => {
    const jpg = bytes(
      [0xff, 0xd8],
      [0xff, 0xe0, 0x00, 0x10],
      'JFIF',
      [0, 1, 1, 0, 0, 1, 0, 1, 0, 0],
      [0xff, 0xc0, 0x00, 0x11, 0x08, 0x02, 0x58, 0x03, 0x20, 0x03],
      new Array(9).fill(0),
    );
    expect(sniffImage(jpg)).toEqual({ format: 'jpeg', width: 800, height: 600, lossy: true });
  });

  it('reads GIF and BMP', () => {
    expect(sniffImage(bytes('GIF89a', [0x40, 0x01, 0xf0, 0x00]))).toEqual({
      format: 'gif',
      width: 320,
      height: 240,
      lossy: false,
    });
    const bmp = new Uint8Array(30);
    bmp.set([0x42, 0x4d]);
    new DataView(bmp.buffer).setInt32(18, 64, true);
    new DataView(bmp.buffer).setInt32(22, -48, true); // top-down
    expect(sniffImage(bmp)).toEqual({ format: 'bmp', width: 64, height: 48, lossy: false });
  });

  it('reads lossless and lossy WebP', () => {
    const vp8l = new Uint8Array(30);
    vp8l.set(bytes('RIFF', [0, 0, 0, 0], 'WEBPVP8L'));
    const bits = (100 - 1) | ((50 - 1) << 14);
    new DataView(vp8l.buffer).setUint32(21, bits, true);
    expect(sniffImage(vp8l)).toEqual({ format: 'webp', width: 100, height: 50, lossy: false });

    const vp8 = new Uint8Array(30);
    vp8.set(bytes('RIFF', [0, 0, 0, 0], 'WEBPVP8 '));
    new DataView(vp8.buffer).setUint16(26, 640, true);
    new DataView(vp8.buffer).setUint16(28, 480, true);
    expect(sniffImage(vp8)).toEqual({ format: 'webp', width: 640, height: 480, lossy: true });
  });

  it('returns null for junk and truncated headers (fuzz)', () => {
    let seed = 1234567;
    const rnd = () => (seed = (seed * 1103515245 + 12345) >>> 0) & 0xff;
    for (let i = 0; i < 2000; i++) {
      const len = rnd() % 64;
      const b = new Uint8Array(len).map(() => rnd());
      if (i % 4 === 0 && len > 2) b.set([0xff, 0xd8]);
      if (i % 4 === 1 && len > 8) b.set([137, 80, 78, 71, 13, 10, 26, 10]);
      expect(() => sniffImage(b)).not.toThrow();
    }
    expect(sniffImage(new Uint8Array(0))).toBeNull();
    expect(sniffImage(bytes([137, 80, 78, 71, 13, 10, 26, 10]))).toBeNull();
    expect(sniffImage(bytes([0xff, 0xd8, 0xff, 0xd9]))).toBeNull();
  });
});
