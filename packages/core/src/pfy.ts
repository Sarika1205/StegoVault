/**
 * Lazy, prefix-stable partial Fisher–Yates (FORMAT.md §4.3).
 *
 *   for i = 0, 1, …:  j = i + rand_below(N − i); swap(a[i], a[j]); emit a[i]
 *
 * The virtual array `a` starts as the identity. Only `a[j]` for j > i is ever read again, so
 * the emitted position needs no write-back. Two storage strategies give identical output:
 *  - sparse: Map of displaced entries (memory ∝ draws), good when few elements are taken;
 *  - dense:  Uint32Array storing value + 1 (0 = identity), good for large prefixes.
 * The sparse map is promoted to dense once the number of draws exceeds N/8.
 */
import type { KeystreamPrng } from './prng.js';

/** Element → global slot mapping: 0 = identity (S_pub), 1/2 = lanes (FORMAT.md §5.2). */
export type SlotMap = 0 | 1 | 2;

/** Stay sparse until draws exceed N/8 (FORMAT.md §8 memory bound), but never below this. */
const SPARSE_LIMIT_MIN = 1 << 12;

export class PartialFisherYates {
  private i = 0;
  private sparse: Map<number, number> | null = new Map();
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

  /** Hint that about `total` draws will be needed; switches to dense storage if worthwhile. */
  reserve(total: number): void {
    if (this.dense === null && total > this.sparseLimit) this.promote();
  }

  private promote(): void {
    const d = new Uint32Array(this.n);
    if (this.sparse) for (const [k, v] of this.sparse) d[k] = v + 1;
    this.dense = d;
    this.sparse = null;
  }

  /**
   * Draw raw elements into `out[offset…]` synchronously until `count` are written, the
   * keystream buffer runs dry, or N is exhausted. Elements are mapped to global slots for
   * `lane`; elements whose global slot is in `skip` are drawn but not written.
   * Returns the number written.
   */
  drawInto(
    out: Uint32Array,
    offset: number,
    count: number,
    lane: SlotMap,
    skip: ReadonlySet<number> | null,
  ): number {
    const prng = this.prng;
    const n = this.n;
    let i = this.i;
    let w = 0;
    const laneAdd = lane === 2 ? 3 : 0;
    while (w < count && i < n) {
      if (this.sparse !== null && i > this.sparseLimit) {
        this.i = i;
        this.promote();
      }
      const r = prng.randBelow(n - i);
      if (r < 0) break;
      const j = i + r;
      let v: number;
      const dense = this.dense;
      if (dense !== null) {
        const di = dense[i] ?? 0;
        const dj = dense[j] ?? 0;
        v = dj === 0 ? j : dj - 1;
        dense[j] = di === 0 ? i + 1 : di;
      } else {
        const m = this.sparse as Map<number, number>;
        const ai = m.get(i);
        const aj = m.get(j);
        v = aj === undefined ? j : aj;
        if (j !== i) m.set(j, ai === undefined ? i : ai);
        if (ai !== undefined) m.delete(i);
      }
      i++;
      const g = lane === 0 ? v : 6 * Math.floor(v / 3) + (v % 3) + laneAdd;
      if (skip !== null && skip.has(g)) continue;
      out[offset + w] = g;
      w++;
    }
    this.i = i;
    return w;
  }

  /** Async convenience: exactly `count` elements (throws if N is exhausted first). */
  async take(
    count: number,
    lane: SlotMap = 0,
    skip: ReadonlySet<number> | null = null,
  ): Promise<Uint32Array> {
    const out = new Uint32Array(count);
    let done = 0;
    this.reserve(this.i + count + (skip?.size ?? 0));
    while (done < count) {
      done += this.drawInto(out, done, count - done, lane, skip);
      if (done < count) {
        if (this.i >= this.n) throw new RangeError('PFY exhausted');
        // Expected bytes: 4 per draw; ask for a bit more than needed in one go.
        await this.prng.refill(Math.ceil((count - done) * 4.1) + 64);
      }
    }
    return out;
  }
}
