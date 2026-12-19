// Amplified difference heatmap; mirrors python/stegovault/analysis.py diff_heatmap.

import type { RgbaImage } from './types.js';

/** Default signal accent, rgb(214, 64, 36). */
export const DEFAULT_ACCENT: readonly [number, number, number] = [214, 64, 36];

/**
 * Visualise where `b` differs from `a`. Unchanged pixels become a dim grey
 * `round(0.35 * luma(a))`; a changed pixel (max channel difference d > 0) blends to
 * `accent` with weight `t = min(1, 0.35 + d * amplify / 255)`, so even a ±1 change
 * is clearly visible. Output is opaque.
 */
export function diffHeatmap(
  a: RgbaImage,
  b: RgbaImage,
  amplify = 64,
  accent: readonly [number, number, number] = DEFAULT_ACCENT,
): RgbaImage {
  if (a.width !== b.width || a.height !== b.height) {
    throw new RangeError('BAD_INPUT: images differ in size');
  }
  const n = a.width * a.height;
  if (a.data.length !== n * 4 || b.data.length !== n * 4) {
    throw new RangeError('BAD_INPUT: inconsistent RgbaImage');
  }
  const out = new Uint8ClampedArray(n * 4);
  const da = a.data;
  const db = b.data;
  const [ar, ag, ab] = accent;
  for (let i = 0; i < n * 4; i += 4) {
    const r = da[i] as number,
      g = da[i + 1] as number,
      bl = da[i + 2] as number;
    const luma = (299 * r + 587 * g + 114 * bl) / 1000;
    const grey = Math.floor(luma * 0.35 + 0.5);
    const d = Math.max(
      Math.abs(r - (db[i] as number)),
      Math.abs(g - (db[i + 1] as number)),
      Math.abs(bl - (db[i + 2] as number)),
    );
    if (d === 0) {
      out[i] = grey;
      out[i + 1] = grey;
      out[i + 2] = grey;
    } else {
      const t = Math.min(1, 0.35 + (d * amplify) / 255);
      out[i] = Math.floor(grey * (1 - t) + ar * t + 0.5);
      out[i + 1] = Math.floor(grey * (1 - t) + ag * t + 0.5);
      out[i + 2] = Math.floor(grey * (1 - t) + ab * t + 0.5);
    }
    out[i + 3] = 255;
  }
  return { width: a.width, height: a.height, data: out };
}
