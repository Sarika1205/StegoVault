/* eslint-disable @typescript-eslint/no-non-null-assertion -- hot loops index within checked bounds */
/**
 * Lazy, prefix-stable partial Fisher–Yates (FORMAT.md §4.3).
 *
 *   for i = 0, 1, …:  j = i + rand_below(N − i); swap(a[i], a[j]); emit a[i]
 *
 * The virtual array `a` starts as the identity. Only `a[j]` for j > i is ever read again, so
 * the emitted position needs no write-back. Two storage strategies give identical output:
 *  - sparse: typed-array hash table of displaced entries (memory ∝ draws), for small prefixes;
 *  - dense:  Uint32Array storing value XOR position (0 = identity; branch-free), good for
 *            large prefixes.
 * The sparse map is promoted to dense once the number of draws exceeds N/8.
 */
import type { KeystreamPrng } from './prng.js';

/** Element → global slot mapping: 0 = identity (S_pub), 1/2 = lanes (FORMAT.md §5.2). */
export type SlotMap = 0 | 1 | 2;

/** Stay sparse until draws exceed N/8 (FORMAT.md §8 memory bound), but never below this. */
const SPARSE_LIMIT_MIN = 1 << 12;
const TWO_32 = 4294967296;
/** Dense swap steps processed per cache-blocked chunk, and log2 of the bucket span (entries). */
const SWAP_CHUNK = 1 << 21;
const BUCKET_SHIFT = 18;
const FINE_SHIFT = 8;
const FINE_MASK = (1 << (BUCKET_SHIFT - FINE_SHIFT)) - 1;
/** Bits in SlotSet's pre-filter (a 1-hash Bloom filter on the low bits of the value). */
const FILTER_BITS = 1 << 16;

interface Scratch {
  fine: Uint32Array;
  fineCounts: Int32Array;
  sorted: Uint32Array;
  counts: Int32Array;
}

/** Tiny open-addressing integer set for the ≤128 skipped S_pub slots (hot-loop friendly). */
export class SlotSet {
  private readonly table: Int32Array;
  private readonly mask: number;
  readonly size: number;
  /** Bit (v mod 2^16) is set for every member v: a clear bit rules v out cheaply. */
  readonly filter = new Int32Array(FILTER_BITS >>> 5);

  constructor(values: ArrayLike<number>) {
    let cap = 16;
    while (cap < values.length * 4) cap <<= 1;
    this.table = new Int32Array(cap).fill(-1);
    this.mask = cap - 1;
    let n = 0;
    for (let k = 0; k < values.length; k++) {
      const v = values[k]!;
      if (!this.has(v)) {
        let h = (Math.imul(v, 0x9e3779b1) >>> 0) & this.mask;
        while (this.table[h]! !== -1) h = (h + 1) & this.mask;
        this.table[h] = v;
        this.filter[(v >>> 5) & ((FILTER_BITS >>> 5) - 1)]! |= 1 << (v & 31);
        n++;
      }
    }
    this.size = n;
  }

  has(v: number): boolean {
    const t = this.table;
    const m = this.mask;
    let h = (Math.imul(v, 0x9e3779b1) >>> 0) & m;
    for (;;) {
      const x = t[h]!;
      if (x === v) return true;
      if (x === -1) return false;
      h = (h + 1) & m;
    }
  }
}

const EMPTY = 0xffffffff;

/**
 * Open-addressing (linear probing) u32 → u32 map on typed arrays. Keys are < 2^32 − 1.
 * No deletion is needed: PFY never reads a position below the current index again.
 */
export class U32Map {
  private keys: Uint32Array;
  private vals: Uint32Array;
  private bits: number;
  private count = 0;

  constructor(initialBits = 12) {
    this.bits = initialBits;
    this.keys = new Uint32Array(1 << initialBits).fill(EMPTY);
    this.vals = new Uint32Array(1 << initialBits);
  }

  get size(): number {
    return this.count;
  }

  /** Value for k, or -1. */
  get(k: number): number {
    const keys = this.keys;
    const mask = keys.length - 1;
    let h = Math.imul(k, 0x9e3779b1) >>> (32 - this.bits);
    for (;;) {
      const x = keys[h]!;
      if (x === k) return this.vals[h]!;
      if (x === EMPTY) return -1;
      h = (h + 1) & mask;
    }
  }

  set(k: number, v: number): void {
    if (2 * (this.count + 1) > this.keys.length) this.grow();
    const keys = this.keys;
    const mask = keys.length - 1;
    let h = Math.imul(k, 0x9e3779b1) >>> (32 - this.bits);
    for (;;) {
      const x = keys[h]!;
      if (x === k) {
        this.vals[h] = v;
        return;
      }
      if (x === EMPTY) {
        keys[h] = k;
        this.vals[h] = v;
        this.count++;
        return;
      }
      h = (h + 1) & mask;
    }
  }

  forEach(fn: (k: number, v: number) => void): void {
    for (let h = 0; h < this.keys.length; h++)
      if (this.keys[h]! !== EMPTY) fn(this.keys[h]!, this.vals[h]!);
  }

  private grow(): void {
    const oldK = this.keys;
    const oldV = this.vals;
    this.bits++;
    this.keys = new Uint32Array(1 << this.bits).fill(EMPTY);
    this.vals = new Uint32Array(1 << this.bits);
    this.count = 0;
    for (let h = 0; h < oldK.length; h++) if (oldK[h]! !== EMPTY) this.set(oldK[h]!, oldV[h]!);
  }
}

/**
 * out[at + k] = rand_below(m0 − k) for k = 0 … want−1 (inlined KeystreamPrng.randBelow).
 * Stops early when the keystream buffer runs dry; returns the number of values drawn.
 */
function fillRandBelow(
  prng: KeystreamPrng,
  out: Uint32Array,
  at: number,
  want: number,
  m0: number,
): number {
  const b = prng.buffer;
  const end = b.length - 4;
  let pos = prng.position;
  let k = 0;
  outer: for (; k < want; k++) {
    const m = m0 - k;
    for (;;) {
      if (pos > end) break outer;
      const x = ((b[pos]! << 24) | (b[pos + 1]! << 16) | (b[pos + 2]! << 8) | b[pos + 3]!) >>> 0;
      pos += 4;
      const q = Math.floor(x / m);
      if ((q + 1) * m <= TWO_32) {
        out[at + k] = x - q * m;
        break;
      }
    }
  }
  prng.position = pos;
  return k;
}

/** Map elements out[at … at+len) to global slots and drop skipped ones; returns end index. */
function mapAndSkip(
  out: Uint32Array,
  at: number,
  len: number,
  map: SlotMap,
  skip: SlotSet | null,
): number {
  const stop = at + len;
  const add = map === 2 ? 3 : 0;
  if (skip === null) {
    if (map !== 0) {
      for (let rd = at; rd < stop; rd++) {
        const v = out[rd]!;
        const q3 = (v / 3) | 0;
        out[rd] = 6 * q3 + (v - 3 * q3) + add;
      }
    }
    return stop;
  }
  const filter = skip.filter;
  const fmask = (FILTER_BITS >>> 5) - 1;
  let wr = at;
  for (let rd = at; rd < stop; rd++) {
    let g = out[rd]!;
    if (map !== 0) {
      const q3 = (g / 3) | 0;
      g = 6 * q3 + (g - 3 * q3) + add;
    }
    if ((filter[(g >>> 5) & fmask]! >>> (g & 31)) & 1 && skip.has(g)) continue;
    out[wr++] = g;
  }
  return wr;
}

export class PartialFisherYates {
  private i = 0;
  private sparse: U32Map | null = new U32Map();
  private dense: Uint32Array | null = null;
  private scr: Scratch | null = null;
  private readonly sparseLimit: number;

  constructor(
    private readonly prng: KeystreamPrng,
    readonly n: number,
    strategy: 'auto' | 'sparse' | 'dense' = 'auto',
  ) {
    if (!Number.isInteger(n) || n < 1 || n > 0xffffffff) throw new RangeError('bad PFY size');
    this.sparseLimit =
      strategy === 'sparse' ? Infinity : Math.max(SPARSE_LIMIT_MIN, Math.floor(n / 8));
    if (strategy === 'dense') this.promote();
  }

  /** Number of draws performed so far (= elements emitted before any filtering). */
  get drawn(): number {
    return this.i;
  }

  get isDense(): boolean {
    return this.dense !== null;
  }

  /** Hint that about `total` draws will be needed; switches to dense storage if > N/8. */
  reserve(total: number): void {
    if (this.dense === null && total > this.sparseLimit) this.promote();
  }

  private promote(): void {
    const d = new Uint32Array(this.n);
    this.sparse?.forEach((k, v) => {
      if (k >= this.i) d[k] = v ^ k;
    });
    this.dense = d;
    this.sparse = null;
  }

  /**
   * Draw elements into `out[offset…]` synchronously until `count` are written, the keystream
   * buffer runs dry, or N is exhausted. Elements are mapped to global slots via `map`;
   * elements whose global slot is in `skip` are drawn but not written. Returns the number
   * written.
   */
  drawInto(
    out: Uint32Array,
    offset: number,
    count: number,
    map: SlotMap,
    skip: SlotSet | null,
  ): number {
    let w = 0;
    while (w < count && this.i < this.n) {
      if (this.dense === null && this.i >= this.sparseLimit) this.promote();
      const before = this.i;
      w +=
        this.dense !== null
          ? this.drawDense(out, offset + w, count - w, map, skip)
          : this.drawSparse(out, offset + w, count - w, map, skip);
      if (this.i === before) break; // keystream dry
    }
    return w;
  }

  /**
   * Dense path, in phases per batch for memory-level parallelism: (1) draw all rand_below
   * values sequentially into `out`, (2) apply the swaps in cache-blocked chunks, (3) map and
   * skip in place (the write index never overtakes the read index: skips only shrink output).
   */
  private drawDense(
    out: Uint32Array,
    offset: number,
    count: number,
    map: SlotMap,
    skip: SlotSet | null,
  ): number {
    const d = this.dense!;
    const n = this.n;
    let i = this.i;
    let w = 0;
    while (w < count && i < n) {
      const want = Math.min(count - w, n - i);
      const base = offset + w;
      const k = fillRandBelow(this.prng, out, base, want, n - i);
      for (let c = 0; c < k; c += SWAP_CHUNK) {
        const len = Math.min(SWAP_CHUNK, k - c);
        this.swapChunk(d, out, base + c, len, i);
        i += len;
      }
      w = mapAndSkip(out, base, k, map, skip) - offset;
      if (k < want) break; // keystream dry
    }
    this.i = i;
    return w;
  }

  /**
   * Swap steps i0 … i0+len−1 of the dense PFY, given r = rand_below values in out[at…];
   * replaces them by the emitted elements. Equivalent to the plain loop
   *
   *   j = i + r; v = a[j]; a[j] = a[i]; emit v
   *
   * but cache/TLB friendly: positions j < i0+len ("near") are read as a[i] later in this
   * chunk, so they are handled in step order on a small, cache-resident range. Positions
   * j ≥ i0+len ("far") are only touched by other far steps of this chunk, so those steps are
   * bucketed by address (stable, i.e. step order is kept per address) and applied bucket by
   * bucket, turning random DRAM/TLB misses into mostly region-local accesses.
   */
  private swapChunk(d: Uint32Array, out: Uint32Array, at: number, len: number, i0: number): void {
    const s = this.scratch(len);
    const counts = s.counts;
    const sorted = s.sorted;
    const iEnd = i0 + len;
    // Pass A: histogram of far positions by bucket.
    counts.fill(0);
    let nf = 0;
    for (let k = 0; k < len; k++) {
      const j = i0 + k + out[at + k]!;
      if (j >= iEnd) {
        counts[(j >>> BUCKET_SHIFT) + 1]!++;
        nf++;
      }
    }
    const nb = counts.length;
    for (let b = 1; b < nb; b++) counts[b]! += counts[b - 1]!;
    // Pass B: steps in order; near swaps in place, far steps scattered to their bucket.
    for (let k = 0; k < len; k++) {
      const i = i0 + k;
      const j = i + out[at + k]!;
      const ai = d[i]! ^ i;
      if (j < iEnd) {
        out[at + k] = d[j]! ^ j;
        d[j] = ai ^ j;
      } else {
        const p = 3 * counts[j >>> BUCKET_SHIFT]!++;
        sorted[p] = j;
        sorted[p + 1] = ai;
        sorted[p + 2] = at + k;
      }
    }
    // Pass C: far steps, bucket by bucket. Each bucket is first counting-sorted (stable) by
    // the next FINE_BITS address bits into `fine`, so d is swept in near-ascending order.
    const fine = s.fine;
    const fc = s.fineCounts;
    let start = 0;
    for (let bk = 0; bk < nb - 1; bk++) {
      const stop = 3 * counts[bk]!;
      if (stop === start) continue;
      fc.fill(0);
      for (let p = start; p < stop; p += 3) fc[((sorted[p]! >>> FINE_SHIFT) & FINE_MASK) + 1]!++;
      for (let f = 1; f <= FINE_MASK + 1; f++) fc[f]! += fc[f - 1]!;
      for (let p = start; p < stop; p += 3) {
        const q = 3 * fc[(sorted[p]! >>> FINE_SHIFT) & FINE_MASK]!++;
        fine[q] = sorted[p]!;
        fine[q + 1] = sorted[p + 1]!;
        fine[q + 2] = sorted[p + 2]!;
      }
      const end = stop - start;
      for (let q = 0; q < end; q += 3) {
        const j = fine[q]!;
        out[fine[q + 2]!] = d[j]! ^ j;
        d[j] = fine[q + 1]! ^ j;
      }
      start = stop;
    }
  }

  private scratch(len: number): Scratch {
    let s = this.scr;
    if (s === null || s.sorted.length < 3 * len) {
      const cap = Math.max(len, Math.min(SWAP_CHUNK, this.n));
      s = {
        fine: new Uint32Array(3 * cap),
        fineCounts: new Int32Array(FINE_MASK + 2),
        sorted: new Uint32Array(3 * cap),
        counts: new Int32Array((this.n >>> BUCKET_SHIFT) + 2),
      };
      this.scr = s;
    }
    return s;
  }

  private drawSparse(
    out: Uint32Array,
    offset: number,
    count: number,
    map: SlotMap,
    skip: SlotSet | null,
  ): number {
    const mp = this.sparse!;
    const n = this.n;
    const prng = this.prng;
    const limit = this.sparseLimit;
    let i = this.i;
    let w = 0;
    const add = map === 2 ? 3 : 0;
    while (w < count && i < n && i < limit) {
      const r = prng.randBelow(n - i);
      if (r < 0) break;
      const j = i + r;
      const ai = mp.get(i);
      const aj = j === i ? ai : mp.get(j);
      const v = aj < 0 ? j : aj;
      if (j !== i) mp.set(j, ai < 0 ? i : ai);
      i++;
      let g = v;
      if (map !== 0) {
        const q3 = (v / 3) | 0;
        g = 6 * q3 + (v - 3 * q3) + add;
      }
      if (skip !== null && skip.has(g)) continue;
      out[offset + w] = g;
      w++;
    }
    this.i = i;
    return w;
  }

  /** Async convenience: exactly `count` elements (throws if N is exhausted first). */
  async take(count: number, map: SlotMap = 0, skip: SlotSet | null = null): Promise<Uint32Array> {
    const out = new Uint32Array(count);
    let done = 0;
    this.reserve(this.i + count + (skip?.size ?? 0));
    while (done < count) {
      done += this.drawInto(out, done, count - done, map, skip);
      if (done < count) {
        if (this.i >= this.n) throw new RangeError('PFY exhausted');
        // ~4 keystream bytes per draw (rejections are rare); ask for a little more.
        await this.prng.refill(Math.ceil((count - done) * 4.1) + 64);
      }
    }
    return out;
  }
}
