// Classic LSB steganalysis: chi-square (Westfeld & Pfitzmann 1999), RS analysis
// (Fridrich, Goljan & Du 2001) and LSB-plane entropy. Mirrors
// python/stegovault/analysis.py; see docs/WATERMARK.md "Steganalysis".

import { gammq } from './special.js';
import type { AnalysisReport, RgbaImage } from './types.js';

/** RS analysis looks at no more than this many pixels (fixed row stride beyond it). */
export const RS_MAX_PIXELS = 1_000_000;
export const CHI_SUSPICIOUS_P = 0.95;
export const RS_SUSPICIOUS_RATE = 0.05;

function check(img: RgbaImage): void {
  if (
    !Number.isInteger(img.width) ||
    !Number.isInteger(img.height) ||
    img.width < 1 ||
    img.height < 1 ||
    img.data.length !== img.width * img.height * 4
  ) {
    throw new RangeError('BAD_INPUT: inconsistent RgbaImage');
  }
}

export interface ChiSquareResult {
  pValue: number;
  suspicious: boolean;
  statistic: number;
  dof: number;
}

/** Pairs-of-values test on the pooled R,G,B histogram; pairs with expected count < 5 skipped. */
export function chiSquare(img: RgbaImage): ChiSquareResult {
  check(img);
  const hist = new Float64Array(256);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    {
      const v = d[i] as number;
      hist[v] = (hist[v] as number) + 1;
    }
    {
      const v = d[i + 1] as number;
      hist[v] = (hist[v] as number) + 1;
    }
    {
      const v = d[i + 2] as number;
      hist[v] = (hist[v] as number) + 1;
    }
  }
  let stat = 0;
  let used = 0;
  for (let k = 0; k < 128; k++) {
    const even = hist[2 * k] as number;
    const e = (even + (hist[2 * k + 1] as number)) / 2;
    if (e >= 5) {
      const diff = even - e;
      stat += (diff * diff) / e;
      used++;
    }
  }
  const dof = used - 1;
  const pValue = dof < 1 ? 0 : gammq(dof / 2, stat / 2);
  return { pValue, suspicious: pValue > CHI_SUSPICIOUS_P, statistic: stat, dof };
}

function rsRowStride(width: number, height: number): number {
  const rowsAllowed = Math.max(1, Math.floor(RS_MAX_PIXELS / width));
  return Math.max(1, Math.ceil(height / rowsAllowed));
}

const fneg = (v: number): number => ((v + 1) ^ 1) - 1;

function rsChannel(img: RgbaImage, ch: number, stride: number): number {
  const { width, height, data } = img;
  const gw = Math.floor(width / 4);
  if (gw === 0) return 0;
  // counters: [R_M, S_M, R_-M, S_-M] for the image, then for the LSB-flipped image
  let rm = 0,
    sm = 0,
    rn = 0,
    sn = 0,
    rm1 = 0,
    sm1 = 0,
    rn1 = 0,
    sn1 = 0;
  let n = 0;
  for (let y = 0; y < height; y += stride) {
    let o = y * width * 4 + ch;
    for (let g = 0; g < gw; g++, o += 16) {
      for (let flip = 0; flip < 2; flip++) {
        const a = (data[o] as number) ^ flip;
        const b = (data[o + 4] as number) ^ flip;
        const c = (data[o + 8] as number) ^ flip;
        const e = (data[o + 12] as number) ^ flip;
        const f0 = Math.abs(b - a) + Math.abs(c - b) + Math.abs(e - c);
        const bp = b ^ 1,
          cp = c ^ 1;
        const fp = Math.abs(bp - a) + Math.abs(cp - bp) + Math.abs(e - cp);
        const bn = fneg(b),
          cn = fneg(c);
        const fn = Math.abs(bn - a) + Math.abs(cn - bn) + Math.abs(e - cn);
        if (flip === 0) {
          if (fp > f0) rm++;
          else if (fp < f0) sm++;
          if (fn > f0) rn++;
          else if (fn < f0) sn++;
        } else {
          if (fp > f0) rm1++;
          else if (fp < f0) sm1++;
          if (fn > f0) rn1++;
          else if (fn < f0) sn1++;
        }
      }
      n++;
    }
  }
  const d0 = (rm - sm) / n;
  const d1 = (rm1 - sm1) / n;
  const dn0 = (rn - sn) / n;
  const dn1 = (rn1 - sn1) / n;
  const qa = 2 * (d1 + d0);
  const qb = dn0 - dn1 - d1 - 3 * d0;
  const qc = d0 - dn0;
  let x: number;
  if (Math.abs(qa) < 1e-12) {
    if (Math.abs(qb) < 1e-12) return 0;
    x = -qc / qb;
  } else {
    let disc = qb * qb - 4 * qa * qc;
    if (disc < 0) disc = 0;
    const sq = Math.sqrt(disc);
    const x1 = (-qb + sq) / (2 * qa);
    const x2 = (-qb - sq) / (2 * qa);
    x = Math.abs(x1) <= Math.abs(x2) ? x1 : x2;
  }
  if (Math.abs(x - 0.5) < 1e-12) return 1;
  const p = x / (x - 0.5);
  return Math.min(1, Math.max(0, p));
}

export interface RsResult {
  estimatedRate: number;
  suspicious: boolean;
  perChannel: [number, number, number];
}

/** RS analysis with 1x4 horizontal groups and mask [0,1,1,0]. */
export function rsAnalysis(img: RgbaImage): RsResult {
  check(img);
  const stride = rsRowStride(img.width, img.height);
  const per: [number, number, number] = [
    rsChannel(img, 0, stride),
    rsChannel(img, 1, stride),
    rsChannel(img, 2, stride),
  ];
  const estimatedRate = (per[0] + per[1] + per[2]) / 3;
  return { estimatedRate, suspicious: estimatedRate > RS_SUSPICIOUS_RATE, perChannel: per };
}

/** Entropy of 2x2 LSB patterns per channel (non-overlapping blocks) / 4: bits per LSB. */
export function lsbEntropy(img: RgbaImage): number {
  check(img);
  const { width, data } = img;
  const h = img.height & ~1;
  const w = width & ~1;
  if (h === 0 || w === 0) return 0;
  const counts = new Float64Array(16);
  for (let y = 0; y < h; y += 2) {
    const r0 = y * width * 4;
    const r1 = r0 + width * 4;
    for (let x = 0; x < w; x += 2) {
      const o0 = r0 + x * 4;
      const o1 = r1 + x * 4;
      for (let ch = 0; ch < 3; ch++) {
        const code =
          ((data[o0 + ch] as number) & 1) |
          (((data[o0 + 4 + ch] as number) & 1) << 1) |
          (((data[o1 + ch] as number) & 1) << 2) |
          (((data[o1 + 4 + ch] as number) & 1) << 3);
        counts[code] = (counts[code] as number) + 1;
      }
    }
  }
  let total = 0;
  for (let k = 0; k < 16; k++) total += counts[k] as number;
  let ent = 0;
  for (let k = 0; k < 16; k++) {
    const c = counts[k] as number;
    if (c > 0) {
      const q = c / total;
      ent -= q * Math.log2(q);
    }
  }
  return ent / 4;
}

/** Full detectability report (chi-square, RS, LSB entropy). */
export function analyze(img: RgbaImage): AnalysisReport {
  const chi = chiSquare(img);
  const rs = rsAnalysis(img);
  return {
    chiSquare: { pValue: chi.pValue, suspicious: chi.suspicious },
    rs: { estimatedRate: rs.estimatedRate, suspicious: rs.suspicious },
    lsbEntropy: lsbEntropy(img),
  };
}
