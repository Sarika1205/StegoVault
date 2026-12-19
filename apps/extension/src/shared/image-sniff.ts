/**
 * Read an image's format and dimensions from its header bytes, before handing it to a
 * decoder. Used to refuse decompression bombs (huge dimensions in a tiny file) without
 * ever allocating the pixel buffer.
 */

export type ImageFormat = 'png' | 'jpeg' | 'gif' | 'webp' | 'bmp';

export interface Sniffed {
  format: ImageFormat;
  width: number;
  height: number;
  /** True for formats that are (usually) lossy, where stealth messages do not survive. */
  lossy: boolean;
}

const be16 = (b: Uint8Array, o: number): number => (((b[o] ?? 0) << 8) | (b[o + 1] ?? 0)) >>> 0;
const le16 = (b: Uint8Array, o: number): number => ((b[o] ?? 0) | ((b[o + 1] ?? 0) << 8)) >>> 0;
const be32 = (b: Uint8Array, o: number): number =>
  (((b[o] ?? 0) << 24) | ((b[o + 1] ?? 0) << 16) | ((b[o + 2] ?? 0) << 8) | (b[o + 3] ?? 0)) >>> 0;
const le32s = (b: Uint8Array, o: number): number =>
  (b[o] ?? 0) | ((b[o + 1] ?? 0) << 8) | ((b[o + 2] ?? 0) << 16) | ((b[o + 3] ?? 0) << 24);

export function isPng(b: Uint8Array): boolean {
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  return b.length >= 8 && sig.every((v, i) => b[i] === v);
}

export function sniffImage(b: Uint8Array): Sniffed | null {
  if (isPng(b)) {
    if (
      b.length < 24 ||
      String.fromCharCode(b[12] ?? 0, b[13] ?? 0, b[14] ?? 0, b[15] ?? 0) !== 'IHDR'
    )
      return null;
    return { format: 'png', width: be32(b, 16), height: be32(b, 20), lossy: false };
  }
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) return sniffJpeg(b);
  if (b.length >= 10 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) {
    return { format: 'gif', width: le16(b, 6), height: le16(b, 8), lossy: false };
  }
  if (b.length >= 30 && ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') return sniffWebp(b);
  if (b.length >= 26 && b[0] === 0x42 && b[1] === 0x4d) {
    return {
      format: 'bmp',
      width: Math.abs(le32s(b, 18)),
      height: Math.abs(le32s(b, 22)),
      lossy: false,
    };
  }
  return null;
}

function ascii(b: Uint8Array, o: number, n: number): string {
  let s = '';
  for (let i = 0; i < n; i++) s += String.fromCharCode(b[o + i] ?? 0);
  return s;
}

function sniffJpeg(b: Uint8Array): Sniffed | null {
  let o = 2;
  while (o + 4 <= b.length) {
    if (b[o] !== 0xff) return null;
    let marker = b[o + 1] ?? 0;
    while (marker === 0xff && o + 2 < b.length) {
      o++;
      marker = b[o + 1] ?? 0;
    }
    o += 2;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (marker === 0xd9 || marker === 0xda) return null;
    if (o + 2 > b.length) return null;
    const len = be16(b, o);
    if (len < 2) return null;
    const isSof =
      marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) {
      if (o + 7 > b.length) return null;
      return { format: 'jpeg', height: be16(b, o + 3), width: be16(b, o + 5), lossy: true };
    }
    o += len;
  }
  return null;
}

function sniffWebp(b: Uint8Array): Sniffed | null {
  const kind = ascii(b, 12, 4);
  if (kind === 'VP8 ') {
    return {
      format: 'webp',
      width: le16(b, 26) & 0x3fff,
      height: le16(b, 28) & 0x3fff,
      lossy: true,
    };
  }
  if (kind === 'VP8L') {
    const bits =
      ((b[21] ?? 0) | ((b[22] ?? 0) << 8) | ((b[23] ?? 0) << 16) | ((b[24] ?? 0) << 24)) >>> 0;
    return {
      format: 'webp',
      width: (bits & 0x3fff) + 1,
      height: ((bits >>> 14) & 0x3fff) + 1,
      lossy: false,
    };
  }
  if (kind === 'VP8X') {
    const w = 1 + ((b[24] ?? 0) | ((b[25] ?? 0) << 8) | ((b[26] ?? 0) << 16));
    const h = 1 + ((b[27] ?? 0) | ((b[28] ?? 0) << 8) | ((b[29] ?? 0) << 16));
    // Lossy unless a VP8L chunk follows; we cannot tell cheaply, so say "maybe" (lossy).
    return { format: 'webp', width: w, height: h, lossy: !containsAscii(b, 'VP8L') };
  }
  return null;
}

function containsAscii(b: Uint8Array, s: string): boolean {
  const n = Math.min(b.length, 4096) - s.length;
  outer: for (let i = 0; i <= n; i++) {
    for (let j = 0; j < s.length; j++) if (b[i + j] !== s.charCodeAt(j)) continue outer;
    return true;
  }
  return false;
}
