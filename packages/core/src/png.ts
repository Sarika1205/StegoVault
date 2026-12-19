/**
 * PNG in/out (FORMAT.md §3). Decoding always yields 8-bit RGBA with raw sample values
 * (no colour management: iCCP/gAMA/sRGB/cHRM are ignored). Dimensions are validated from
 * IHDR and the IDAT stream is inflated under a hard cap *before* the full decode, so
 * oversized images and decompression bombs are rejected without large allocations.
 */
import { decode as fastDecode, encode as fastEncode } from 'fast-png';
import { Unzlib } from 'fflate';
import { StegoError } from './errors.js';
import type { RgbaImage } from './image.js';
import { validateDimensions } from './layout.js';

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const ALLOWED_DEPTHS: Record<number, readonly number[]> = {
  0: [1, 2, 4, 8, 16],
  2: [8, 16],
  3: [1, 2, 4, 8],
  4: [8, 16],
  6: [8, 16],
};

export interface PngHeader {
  width: number;
  height: number;
  depth: number;
  colorType: number;
  interlace: number;
}

function unsupported(msg?: string): StegoError {
  return new StegoError('UNSUPPORTED_FORMAT', msg);
}

function u32(b: Uint8Array, o: number): number {
  return (
    (((b[o] ?? 0) << 24) | ((b[o + 1] ?? 0) << 16) | ((b[o + 2] ?? 0) << 8) | (b[o + 3] ?? 0)) >>> 0
  );
}

function typeOf(b: Uint8Array, o: number): string {
  return String.fromCharCode(b[o] ?? 0, b[o + 1] ?? 0, b[o + 2] ?? 0, b[o + 3] ?? 0);
}

export function hasPngSignature(bytes: Uint8Array): boolean {
  return bytes.length >= 8 && SIGNATURE.every((v, i) => bytes[i] === v);
}

/** Parse and validate IHDR only (cheap). Throws UNSUPPORTED_FORMAT / IMAGE_TOO_*. */
export function readPngHeader(bytes: Uint8Array): PngHeader {
  if (!(bytes instanceof Uint8Array) || !hasPngSignature(bytes))
    throw unsupported('Not a PNG file.');
  if (bytes.length < 33 || u32(bytes, 8) !== 13 || typeOf(bytes, 12) !== 'IHDR') {
    throw unsupported('Missing PNG header.');
  }
  const width = u32(bytes, 16);
  const height = u32(bytes, 20);
  const depth = bytes[24] ?? 0;
  const colorType = bytes[25] ?? 0;
  const interlace = bytes[28] ?? 0;
  validateDimensions(width, height);
  const allowed = ALLOWED_DEPTHS[colorType];
  if (!allowed || !allowed.includes(depth)) throw unsupported('Unsupported PNG colour type.');
  if (bytes[26] !== 0 || bytes[27] !== 0 || interlace > 1)
    throw unsupported('Unsupported PNG method.');
  if (interlace === 1 && depth < 8)
    throw unsupported('Interlaced low-bit-depth PNG is not supported.');
  return { width, height, depth, colorType, interlace };
}

function rawSize(hdr: PngHeader): number {
  const bits = hdr.depth * (CHANNELS[hdr.colorType] ?? 1);
  const line = (w: number): number => 1 + Math.ceil((w * bits) / 8);
  if (hdr.interlace === 0) return hdr.height * line(hdr.width);
  // Adam7 passes: [xStart, yStart, xStep, yStep]
  const passes = [
    [0, 0, 8, 8],
    [4, 0, 8, 8],
    [0, 4, 4, 8],
    [2, 0, 4, 4],
    [0, 2, 2, 4],
    [1, 0, 2, 2],
    [0, 1, 1, 2],
  ] as const;
  let total = 0;
  for (const [x0, y0, dx, dy] of passes) {
    const pw = Math.ceil((hdr.width - x0) / dx);
    const ph = Math.ceil((hdr.height - y0) / dy);
    if (pw > 0 && ph > 0) total += ph * line(pw);
  }
  return total;
}

/** Walk chunks, inflate IDAT under a cap equal to the exact expected size. */
function checkImageData(bytes: Uint8Array, hdr: PngHeader): void {
  const expected = rawSize(hdr);
  let produced = 0;
  let finished = false;
  const z = new Unzlib((chunk, final) => {
    produced += chunk.length;
    if (produced > expected) throw unsupported('PNG image data is larger than declared.');
    if (final) finished = true;
  });
  let off = 8;
  let sawIdat = false;
  let idatDone = false;
  let pending: Uint8Array | null = null;
  const STEP = 1024;
  const feed = (data: Uint8Array, final: boolean): void => {
    for (let o = 0; o < data.length; o += STEP) {
      const end = Math.min(data.length, o + STEP);
      z.push(data.subarray(o, end), final && end === data.length);
    }
    if (final && data.length === 0) z.push(new Uint8Array(0), true);
  };
  try {
    while (true) {
      if (off + 12 > bytes.length) throw unsupported('Truncated PNG.');
      const len = u32(bytes, off);
      const type = typeOf(bytes, off + 4);
      if (len > 0x7fffffff || off + 12 + len > bytes.length) throw unsupported('Truncated PNG.');
      const body = bytes.subarray(off + 8, off + 8 + len);
      if (type === 'IDAT') {
        if (idatDone) throw unsupported('Non-consecutive IDAT chunks.');
        sawIdat = true;
        if (pending) feed(pending, false);
        pending = body;
      } else {
        if (sawIdat) idatDone = true;
        if (type === 'IEND') break;
      }
      off += 12 + len;
    }
    if (!sawIdat || !pending) throw unsupported('PNG has no image data.');
    feed(pending, true);
  } catch (e) {
    if (e instanceof StegoError) throw e;
    throw unsupported('Corrupt PNG image data.');
  }
  if (!finished || produced !== expected) throw unsupported('PNG image data has the wrong size.');
}

/** Decode a PNG to 8-bit RGBA (exact sample values, tRNS applied, no colour management). */
export function decodePng(bytes: Uint8Array): RgbaImage {
  const hdr = readPngHeader(bytes);
  checkImageData(bytes, hdr);
  let png: ReturnType<typeof fastDecode>;
  try {
    png = fastDecode(bytes);
  } catch {
    throw unsupported('Corrupt PNG.');
  }
  if (png.width !== hdr.width || png.height !== hdr.height) throw unsupported('Corrupt PNG.');
  try {
    return toRgba8(png, hdr);
  } catch (e) {
    if (e instanceof StegoError) throw e;
    throw unsupported('Corrupt PNG.');
  }
}

type Decoded = ReturnType<typeof fastDecode>;

function toRgba8(png: Decoded, hdr: PngHeader): RgbaImage {
  const { width: w, height: h, depth, colorType } = hdr;
  const n = w * h;
  const out = new Uint8ClampedArray(4 * n);
  const ch = CHANNELS[colorType] ?? 1;
  const src = png.data;

  // Sample accessor yielding 8-bit values (palette indices stay raw).
  let sample: (p: number, c: number) => number;
  if (depth === 16) {
    sample = (p, c) => ((src[p * ch + c] ?? 0) >>> 8) & 0xff;
  } else if (depth === 8) {
    sample = (p, c) => src[p * ch + c] ?? 0;
  } else {
    const rowBytes = Math.ceil((w * depth) / 8);
    const mask = (1 << depth) - 1;
    const perByte = 8 / depth;
    sample = (p) => {
      const y = Math.floor(p / w);
      const x = p - y * w;
      const byte = src[y * rowBytes + Math.floor(x / perByte)] ?? 0;
      const shift = 8 - depth * ((x % perByte) + 1);
      return (byte >>> shift) & mask;
    };
  }
  const scale = depth < 8 && colorType === 0 ? 255 / ((1 << depth) - 1) : 1;

  if (src.length < n * ch && depth >= 8) throw unsupported('Corrupt PNG.');
  const trns = png.transparency;
  switch (colorType) {
    case 0: {
      const key = trns && trns.length >= 1 ? (trns[0] ?? -1) : -1;
      for (let p = 0; p < n; p++) {
        const raw = depth === 16 ? (src[p] ?? 0) : sample(p, 0);
        const g = depth === 16 ? raw >>> 8 : Math.round(raw * scale);
        out[4 * p] = g;
        out[4 * p + 1] = g;
        out[4 * p + 2] = g;
        out[4 * p + 3] = raw === key ? 0 : 255;
      }
      break;
    }
    case 2: {
      const hasKey = trns !== undefined && trns.length >= 3;
      for (let p = 0; p < n; p++) {
        let transparent = hasKey;
        for (let c = 0; c < 3; c++) {
          out[4 * p + c] = sample(p, c);
          if (hasKey && (src[p * 3 + c] ?? 0) !== trns[c]) transparent = false;
        }
        out[4 * p + 3] = transparent ? 0 : 255;
      }
      break;
    }
    case 3: {
      const pal = png.palette;
      if (!pal || pal.length === 0) throw unsupported('PNG palette missing.');
      for (let p = 0; p < n; p++) {
        const entry = pal[sample(p, 0)];
        if (!entry) throw unsupported('PNG palette index out of range.');
        out[4 * p] = entry[0] ?? 0;
        out[4 * p + 1] = entry[1] ?? 0;
        out[4 * p + 2] = entry[2] ?? 0;
        out[4 * p + 3] = entry.length >= 4 ? (entry[3] ?? 255) : 255;
      }
      break;
    }
    case 4: {
      for (let p = 0; p < n; p++) {
        const g = sample(p, 0);
        out[4 * p] = g;
        out[4 * p + 1] = g;
        out[4 * p + 2] = g;
        out[4 * p + 3] = sample(p, 1);
      }
      break;
    }
    default: {
      if (depth === 8) {
        out.set(src.subarray(0, 4 * n));
      } else {
        for (let i = 0; i < 4 * n; i++) out[i] = ((src[i] ?? 0) >>> 8) & 0xff;
      }
    }
  }
  return { width: w, height: h, data: out };
}

/** Encode 8-bit RGBA as PNG: RGB when fully opaque, else RGBA; no ancillary chunks. */
export function encodePng(img: RgbaImage): Uint8Array {
  validateDimensions(img.width, img.height);
  const n = img.width * img.height;
  const d = img.data;
  if (d.length !== 4 * n) throw new StegoError('BAD_INPUT', 'Image data length does not match.');
  let opaque = true;
  for (let i = 3; i < d.length; i += 4) {
    if (d[i] !== 255) {
      opaque = false;
      break;
    }
  }
  let data: Uint8Array;
  if (opaque) {
    data = new Uint8Array(3 * n);
    for (let p = 0, q = 0; p < 4 * n; p += 4, q += 3) {
      data[q] = d[p] ?? 0;
      data[q + 1] = d[p + 1] ?? 0;
      data[q + 2] = d[p + 2] ?? 0;
    }
  } else {
    data = new Uint8Array(d.buffer, d.byteOffset, d.length);
  }
  return fastEncode(
    { width: img.width, height: img.height, data, depth: 8, channels: opaque ? 3 : 4 },
    { zlib: { level: 6 } },
  );
}
