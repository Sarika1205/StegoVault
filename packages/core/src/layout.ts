/** Image limits and slot layout (FORMAT.md §3, §5.1–§5.3, §7). */
import { sha256 } from '@noble/hashes/sha2.js';
import { StegoError } from './errors.js';
import { PartialFisherYates } from './pfy.js';
import { KeystreamPrng } from './prng.js';

/** Lanes 1 (even pixels) and 2 (odd pixels); lane 0 is reserved (revision 2). */
export type Lane = 1 | 2;
export const LANES: readonly Lane[] = [1, 2];

export const MIN_SIDE = 16;
export const MAX_PIXELS = 50_000_000;
export const SALT_BYTES = 16;
export const SALT_BITS = SALT_BYTES * 8;
export const HEADER_PLAIN_BYTES = 16;
export const HEADER_CT_BYTES = 32;
export const TAG_BYTES = 16;
export const HEADER_BITS = HEADER_CT_BYTES * 8;

const utf8 = new TextEncoder();

/**
 * Throws IMAGE_TOO_SMALL / IMAGE_TOO_LARGE (or BAD_INPUT for non-integers). `maxPixels` may
 * be lowered (e.g. 25 MP in browser builds) but never raised above 50 MP.
 */
export function validateDimensions(w: number, h: number, maxPixels: number = MAX_PIXELS): void {
  if (!Number.isSafeInteger(w) || !Number.isSafeInteger(h) || w < 0 || h < 0) {
    throw new StegoError('BAD_INPUT', 'Image dimensions must be non-negative integers.');
  }
  if (w < MIN_SIDE || h < MIN_SIDE) throw new StegoError('IMAGE_TOO_SMALL');
  if (w * h > Math.min(maxPixels, MAX_PIXELS)) throw new StegoError('IMAGE_TOO_LARGE');
}

/** N_L: number of carrier slots in lane L. */
export function laneSlots(w: number, h: number, lane: Lane): number {
  const px = w * h;
  if (lane === 1) return 3 * Math.ceil(px / 2);
  return 3 * Math.floor(px / 2);
}

/** capacity_bytes(L) = floor((N_L − 128) / 8) − 48, clamped at 0. */
export function laneCapacity(w: number, h: number, lane: Lane): number {
  return Math.max(0, Math.floor((laneSlots(w, h, lane) - SALT_BITS) / 8) - HEADER_CT_BYTES - TAG_BYTES);
}

/** Lane slot n → global slot. */
export function laneToGlobal(lane: Lane, n: number): number {
  return 6 * Math.floor(n / 3) + (n % 3) + (lane === 2 ? 3 : 0);
}

/** Byte offset of global slot s in the RGBA buffer. */
export function slotOffset(s: number): number {
  return 4 * Math.floor(s / 3) + (s % 3);
}

function publicKey(label: string, w: number, h: number): Uint8Array {
  const l = utf8.encode(label);
  const buf = new Uint8Array(l.length + 8);
  buf.set(l, 0);
  const v = new DataView(buf.buffer);
  v.setUint32(l.length, w);
  v.setUint32(l.length + 4, h);
  return sha256(buf);
}

/** k_pub = SHA-256("StegoVault/v2/public" || u32be(W) || u32be(H)). */
export function publicPermKey(w: number, h: number): Uint8Array {
  return publicKey('StegoVault/v2/public', w, h);
}

/** k_pub_pm = SHA-256("StegoVault/v2/public-pm" || u32be(W) || u32be(H)). */
export function publicPmKey(w: number, h: number): Uint8Array {
  return publicKey('StegoVault/v2/public-pm', w, h);
}

/** S_pub: the first 128 elements of PFY(k_pub, 3·W·H). */
export async function publicSlots(w: number, h: number): Promise<Uint32Array> {
  const prng = await KeystreamPrng.create(publicPermKey(w, h), 4096);
  const pfy = new PartialFisherYates(prng, 3 * w * h, 'sparse');
  return pfy.take(SALT_BITS, 0, null);
}

/** Lazy generator of order_L (PFY(k_perm[L], N_L) mapped to global slots, skipping S_pub). */
export class SlotOrder {
  private constructor(
    private readonly pfy: PartialFisherYates,
    private readonly lane: Lane,
    private readonly skip: ReadonlySet<number>,
  ) {}

  static async create(
    kPerm: Uint8Array,
    w: number,
    h: number,
    lane: Lane,
    sPub: ArrayLike<number>,
  ): Promise<SlotOrder> {
    const prng = await KeystreamPrng.create(kPerm, 1 << 16);
    const skip = new Set<number>(Array.from(sPub));
    return new SlotOrder(new PartialFisherYates(prng, laneSlots(w, h, lane)), lane, skip);
  }

  /** Next `count` global slots of the order. */
  next(count: number): Promise<Uint32Array> {
    return this.pfy.take(count, this.lane, this.skip);
  }
}
