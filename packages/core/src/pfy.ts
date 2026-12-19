/* eslint-disable @typescript-eslint/no-non-null-assertion -- hot loops index within checked bounds */
/**
 * Lazy, prefix-stable partial Fisher–Yates (FORMAT.md §4.3).
 *
 *   for i = 0, 1, …:  j = i + rand_below(N − i); swap(a[i], a[j]); emit a[i]
 *
 * The virtual array `a` starts as the identity. Only `a[j]` for j > i is ever read again, so
 * the emitted position needs no write-back. Two storage strategies give identical output:
 *  - sparse: typed-array hash table of displaced entries (memory ∝ draws), for small prefixes;
 *  - dense:  Uint32Array storing value + 1 (0 = identity), good for large prefixes.
 * The sparse map is promoted to dense once the number of draws exceeds N/8.
 */
import type { KeystreamPrng } from './prng.js';

/** Element → global slot mapping: 0 = identity (S_pub), 1/2 = lanes (FORMAT.md §5.2). */
export type SlotMap = 0 | 1 | 2;

/** Stay sparse until draws exceed N/8 (FORMAT.md §8 memory bound), but never below this. */
const SPARSE_LIMIT_MIN = 1 << 12;
const TWO_32 = 4294967296;

/** Tiny open-addressing integer set for the ≤128 skipped S_pub slots (hot-loop friendly). */
export class SlotSet {
  private readonly table: Int32Array;
  private readonly mask: number;
  readonly size: number;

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

export class PartialFisherYates {
  private i = 0;
  private sparse: U32Map | null = new U32Map();
  private dense: Uint32Array | null = null;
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
      if (k >= this.i) d[k] = v + 1;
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
   * Dense path, in two phases per batch for memory-level parallelism: (1) draw all
   * rand_below values sequentially into `out`, (2) apply the swaps and map in place (the
   * write index never overtakes the read index because skips only shrink the output).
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
    const prng = this.prng;
    const b = prng.buffer;
    const end = b.length - 4;
    let pos = prng.position;
    let i = this.i;
    let w = 0;
    const add = map === 2 ? 3 : 0;
    while (w < count && i < n) {
      const want = Math.min(count - w, n - i);
      const base = offset + w;
      // Phase 1: rand_below(n - i - k), inlined (see KeystreamPrng.randBelow).
      let k = 0;
      outer: for (; k < want; k++) {
        const m = n - i - k;
        for (;;) {
          if (pos > end) break outer;
          const x =
            ((b[pos]! << 24) | (b[pos + 1]! << 16) | (b[pos + 2]! << 8) | b[pos + 3]!) >>> 0;
          pos += 4;
          const q = Math.floor(x / m);
          if ((q + 1) * m <= TWO_32) {
            out[base + k] = x - q * m;
            break;
          }
        }
      }
      // Phase 2: swaps, mapping, skipping.
      let wr = base;
      const stop = base + k;
      for (let rd = base; rd < stop; rd++) {
        const j = i + out[rd]!;
        const di = d[i]!;
        const dj = d[j]!;
        const v = dj === 0 ? j : dj - 1;
        d[j] = di === 0 ? i + 1 : di;
        i++;
        let g = v;
        if (map !== 0) {
          const q3 = (v / 3) | 0;
          g = 6 * q3 + (v - 3 * q3) + add;
        }
        if (skip !== null && skip.has(g)) continue;
        out[wr++] = g;
      }
      w = wr - offset;
      if (k < want) break; // keystream dry
    }
    prng.position = pos;
    this.i = i;
    return w;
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
