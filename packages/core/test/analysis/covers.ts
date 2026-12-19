// Deterministic synthetic "natural-ish" covers for tests: smooth gradients, a few
// soft shapes, sinusoidal texture and Gaussian sensor noise.

import type { RgbaImage } from '../../src/analysis/types.js';

export function rng(seed: number): () => number {
  let s = seed >>> 0 || 0x9e3779b9;
  return () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 4294967296;
  };
}

export function gauss(r: () => number): number {
  const u = Math.max(r(), 1e-12);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * r());
}

export function syntheticCover(seed: number, width = 320, height = 240, noise = 2.5): RgbaImage {
  const r = rng(seed);
  const data = new Uint8ClampedArray(width * height * 4);
  const m = Math.max(width, height);
  const p = Array.from({ length: 12 }, () => r());
  const cx = r() * width,
    cy = r() * height,
    rad = (0.15 + 0.2 * r()) * m;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const nx = x / m,
        ny = y / m;
      const inBlob = Math.hypot(x - cx, y - cy) < rad ? 1 : 0;
      for (let c = 0; c < 3; c++) {
        const a = p[c * 4] as number,
          b = p[c * 4 + 1] as number;
        const f = p[c * 4 + 2] as number,
          g = p[c * 4 + 3] as number;
        const v =
          50 +
          120 * (a * nx + b * ny) +
          30 * Math.sin(6 * f * nx + 4 * g * ny) +
          35 * inBlob * (c === 0 ? 1 : -0.5) +
          noise * gauss(r);
        data[(y * width + x) * 4 + c] = Math.round(v);
      }
      data[(y * width + x) * 4 + 3] = 255;
    }
  }
  return { width, height, data };
}

/** Plain LSB replacement on a random `fill` fraction of R,G,B samples. */
export function lsbReplace(img: RgbaImage, fill: number, seed: number): RgbaImage {
  const r = rng(seed);
  const data = new Uint8ClampedArray(img.data);
  for (let i = 0; i < data.length; i++) {
    if ((i & 3) === 3) continue;
    if (r() < fill) data[i] = ((data[i] as number) & 0xfe) | (r() < 0.5 ? 1 : 0);
  }
  return { width: img.width, height: img.height, data };
}

/** ±1 LSB matching on a random `fill` fraction of R,G,B samples. */
export function lsbMatch(img: RgbaImage, fill: number, seed: number): RgbaImage {
  const r = rng(seed);
  const data = new Uint8ClampedArray(img.data);
  for (let i = 0; i < data.length; i++) {
    if ((i & 3) === 3) continue;
    if (r() < fill) {
      const bit = r() < 0.5 ? 1 : 0;
      const v = data[i] as number;
      if ((v & 1) !== bit) {
        let s = r() < 0.5 ? -1 : 1;
        if (v === 0) s = 1;
        if (v === 255) s = -1;
        data[i] = v + s;
      }
    }
  }
  return { width: img.width, height: img.height, data };
}
