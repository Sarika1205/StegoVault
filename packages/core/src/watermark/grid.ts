// Canonical 256x256 analysis grid: area downsampling of luma, bilinear upsampling of
// the watermark delta, 8x8 DCT basis projections (docs/WATERMARK.md §2).

import type { RgbaImage } from '../analysis/types.js';
import { BLOCK, BLOCKS_PER_SIDE, COEFFS, GRID, N_COEF, N_SLOTS } from './params.js';

/** Per-axis area weights: grid cell i averages [i·n/G, (i+1)·n/G). */
interface AreaAxis {
  start: Int32Array; // first source index of cell i
  weights: Float64Array[]; // weights for start..start+len-1
}

export function areaAxis(n: number): AreaAxis {
  const scale = n / GRID;
  const start = new Int32Array(GRID);
  const weights: Float64Array[] = [];
  for (let i = 0; i < GRID; i++) {
    const lo = i * scale;
    const hi = (i + 1) * scale;
    const x0 = Math.floor(lo);
    const x1 = Math.min(n, Math.ceil(hi));
    const w = new Float64Array(Math.max(0, x1 - x0));
    for (let x = x0; x < x1; x++) {
      const v = Math.min(hi, x + 1) - Math.max(lo, x);
      w[x - x0] = v > 0 ? v / scale : 0;
    }
    start[i] = x0;
    weights.push(w);
  }
  return { start, weights };
}

/** Bilinear (pixel-centre aligned) taps from the grid for each of n output samples. */
interface BilinearAxis {
  i0: Int32Array;
  i1: Int32Array;
  f: Float64Array;
}

export function bilinearAxis(n: number): BilinearAxis {
  const i0 = new Int32Array(n);
  const i1 = new Int32Array(n);
  const f = new Float64Array(n);
  for (let x = 0; x < n; x++) {
    const g = ((x + 0.5) * GRID) / n - 0.5;
    if (g <= 0) {
      i0[x] = 0;
      i1[x] = 0;
      f[x] = 0;
    } else if (g >= GRID - 1) {
      i0[x] = GRID - 1;
      i1[x] = GRID - 1;
      f[x] = 0;
    } else {
      const a = Math.floor(g);
      i0[x] = a;
      i1[x] = a + 1;
      f[x] = g - a;
    }
  }
  return { i0, i1, f };
}

/**
 * Luma (BT.601) of an RGB(A) buffer, area-resampled to GRID×GRID.
 * `stride` is 4 for RGBA, 3 for packed RGB.
 */
export function lumaGrid(
  data: ArrayLike<number>,
  width: number,
  height: number,
  ay: AreaAxis,
  ax: AreaAxis,
  stride = 4,
): Float64Array {
  // tmp[j][x] = Σ_y ay[j][y] · Y[y][x]   (rows first, like (ay @ Y) @ ax.T)
  const tmp = new Float64Array(GRID * width);
  // inverse map: for each source row y, which grid rows touch it
  const rowsOf: { j: number; w: number }[][] = Array.from({ length: height }, () => []);
  for (let j = 0; j < GRID; j++) {
    const w = ay.weights[j] as Float64Array;
    const s = ay.start[j] as number;
    for (let k = 0; k < w.length; k++)
      if ((w[k] as number) !== 0)
        (rowsOf[s + k] as { j: number; w: number }[]).push({ j, w: w[k] as number });
  }
  const luma = new Float64Array(width);
  for (let y = 0; y < height; y++) {
    const targets = rowsOf[y] as { j: number; w: number }[];
    if (targets.length === 0) continue;
    let o = y * width * stride;
    for (let x = 0; x < width; x++, o += stride) {
      luma[x] =
        0.299 * (data[o] as number) +
        0.587 * (data[o + 1] as number) +
        0.114 * (data[o + 2] as number);
    }
    for (const { j, w } of targets) {
      const base = j * width;
      for (let x = 0; x < width; x++)
        tmp[base + x] = (tmp[base + x] as number) + w * (luma[x] as number);
    }
  }
  const grid = new Float64Array(GRID * GRID);
  for (let j = 0; j < GRID; j++) {
    const base = j * width;
    for (let i = 0; i < GRID; i++) {
      const w = ax.weights[i] as Float64Array;
      const s = ax.start[i] as number;
      let acc = 0;
      for (let k = 0; k < w.length; k++) acc += (tmp[base + s + k] as number) * (w[k] as number);
      grid[j * GRID + i] = acc;
    }
  }
  return grid;
}

/** BASIS[k*64 + y*8 + x]: orthonormal DCT-II basis image of COEFFS[k]. */
export const BASIS: Float64Array = (() => {
  const out = new Float64Array(N_COEF * 64);
  COEFFS.forEach(([u, v], k) => {
    const cu = u === 0 ? Math.sqrt(1 / 8) : Math.sqrt(2 / 8);
    const cv = v === 0 ? Math.sqrt(1 / 8) : Math.sqrt(2 / 8);
    for (let y = 0; y < BLOCK; y++) {
      for (let x = 0; x < BLOCK; x++) {
        out[k * 64 + y * 8 + x] =
          cu *
          cv *
          Math.cos(((2 * y + 1) * u * Math.PI) / 16) *
          Math.cos(((2 * x + 1) * v * Math.PI) / 16);
      }
    }
  });
  return out;
})();

/** Slot values: slot s = block·26 + k, blocks in raster order. */
export function coefficients(grid: Float64Array): Float64Array {
  const out = new Float64Array(N_SLOTS);
  for (let b = 0; b < BLOCKS_PER_SIDE * BLOCKS_PER_SIDE; b++) {
    const by = Math.floor(b / BLOCKS_PER_SIDE) * BLOCK;
    const bx = (b % BLOCKS_PER_SIDE) * BLOCK;
    for (let k = 0; k < N_COEF; k++) {
      let acc = 0;
      for (let y = 0; y < BLOCK; y++) {
        const row = (by + y) * GRID + bx;
        for (let x = 0; x < BLOCK; x++)
          acc += (grid[row + x] as number) * (BASIS[k * 64 + y * 8 + x] as number);
      }
      out[b * N_COEF + k] = acc;
    }
  }
  return out;
}

/** Grid-domain pattern Σ_k delta[s]·basis_k per block. */
export function pattern(delta: Float64Array): Float64Array {
  const out = new Float64Array(GRID * GRID);
  for (let b = 0; b < BLOCKS_PER_SIDE * BLOCKS_PER_SIDE; b++) {
    const by = Math.floor(b / BLOCKS_PER_SIDE) * BLOCK;
    const bx = (b % BLOCKS_PER_SIDE) * BLOCK;
    for (let y = 0; y < BLOCK; y++) {
      for (let x = 0; x < BLOCK; x++) {
        let acc = 0;
        for (let k = 0; k < N_COEF; k++)
          acc += (delta[b * N_COEF + k] as number) * (BASIS[k * 64 + y * 8 + x] as number);
        out[(by + y) * GRID + bx + x] = acc;
      }
    }
  }
  return out;
}

/** Population std-dev based perceptual weight per block: clamp((sd + 2) / 12, 0.5, 2). */
export function blockWeights(grid: Float64Array): Float64Array {
  const out = new Float64Array(BLOCKS_PER_SIDE * BLOCKS_PER_SIDE);
  for (let b = 0; b < out.length; b++) {
    const by = Math.floor(b / BLOCKS_PER_SIDE) * BLOCK;
    const bx = (b % BLOCKS_PER_SIDE) * BLOCK;
    let sum = 0;
    for (let y = 0; y < BLOCK; y++)
      for (let x = 0; x < BLOCK; x++) sum += grid[(by + y) * GRID + bx + x] as number;
    const mean = sum / 64;
    let ss = 0;
    for (let y = 0; y < BLOCK; y++) {
      for (let x = 0; x < BLOCK; x++) {
        const d = (grid[(by + y) * GRID + bx + x] as number) - mean;
        ss += d * d;
      }
    }
    const sd = Math.sqrt(ss / 64);
    out[b] = Math.min(2, Math.max(0.5, (sd + 2) / 12));
  }
  return out;
}

/**
 * Writes clamp(floor(base + up(P) + 0.5)) into `out` (RGB only; alpha copied by caller),
 * where up() is the bilinear upsampling of the grid pattern P to full resolution.
 */
export function applyPattern(
  base: RgbaImage,
  p: Float64Array,
  uy: BilinearAxis,
  ux: BilinearAxis,
  out: Uint8ClampedArray,
): void {
  const { width, height, data } = base;
  const rowA = new Float64Array(GRID);
  for (let y = 0; y < height; y++) {
    const j0 = (uy.i0[y] as number) * GRID;
    const j1 = (uy.i1[y] as number) * GRID;
    const fy = uy.f[y] as number;
    for (let i = 0; i < GRID; i++)
      rowA[i] = (1 - fy) * (p[j0 + i] as number) + fy * (p[j1 + i] as number);
    let o = y * width * 4;
    for (let x = 0; x < width; x++, o += 4) {
      const fx = ux.f[x] as number;
      const d =
        (1 - fx) * (rowA[ux.i0[x] as number] as number) + fx * (rowA[ux.i1[x] as number] as number);
      for (let c = 0; c < 3; c++) {
        const v = Math.floor((data[o + c] as number) + d + 0.5);
        out[o + c] = v < 0 ? 0 : v > 255 ? 255 : v;
      }
    }
  }
}
