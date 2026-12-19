// Robust watermark: keyed spread spectrum in the 8x8 DCT of a canonical 256x256 luma
// grid, rate-1/3 K=7 convolutional code, soft Viterbi. Normative: docs/WATERMARK.md.
// Mirrors python/stegovault/watermark.py.
//
// Not a confidentiality feature: the ID is keyed, not encrypted.

import type { RgbaImage } from '../analysis/types.js';
import { convEncode, messageBits, parseMessage, viterbi } from './ecc.js';
import { WatermarkError } from './errors.js';
import {
  applyPattern,
  areaAxis,
  bilinearAxis,
  blockWeights,
  coefficients,
  lumaGrid,
  pattern,
} from './grid.js';
import { layout, type Layout } from './keyed.js';
import {
  BASE_AMPLITUDE,
  BUDGET_FACTOR,
  CODED_BITS,
  confidenceFromRho,
  DEFAULT_STRENGTH,
  EMBED_ITERATIONS,
  MAX_PIXELS,
  MIN_SIDE,
  N_COEF,
  N_SLOTS,
  RHO_FOUND,
  RHO_VERIFIED,
} from './params.js';

function checkImage(img: RgbaImage): void {
  const { width, height, data } = img;
  if (!Number.isInteger(width) || !Number.isInteger(height) || data.length !== width * height * 4) {
    throw new WatermarkError('BAD_INPUT', 'inconsistent RgbaImage');
  }
  if (width < MIN_SIDE || height < MIN_SIDE) throw new WatermarkError('IMAGE_TOO_SMALL');
  if (width * height > MAX_PIXELS) throw new WatermarkError('IMAGE_TOO_LARGE');
}

function correlations(
  coefs: Float64Array,
  lay: Layout,
): { corr: Float64Array; counts: Float64Array } {
  const sums = new Float64Array(CODED_BITS);
  const counts = new Float64Array(CODED_BITS);
  for (let s = 0; s < N_SLOTS; s++) {
    const b = lay.bitOfSlot[s] as number;
    sums[b] = (sums[b] as number) + (coefs[s] as number) * (lay.chip[s] as number);
    counts[b] = (counts[b] as number) + 1;
  }
  const corr = new Float64Array(CODED_BITS);
  for (let i = 0; i < CODED_BITS; i++) corr[i] = (sums[i] as number) / (counts[i] as number);
  return { corr, counts };
}

export interface WatermarkEmbedResult {
  image: RgbaImage;
  /** dB over R,G,B. */
  psnr: number;
  /**
   * The fresh marked image decodes to `id` with rho ≥ 0.80 (margin for recompression).
   * False on covers the watermark cannot hold within its distortion budget, e.g. strong
   * periodic high-contrast patterns (docs/WATERMARK.md §6).
   */
  verified: boolean;
}

/**
 * Embed a 1–8 byte `id` under `key`. Returns a new image (alpha untouched) and the
 * measured PSNR over R,G,B. Default strength 1.0 gives ≈ 39–42 dB.
 */
export async function watermarkEmbed(
  img: RgbaImage,
  key: string,
  id: Uint8Array,
  opts: { strength?: number } = {},
): Promise<WatermarkEmbedResult> {
  checkImage(img);
  if (!(id instanceof Uint8Array) || id.length < 1 || id.length > 8) {
    throw new WatermarkError('BAD_INPUT', 'id must be 1..8 bytes');
  }
  const strength = opts.strength ?? DEFAULT_STRENGTH;
  if (!(typeof strength === 'number' && strength > 0 && strength <= 8)) {
    throw new WatermarkError('BAD_INPUT', 'strength must be in (0, 8]');
  }
  const { width, height } = img;
  const ay = areaAxis(height),
    ax = areaAxis(width);
  const uy = bilinearAxis(height),
    ux = bilinearAxis(width);
  const lay = await layout(key);
  const codeBits = convEncode(messageBits(id));
  const coded = new Float64Array(CODED_BITS);
  for (let i = 0; i < CODED_BITS; i++) coded[i] = (codeBits[i] as number) * 2 - 1;
  const target = BASE_AMPLITUDE * strength;

  const bw = blockWeights(lumaGrid(img.data, width, height, ay, ax));
  const weights = new Float64Array(N_SLOTS);
  const wsum = new Float64Array(CODED_BITS);
  for (let s = 0; s < N_SLOTS; s++) {
    weights[s] = bw[Math.floor(s / N_COEF)] as number;
    const bi = lay.bitOfSlot[s] as number;
    wsum[bi] = (wsum[bi] as number) + (weights[s] as number);
  }

  const delta = new Float64Array(N_SLOTS);
  const out = new Uint8ClampedArray(img.data);
  let current: Uint8ClampedArray = img.data;
  const t = new Float64Array(CODED_BITS);
  const spent = new Float64Array(CODED_BITS); // correlation units added per bit
  const budget = BUDGET_FACTOR * target;
  for (let it = 0; it < EMBED_ITERATIONS; it++) {
    const { corr, counts } = correlations(
      coefficients(lumaGrid(current, width, height, ay, ax)),
      lay,
    );
    for (let i = 0; i < CODED_BITS; i++) {
      const c = coded[i] as number;
      const short = target - c * (corr[i] as number);
      const add = Math.min(Math.max(short, 0), budget - (spent[i] as number));
      spent[i] = (spent[i] as number) + add;
      t[i] = (add * c * (counts[i] as number)) / (wsum[i] as number);
    }
    for (let s = 0; s < N_SLOTS; s++) {
      delta[s] =
        (delta[s] as number) +
        (t[lay.bitOfSlot[s] as number] as number) *
          (weights[s] as number) *
          (lay.chip[s] as number);
    }
    applyPattern(img, pattern(delta), uy, ux, out);
    current = out;
  }

  let se = 0;
  const src = img.data;
  for (let o = 0; o < src.length; o += 4) {
    for (let c = 0; c < 3; c++) {
      const d = (out[o + c] as number) - (src[o + c] as number);
      se += d * d;
    }
  }
  const mse = se / (width * height * 3);
  const psnr = mse === 0 ? Infinity : 10 * Math.log10((255 * 255) / mse);
  const check = detectData(out, width, height, lay);
  const verified =
    check.found && check.id !== undefined && equalBytes(check.id, id) && check.rho >= RHO_VERIFIED;
  return { image: { width, height, data: out }, psnr, verified };
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/** Detailed detection result (superset of the API shape). */
export interface WatermarkDetection {
  found: boolean;
  id?: Uint8Array;
  confidence: number;
  /** Normalised correlation of the soft values with the decoded codeword. */
  rho: number;
}

/** Look for a watermark under `key`. `found` requires valid framing + CRC and rho ≥ 0.70. */
export async function watermarkDetect(img: RgbaImage, key: string): Promise<WatermarkDetection> {
  checkImage(img);
  return detectData(img.data, img.width, img.height, await layout(key));
}

function detectData(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  lay: Layout,
): WatermarkDetection {
  const grid = lumaGrid(data, width, height, areaAxis(height), areaAxis(width));
  const { corr } = correlations(coefficients(grid), lay);
  const bits = viterbi(corr);
  const recoded = convEncode(bits);
  let dot = 0,
    nn = 0;
  for (let i = 0; i < CODED_BITS; i++) {
    const c = corr[i] as number;
    dot += ((recoded[i] as number) * 2 - 1) * c;
    nn += c * c;
  }
  const norm = Math.sqrt(nn) * Math.sqrt(CODED_BITS);
  const rho = norm === 0 ? 0 : dot / norm;
  const id = parseMessage(bits);
  const found = id !== null && rho >= RHO_FOUND;
  const confidence = id !== null ? confidenceFromRho(rho) : Math.min(confidenceFromRho(rho), 0.1);
  return found ? { found, id: id, confidence, rho } : { found, confidence, rho };
}
