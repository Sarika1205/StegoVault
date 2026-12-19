import { describe, expect, it } from 'vitest';
import { PartialFisherYates, SlotSet } from '../src/pfy.js';
import { KeystreamPrng } from '../src/prng.js';

const KEY = Uint8Array.from({ length: 32 }, (_, i) => 255 - i);

async function make(n: number, strategy: 'auto' | 'sparse' | 'dense', chunk = 1 << 16) {
  return new PartialFisherYates(await KeystreamPrng.create(KEY, chunk), n, strategy);
}

/** Straightforward reference: full array, same draws. */
async function reference(n: number, count: number): Promise<number[]> {
  const prng = await KeystreamPrng.create(KEY, 1 << 16);
  const a = Array.from({ length: n }, (_, i) => i);
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    let r = prng.randBelow(n - i);
    while (r < 0) {
      await prng.refill();
      r = prng.randBelow(n - i);
    }
    const j = i + r;
    const t = a[i] as number;
    a[i] = a[j] as number;
    a[j] = t;
    out.push(a[i] as number);
  }
  return out;
}

/** Typed-array reference for large N (same algorithm as `reference`). */
async function referenceTyped(n: number, count: number): Promise<Uint32Array> {
  const prng = await KeystreamPrng.create(KEY, 1 << 20);
  const a = new Uint32Array(n);
  for (let i = 0; i < n; i++) a[i] = i;
  const out = new Uint32Array(count);
  for (let i = 0; i < count; i++) {
    let r = prng.randBelow(n - i);
    while (r < 0) {
      await prng.refill();
      r = prng.randBelow(n - i);
    }
    const j = i + r;
    const t = a[i] as number;
    a[i] = a[j] as number;
    a[j] = t;
    out[i] = a[i] as number;
  }
  return out;
}

describe('PartialFisherYates', () => {
  it('dense, cache-blocked swaps match the reference across several chunks', async () => {
    // Several 2^21-step chunks, a near/far split that shrinks to nothing at the end
    // (count = n), and a take() split that does not align with the chunks.
    for (const [n, count] of [
      [5_000_003, 4_700_000],
      [2_300_000, 2_300_000],
    ] as const) {
      const ref = await referenceTyped(n, count);
      const pfy = await make(n, 'dense', 1 << 20);
      const a = await pfy.take(1_234_567);
      const b = await pfy.take(count - 1_234_567);
      let bad = -1;
      for (let k = 0; k < count && bad < 0; k++) {
        const got = k < a.length ? a[k] : b[k - a.length];
        if (got !== ref[k]) bad = k;
      }
      expect(bad).toBe(-1);
    }
  }, 120_000);

  it('sparse == dense == auto == reference', async () => {
    for (const n of [1, 2, 3, 17, 1000, 100_003]) {
      const count = Math.min(n, 5000);
      const ref = await reference(n, count);
      for (const s of ['sparse', 'dense', 'auto'] as const) {
        const got = await (await make(n, s)).take(count);
        expect(Array.from(got)).toEqual(ref);
      }
    }
  });

  it('full permutation is a permutation', async () => {
    const n = 4099;
    const got = await (await make(n, 'sparse', 32)).take(n);
    expect(new Set(got).size).toBe(n);
    expect(Math.max(...got)).toBe(n - 1);
  });

  it('is prefix-stable across take() calls and promotion', async () => {
    const n = 300_000;
    const all = await (await make(n, 'dense')).take(20_000);
    const p = await make(n, 'auto', 64);
    const parts: number[] = [];
    for (const k of [1, 255, 256, 3000, 16_488]) parts.push(...(await p.take(k)));
    expect(parts).toEqual(Array.from(all));
    // Force promotion mid-stream and continue.
    const q = await make(n, 'sparse');
    const first = Array.from(await q.take(5000));
    q.reserve(Number.MAX_SAFE_INTEGER);
    const rest = Array.from(await q.take(15_000));
    expect([...first, ...rest]).toEqual(Array.from(all));
  });

  it('auto promotes to dense when the map grows', async () => {
    const p = await make(70_000, 'auto');
    await p.take(100);
    expect(p.isDense).toBe(false);
    await p.take(69_000);
    expect(p.isDense).toBe(true);
  });

  it('lane mapping and skipping', async () => {
    const n = 3000;
    const raw = Array.from(await (await make(n, 'sparse')).take(n));
    const skip = new Set(
      [raw[0] as number, raw[5] as number].map((v) => 6 * Math.floor(v / 3) + (v % 3) + 3),
    );
    const lane2 = Array.from(await (await make(n, 'sparse')).take(100, 2, new SlotSet([...skip])));
    const expected = raw
      .map((v) => 6 * Math.floor(v / 3) + (v % 3) + 3)
      .filter((g) => !skip.has(g))
      .slice(0, 100);
    expect(lane2).toEqual(expected);
  });

  it('throws when exhausted', async () => {
    const p = await make(5, 'sparse');
    await expect(p.take(6)).rejects.toThrow();
  });
});
