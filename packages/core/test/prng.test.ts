import { createCipheriv } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { KeystreamPrng, bitAt, keystreamBits } from '../src/prng.js';

const KEY = Uint8Array.from({ length: 32 }, (_, i) => i);

function nodeKeystream(key: Uint8Array, n: number): Uint8Array {
  const c = createCipheriv('aes-256-ctr', key, Buffer.alloc(16));
  return new Uint8Array(c.update(Buffer.alloc(n)));
}

describe('KeystreamPrng', () => {
  it('matches node:crypto AES-256-CTR across chunk boundaries', async () => {
    const expected = nodeKeystream(KEY, 4096 + 37);
    const prng = await KeystreamPrng.create(KEY, 48); // tiny chunks: many boundaries
    const got = new Uint8Array(expected.length);
    let o = 0;
    // Mix odd-sized takes to straddle chunk edges.
    for (const n of [1, 3, 5, 16, 17, 31, 64, 100]) {
      got.set(await prng.take(n), o);
      o += n;
    }
    got.set(await prng.take(expected.length - o), o);
    expect(got).toEqual(expected);
  });

  it('nextU32 is big-endian and straddles refills', async () => {
    const ks = nodeKeystream(KEY, 64);
    const prng = await KeystreamPrng.create(KEY, 16);
    await prng.take(14); // 2 bytes left in the buffer
    await prng.ensure(4);
    const v = prng.nextU32();
    const dv = new DataView(ks.buffer);
    expect(v).toBe(dv.getUint32(14));
  });

  it('counter is a 128-bit big-endian increment (long stream)', async () => {
    const n = 3 * (1 << 20) + 80;
    const expected = nodeKeystream(KEY, n);
    const prng = await KeystreamPrng.create(KEY);
    const got = await prng.take(n);
    expect(got.subarray(n - 1000)).toEqual(expected.subarray(n - 1000));
    expect(got.subarray(0, 64)).toEqual(expected.subarray(0, 64));
  });

  it('randBelow follows the rejection rule exactly', async () => {
    const ks = nodeKeystream(KEY, 4 * 2000);
    const dv = new DataView(ks.buffer);
    const prng = await KeystreamPrng.create(KEY, ks.length);
    await prng.ensure(ks.length);
    let p = 0;
    for (const n of [1, 2, 3, 7, 1000, 2 ** 31 + 1, 3 * 2 ** 30, 2 ** 32 - 1, 2 ** 32]) {
      for (let k = 0; k < 50; k++) {
        const lim = 2 ** 32 - (2 ** 32 % n);
        let r: number;
        do {
          r = dv.getUint32(p);
          p += 4;
        } while (r >= lim);
        const got = prng.randBelow(n);
        expect(got).toBe(r % n);
        expect(got).toBeGreaterThanOrEqual(0);
        expect(got).toBeLessThan(n);
      }
    }
    expect(prng.consumed()).toBe(p);
  });

  it('randBelow returns -1 when dry and resumes identically', async () => {
    const a = await KeystreamPrng.create(KEY, 16);
    const b = await KeystreamPrng.create(KEY, 1 << 16);
    await b.ensure(1 << 16);
    const n = 3 * 2 ** 30; // rejection probability 1/4
    for (let k = 0; k < 500; k++) {
      let r = a.randBelow(n);
      while (r < 0) {
        await a.refill();
        r = a.randBelow(n);
      }
      expect(r).toBe(b.randBelow(n));
    }
  });

  it('bit(t) is MSB-first', async () => {
    const ks = nodeKeystream(KEY, 4);
    const bits = await keystreamBits(KEY, 32);
    for (let t = 0; t < 32; t++) {
      expect(bitAt(bits, t)).toBe(((ks[t >> 3] ?? 0) >> (7 - (t & 7))) & 1);
    }
  });

  it('rejects bad keys', async () => {
    await expect(KeystreamPrng.create(new Uint8Array(16))).rejects.toThrow();
  });
});
