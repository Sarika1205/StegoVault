import { encode as fpEncode } from 'fast-png';
import { describe, expect, it } from 'vitest';
import { StegoError } from '../src/errors.js';
import { decodePayload, encodePayload, padPayload } from '../src/payload.js';
import { decodePng, encodePng } from '../src/png.js';
import { parseHeader } from '../src/stealth.js';
import { gradCover, randomBytes, rng } from './helpers.js';

function onlyStegoError(fn: () => unknown, label: string): void {
  try {
    fn();
  } catch (e) {
    if (!(e instanceof StegoError)) {
      throw new Error(`${label}: non-StegoError ${String(e)}`, { cause: e });
    }
  }
}

function mutate(src: Uint8Array, r: () => number): Uint8Array {
  const b = src.slice();
  const n = 1 + Math.floor(r() * 8);
  for (let k = 0; k < n; k++) {
    const op = Math.floor(r() * 4);
    const i = Math.floor(r() * b.length);
    if (op === 0) b[i] = Math.floor(r() * 256);
    else if (op === 1) b[i] = (b[i] ?? 0) ^ (1 << Math.floor(r() * 8));
    else if (op === 2) return b.subarray(0, i);
    else b[i] = [0, 255, 0x7f, 0x80][Math.floor(r() * 4)] ?? 0;
  }
  return b;
}

describe('fuzz (seeded)', () => {
  const seeds = [
    encodePng(gradCover(16, 16)),
    encodePng({
      ...gradCover(17, 19),
      data: gradCover(17, 19).data.map((v, i) => (i % 4 === 3 ? 128 : v)),
    }),
    fpEncode({
      width: 16,
      height: 16,
      data: new Uint8Array(256).map((_, i) => i % 4),
      depth: 8,
      channels: 1,
      palette: [
        [1, 2, 3],
        [4, 5, 6],
        [7, 8, 9],
        [9, 9, 9],
      ],
    }),
    fpEncode({ width: 16, height: 16, data: new Uint16Array(256 * 2), depth: 16, channels: 2 }),
    fpEncode(
      { width: 20, height: 18, data: new Uint8Array(20 * 18 * 3), depth: 8, channels: 3 },
      { interlace: 'Adam7' },
    ),
  ];

  it('decodePng throws only StegoError on 3000 random and mutated inputs', () => {
    const r = rng(0xc0ffee);
    for (let it = 0; it < 3000; it++) {
      let input: Uint8Array;
      if (it % 10 === 0) {
        input = randomBytes(Math.floor(r() * 200), r);
        if (it % 20 === 0)
          input.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].slice(0, input.length));
      } else {
        input = mutate(seeds[it % seeds.length] as Uint8Array, r);
      }
      onlyStegoError(() => {
        const img = decodePng(input);
        expect(img.data.length).toBe(4 * img.width * img.height);
      }, `png #${it}`);
    }
  });

  it('decodePayload throws only StegoError on 5000 random and mutated containers', () => {
    const r = rng(42);
    const seeds2 = [
      padPayload(encodePayload({ kind: 'text', text: 'hello '.repeat(30) }), 256),
      padPayload(encodePayload({ kind: 'text', text: 'x' }, 'never'), 256),
      padPayload(
        encodePayload({
          kind: 'file',
          name: 'a.bin',
          mime: 'application/x',
          bytes: randomBytes(100, r),
        }),
        512,
      ),
      encodePayload({ kind: 'file', name: 'z', mime: 'text/plain', bytes: new Uint8Array(400) }),
    ];
    let ok = 0;
    for (let it = 0; it < 5000; it++) {
      const input =
        it % 5 === 0
          ? randomBytes(Math.floor(r() * 64), r)
          : mutate(seeds2[it % seeds2.length] as Uint8Array, r);
      onlyStegoError(() => {
        decodePayload(input);
        ok++;
      }, `payload #${it}`);
    }
    expect(ok).toBeGreaterThan(0); // some mutations only touch padding-free data
  });

  it('parseHeader never throws and accepts only exact headers', () => {
    const r = rng(7);
    for (let it = 0; it < 5000; it++) {
      const h = randomBytes(16, r);
      if (it % 2 === 0) h.set([0x53, 0x56, 2, 1 + (it % 4 === 0 ? 1 : 0), 1, 0, 0, 0]);
      if (it % 4 === 0) h.set([0, 0, 0, 0], 12);
      const len = parseHeader(h, 1, 64, 64);
      if (len >= 0) {
        expect(h[3]).toBe(1);
        expect(len).toBeLessThanOrEqual(Math.floor((3 * 2048 - 128) / 8) - 48 + 16);
      }
    }
  });
});
