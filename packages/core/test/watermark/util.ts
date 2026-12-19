import { readFileSync } from 'node:fs';
import { decode as decodePng } from 'fast-png';
import * as jpeg from 'jpeg-js';
import type { RgbaImage } from '../../src/analysis/types.js';

export function toRgba(
  width: number,
  height: number,
  src: ArrayLike<number>,
  channels: number,
): RgbaImage {
  const n = width * height;
  const data = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < 3; c++) data[i * 4 + c] = src[i * channels + c] as number;
    data[i * 4 + 3] = channels === 4 ? (src[i * channels + 3] as number) : 255;
  }
  return { width, height, data };
}

export function loadPng(url: URL): RgbaImage {
  const png = decodePng(readFileSync(url));
  if (png.depth !== 8) throw new Error('8-bit PNG expected');
  return toRgba(png.width, png.height, png.data, png.channels);
}

export function loadJpeg(url: URL): RgbaImage {
  const j = jpeg.decode(readFileSync(url), { useTArray: true, formatAsRGBA: true });
  return toRgba(j.width, j.height, j.data, 4);
}

/** JPEG encode + decode with jpeg-js (baseline, 4:2:0). */
export function jpegRoundtrip(img: RgbaImage, quality: number): RgbaImage {
  const enc = jpeg.encode({ width: img.width, height: img.height, data: img.data }, quality);
  const dec = jpeg.decode(enc.data, { useTArray: true, formatAsRGBA: true });
  return toRgba(dec.width, dec.height, dec.data, 4);
}

/** Separable resampling: area averaging when shrinking, bilinear when enlarging. */
export function resize(img: RgbaImage, factor: number): RgbaImage {
  const W = Math.round(img.width * factor);
  const H = Math.round(img.height * factor);
  const taps = (n: number, m: number): { idx: number[]; w: number[] }[] => {
    const out: { idx: number[]; w: number[] }[] = [];
    const s = n / m;
    for (let i = 0; i < m; i++) {
      const idx: number[] = [];
      const w: number[] = [];
      if (s >= 1) {
        const lo = i * s,
          hi = (i + 1) * s;
        for (let x = Math.floor(lo); x < Math.min(n, Math.ceil(hi)); x++) {
          idx.push(x);
          w.push((Math.min(hi, x + 1) - Math.max(lo, x)) / s);
        }
      } else {
        const g = Math.min(n - 1, Math.max(0, (i + 0.5) * s - 0.5));
        const a = Math.floor(g);
        const b = Math.min(n - 1, a + 1);
        idx.push(a, b);
        w.push(1 - (g - a), g - a);
      }
      out.push({ idx, w });
    }
    return out;
  };
  const tx = taps(img.width, W),
    ty = taps(img.height, H);
  const tmp = new Float64Array(img.height * W * 3);
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < W; x++) {
      const t = tx[x] as { idx: number[]; w: number[] };
      for (let c = 0; c < 3; c++) {
        let acc = 0;
        t.idx.forEach(
          (sx, k) =>
            (acc += (img.data[(y * img.width + sx) * 4 + c] as number) * (t.w[k] as number)),
        );
        tmp[(y * W + x) * 3 + c] = acc;
      }
    }
  }
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    const t = ty[y] as { idx: number[]; w: number[] };
    for (let x = 0; x < W; x++) {
      for (let c = 0; c < 3; c++) {
        let acc = 0;
        t.idx.forEach(
          (sy, k) => (acc += (tmp[(sy * W + x) * 3 + c] as number) * (t.w[k] as number)),
        );
        data[(y * W + x) * 4 + c] = Math.round(acc);
      }
      data[(y * W + x) * 4 + 3] = 255;
    }
  }
  return { width: W, height: H, data };
}
