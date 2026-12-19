import { encode as fpEncode } from 'fast-png';
import { describe, expect, it } from 'vitest';
import { StegoError } from '../src/errors.js';
import { decodePng, encodePng, readPngHeader } from '../src/png.js';
import { gradCover } from './helpers.js';

function chunkTypes(png: Uint8Array): string[] {
  const types: string[] = [];
  let off = 8;
  const dv = new DataView(png.buffer, png.byteOffset, png.byteLength);
  while (off < png.length) {
    const len = dv.getUint32(off);
    types.push(String.fromCharCode(...png.subarray(off + 4, off + 8)));
    off += 12 + len;
  }
  return types;
}

/** Insert a chunk (bogus CRC is fine: decoder does not check CRC) after IHDR. */
function withChunk(png: Uint8Array, type: string, body: Uint8Array): Uint8Array {
  const ins = new Uint8Array(12 + body.length);
  new DataView(ins.buffer).setUint32(0, body.length);
  ins.set(new TextEncoder().encode(type), 4);
  ins.set(body, 8);
  return Uint8Array.from([...png.subarray(0, 33), ...ins, ...png.subarray(33)]);
}

describe('png', () => {
  it('roundtrips opaque RGBA via RGB, no ancillary chunks', () => {
    const img = gradCover(37, 21);
    const png = encodePng(img);
    expect(readPngHeader(png).colorType).toBe(2);
    expect(chunkTypes(png).filter((t) => t !== 'IDAT')).toEqual(['IHDR', 'IEND']);
    expect(decodePng(png)).toEqual(img);
  });

  it('roundtrips translucent RGBA', () => {
    const img = gradCover(16, 16);
    img.data[3] = 7;
    const png = encodePng(img);
    expect(readPngHeader(png).colorType).toBe(6);
    expect(decodePng(png)).toEqual(img);
  });

  it('expands grey, grey+alpha, 16-bit and palette', () => {
    const w = 17;
    const h = 16;
    const n = w * h;
    const grey = Uint8Array.from({ length: n }, (_, i) => (i * 3) & 255);
    let d = decodePng(fpEncode({ width: w, height: h, data: grey, depth: 8, channels: 1 }));
    expect(Array.from(d.data.subarray(0, 8))).toEqual([0, 0, 0, 255, 3, 3, 3, 255]);

    const ga = Uint8Array.from({ length: 2 * n }, (_, i) => (i * 5) & 255);
    d = decodePng(fpEncode({ width: w, height: h, data: ga, depth: 8, channels: 2 }));
    expect(Array.from(d.data.subarray(4, 8))).toEqual([10, 10, 10, 15]);

    const rgb16 = Uint16Array.from({ length: 3 * n }, (_, i) => (i * 997) & 0xffff);
    d = decodePng(fpEncode({ width: w, height: h, data: rgb16, depth: 16, channels: 3 }));
    expect(d.data[3 * 4 + 0]).toBe(((9 * 997) & 0xffff) >> 8);
    expect(d.data[3]).toBe(255);

    const rgba16 = Uint16Array.from({ length: 4 * n }, (_, i) => (i * 4099) & 0xffff);
    d = decodePng(fpEncode({ width: w, height: h, data: rgba16, depth: 16, channels: 4 }));
    expect(d.data[7]).toBe(((7 * 4099) & 0xffff) >> 8);

    const g16 = Uint16Array.from({ length: n }, (_, i) => i * 200);
    d = decodePng(fpEncode({ width: w, height: h, data: g16, depth: 16, channels: 1 }));
    expect(d.data[4 * 5]).toBe((5 * 200) >> 8);

    const palette = [
      [255, 0, 0],
      [0, 255, 0],
      [0, 0, 255],
      [10, 20, 30],
    ];
    const idx = Uint8Array.from({ length: n }, (_, i) => i % 4);
    d = decodePng(fpEncode({ width: w, height: h, data: idx, depth: 8, channels: 1, palette }));
    expect(Array.from(d.data.subarray(0, 16))).toEqual([
      255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 10, 20, 30, 255,
    ]);

    // 2-bit palette with tRNS alpha: rows are packed, 17 px → 5 bytes per row
    const rowBytes = Math.ceil((w * 2) / 8);
    const packed = new Uint8Array(rowBytes * h);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const v = (x + y) % 4;
        packed[y * rowBytes + (x >> 2)] =
          (packed[y * rowBytes + (x >> 2)] ?? 0) | (v << (6 - 2 * (x & 3)));
      }
    // (index 0 translucent: fast-png's encoder writes tRNS only correctly for a translucent prefix)
    const pal4 = palette.map((c, i) => [...c, i === 0 ? 128 : 255]);
    d = decodePng(
      fpEncode({ width: w, height: h, data: packed, depth: 2, channels: 1, palette: pal4 }),
    );
    const at = (x: number, y: number) =>
      Array.from(d.data.subarray(4 * (y * w + x), 4 * (y * w + x) + 4));
    expect(at(16, 0)).toEqual([255, 0, 0, 128]); // (16+0)%4 = 0
    expect(at(0, 1)).toEqual([0, 255, 0, 255]);
    expect(at(16, 3)).toEqual([10, 20, 30, 255]); // 19 % 4 = 3
  });

  it('expands 1-bit grey with scaling', () => {
    const w = 16;
    const h = 16;
    const packed = new Uint8Array(2 * h).fill(0b10100000);
    const d = decodePng(fpEncode({ width: w, height: h, data: packed, depth: 1, channels: 1 }));
    expect(Array.from(d.data.subarray(0, 12))).toEqual([
      255, 255, 255, 255, 0, 0, 0, 255, 255, 255, 255, 255,
    ]);
  });

  it('decodes Adam7 interlaced 8-bit', () => {
    const img = gradCover(23, 19);
    const rgb = new Uint8Array(3 * 23 * 19);
    for (let p = 0; p < 23 * 19; p++) rgb.set(img.data.subarray(4 * p, 4 * p + 3), 3 * p);
    const png = fpEncode(
      { width: 23, height: 19, data: rgb, depth: 8, channels: 3 },
      { interlace: 'Adam7' },
    );
    expect(decodePng(png)).toEqual(img);
  });

  it('ignores iCCP / gAMA (no colour management)', () => {
    const img = gradCover(16, 16);
    const png = withChunk(
      withChunk(encodePng(img), 'gAMA', new Uint8Array([0, 0, 0xb1, 0x8f])),
      'tEXt',
      new TextEncoder().encode('k\0v'),
    );
    expect(decodePng(png)).toEqual(img);
  });

  it('validates dimensions from IHDR before decoding', () => {
    const png = encodePng(gradCover(16, 16));
    const big = png.slice();
    new DataView(big.buffer).setUint32(16, 100_000);
    new DataView(big.buffer).setUint32(20, 100_000);
    expect(() => decodePng(big)).toThrow(expect.objectContaining({ code: 'IMAGE_TOO_LARGE' }));
    const small = png.slice();
    new DataView(small.buffer).setUint32(16, 15);
    expect(() => decodePng(small)).toThrow(expect.objectContaining({ code: 'IMAGE_TOO_SMALL' }));
    expect(() => encodePng({ width: 8, height: 8, data: new Uint8ClampedArray(256) })).toThrow(
      StegoError,
    );
  });

  it('rejects decompression bombs in IDAT', async () => {
    const { deflateSync } = await import('node:zlib');
    // 16x16 RGB needs 16*(1+48)=784 bytes; give it 50 MB of zeros.
    const z = deflateSync(Buffer.alloc(50_000_000));
    const base = encodePng(gradCover(16, 16));
    const ihdr = base.subarray(0, 33);
    const idat = new Uint8Array(12 + z.length);
    new DataView(idat.buffer).setUint32(0, z.length);
    idat.set(new TextEncoder().encode('IDAT'), 4);
    idat.set(z, 8);
    const iend = Uint8Array.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
    const png = Uint8Array.from([...ihdr, ...idat, ...iend]);
    expect(() => decodePng(png)).toThrow(expect.objectContaining({ code: 'UNSUPPORTED_FORMAT' }));
  });

  it('rejects non-PNG and truncated input', () => {
    expect(() => decodePng(new Uint8Array([1, 2, 3]))).toThrow(
      expect.objectContaining({ code: 'UNSUPPORTED_FORMAT' }),
    );
    const png = encodePng(gradCover(16, 16));
    for (const cut of [10, 33, 40, png.length - 12, png.length - 1]) {
      expect(() => decodePng(png.subarray(0, cut))).toThrow(StegoError);
    }
  });
});
