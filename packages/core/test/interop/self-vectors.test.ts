/**
 * Known-answer tests computed independently with node:crypto (OpenSSL), so the TS primitives
 * are validated even without the Python-generated vectors.
 */
import { createCipheriv, hkdfSync, scryptSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { deriveLaneKeys, deriveMaster } from '../../src/kdf.js';
import { KeystreamPrng } from '../../src/prng.js';
import { hex } from '../helpers.js';

const KEY = Uint8Array.from({ length: 32 }, (_, i) => i);

describe('self vectors (node:crypto)', () => {
  it('PRNG = AES-256-CTR(key 00..1f, counter 0) keystream', async () => {
    const want = createCipheriv('aes-256-ctr', KEY, Buffer.alloc(16)).update(Buffer.alloc(1 << 16));
    const prng = await KeystreamPrng.create(KEY, 1000);
    expect(hex(await prng.take(1 << 16))).toBe(want.toString('hex'));
    // first block, pinned
    expect(want.subarray(0, 16).toString('hex')).toBe('f29000b62a499fd0a9f39a6add2e7780');
  });

  it('PRNG with a counter near 2^64 carries into the high 64 bits', async () => {
    // Start node at block 2^64 - 1 and check against our block-index arithmetic indirectly:
    // our counters are < 2^53, so the carry never happens in practice; check the low-word wrap at 2^32.
    const iv = Buffer.alloc(16);
    iv.writeUInt32BE(0xffffffff, 12);
    const want = createCipheriv('aes-256-ctr', KEY, iv).update(Buffer.alloc(32));
    const { keystreamBlocks, importAesCtrKey } = await import('../../src/prng.js');
    const got = await keystreamBlocks(await importAesCtrKey(KEY), 0xffffffff, 32);
    expect(hex(got)).toBe(want.toString('hex'));
  });

  it('scrypt N=2^17 r=8 p=1 and HKDF lane keys', async () => {
    const salt = Uint8Array.from({ length: 16 }, (_, i) => i);
    const pw = 'correct horse battery staple';
    const master = await deriveMaster(pw, salt);
    const want = scryptSync(pw, salt, 32, { N: 1 << 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 });
    expect(hex(master)).toBe(want.toString('hex'));
    expect(hex(master)).toBe('1b2946da71f41179e83b99dc33842d15741b87c4121c8c7f3781c1df864fb58b');
    for (const lane of [1, 2]) {
      const k = deriveLaneKeys(master, lane);
      for (const [purpose, got] of [
        ['enc', k.kEnc],
        ['perm', k.kPerm],
        ['pm', k.kPm],
      ] as const) {
        const info = Buffer.concat([Buffer.from(`StegoVault/v2/${purpose}/`), Buffer.from([lane])]);
        expect(hex(got)).toBe(
          Buffer.from(hkdfSync('sha256', master, Buffer.alloc(32), info, 32)).toString('hex'),
        );
      }
    }
  });
});
