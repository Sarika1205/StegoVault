// Watermark constants (docs/WATERMARK.md §2). Must match python/stegovault/watermark.py.

export const GRID = 256;
export const BLOCK = 8;
export const BLOCKS_PER_SIDE = GRID / BLOCK; // 32
/** (u, v) = (vertical, horizontal) DCT frequencies, 4 ≤ u+v ≤ 7, in this order. */
export const COEFFS: ReadonlyArray<readonly [number, number]> = (() => {
  const out: [number, number][] = [];
  for (let s = 4; s <= 7; s++) for (let u = 0; u <= s; u++) out.push([u, s - u]);
  return out;
})();
export const N_COEF = COEFFS.length; // 26
export const N_SLOTS = BLOCKS_PER_SIDE * BLOCKS_PER_SIDE * N_COEF; // 26624
export const INFO_BITS = 88; // len(1) + id(8) + crc16(2)
export const TAIL = 6;
export const GENERATORS = [0o133, 0o171, 0o165] as const;
export const CODED_BITS = (INFO_BITS + TAIL) * GENERATORS.length; // 282
export const BASE_AMPLITUDE = 3.0;
export const DEFAULT_STRENGTH = 1.0;
export const EMBED_ITERATIONS = 3;
/** Cap on the total correction per coded bit, in multiples of the target amplitude. */
export const BUDGET_FACTOR = 3.0;
export const MIN_SIDE = 64;
export const MAX_PIXELS = 50_000_000;
/** Detection threshold on the normalised codeword correlation rho. */
export const RHO_FOUND = 0.7;
/** An embed is "verified" when the fresh marked image decodes with at least this rho. */
export const RHO_VERIFIED = 0.8;

/** confidence = clamp((rho − 0.60) / 0.30, 0, 1). */
export function confidenceFromRho(rho: number): number {
  return Math.min(1, Math.max(0, (rho - 0.6) / 0.3));
}
