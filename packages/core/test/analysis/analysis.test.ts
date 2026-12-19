import { readFileSync } from 'node:fs';
import { decode } from 'fast-png';
import { describe, expect, test } from 'vitest';
import {
  analyze,
  chiSquare,
  diffHeatmap,
  lsbEntropy,
  rsAnalysis,
} from '../../src/analysis/index.js';
import type { RgbaImage } from '../../src/analysis/types.js';
import { lsbMatch, lsbReplace, syntheticCover } from './covers.js';

const SEEDS = [1, 2, 3, 4, 5];

describe('steganalysis on synthetic covers', () => {
  test('clean covers are not flagged', () => {
    for (const s of SEEDS) {
      const rep = analyze(syntheticCover(s));
      expect(rep.chiSquare.suspicious).toBe(false);
      expect(rep.rs.suspicious).toBe(false);
      expect(rep.rs.estimatedRate).toBeLessThan(0.05);
    }
  });

  test('LSB replacement at 50% trips RS, at 100% trips chi-square and RS', () => {
    for (const s of SEEDS) {
      const cover = syntheticCover(s);
      const half = analyze(lsbReplace(cover, 0.5, s + 100));
      expect(half.rs.suspicious).toBe(true);
      expect(half.rs.estimatedRate).toBeGreaterThan(0.3);
      const full = analyze(lsbReplace(cover, 1, s + 200));
      expect(full.chiSquare.suspicious).toBe(true);
      expect(full.chiSquare.pValue).toBeGreaterThan(0.95);
      expect(full.rs.suspicious).toBe(true);
    }
  });

  test('±1 LSB matching at low fill trips neither test', () => {
    for (const s of SEEDS) {
      const rep = analyze(lsbMatch(syntheticCover(s), 0.1, s + 300));
      expect(rep.chiSquare.suspicious).toBe(false);
      expect(rep.rs.suspicious).toBe(false);
    }
  });

  test('flat image: degenerate inputs do not throw', () => {
    const img: RgbaImage = { width: 8, height: 8, data: new Uint8ClampedArray(256).fill(128) };
    const rep = analyze(img);
    expect(Number.isFinite(rep.chiSquare.pValue)).toBe(true);
    expect(rep.rs.estimatedRate).toBeGreaterThanOrEqual(0);
    expect(lsbEntropy(img)).toBe(0);
  });

  test('rejects inconsistent images', () => {
    expect(() => analyze({ width: 4, height: 4, data: new Uint8ClampedArray(10) })).toThrow(
      RangeError,
    );
  });

  test('12 MP analysis is fast', () => {
    const w = 4000,
      h = 3000;
    const data = new Uint8ClampedArray(w * h * 4);
    let s = 1;
    for (let i = 0; i < data.length; i++) {
      s = (s * 1103515245 + 12345) >>> 0;
      data[i] = ((i >> 2) % w) / 16 + (s >>> 29);
    }
    const t0 = performance.now();
    analyze({ width: w, height: h, data });
    const ms = performance.now() - t0;
    console.warn(`analyze 12MP: ${ms.toFixed(0)} ms`);
    expect(ms).toBeLessThan(1500); // CI headroom; typically ~200-400 ms on a laptop
  });
});

describe('diffHeatmap', () => {
  test('unchanged pixels are dim grey, changed pixels glow in the accent', () => {
    const a = syntheticCover(7, 16, 16);
    const b: RgbaImage = { ...a, data: new Uint8ClampedArray(a.data) };
    b.data[0] = (b.data[0] as number) ^ 1;
    const hm = diffHeatmap(a, b, 64);
    expect(hm.width).toBe(16);
    const [r, g, bl] = [hm.data[0] as number, hm.data[1] as number, hm.data[2] as number];
    expect(r).toBeGreaterThan(g);
    expect(r).toBeGreaterThan(bl);
    expect(hm.data[4]).toBe(hm.data[5]);
    expect(hm.data[5]).toBe(hm.data[6]);
    expect(hm.data[7]).toBe(255);
    const custom = diffHeatmap(a, b, 255, [0, 200, 0]);
    expect(custom.data[1]).toBe(200);
  });

  test('size mismatch throws', () => {
    expect(() => diffHeatmap(syntheticCover(1, 8, 8), syntheticCover(1, 8, 9))).toThrow(RangeError);
  });
});

describe('Python interop (fixtures from python/tools/watermark_robustness.py --fixtures)', () => {
  const dir = new URL('./fixtures/', import.meta.url);
  const expected = JSON.parse(readFileSync(new URL('expected.json', dir), 'utf8')) as Record<
    string,
    {
      p_value: number;
      statistic: number;
      estimated_rate: number;
      per_channel: number[];
      lsb_entropy: number;
      heatmap_sum: number;
    }
  >;
  for (const [name, exp] of Object.entries(expected)) {
    test(`${name} matches Python`, () => {
      const png = decode(readFileSync(new URL(name, dir)));
      const ch = png.channels;
      const n = png.width * png.height;
      const data = new Uint8ClampedArray(n * 4);
      for (let i = 0; i < n; i++) {
        for (let c = 0; c < 3; c++) data[i * 4 + c] = png.data[i * ch + c] as number;
        data[i * 4 + 3] = ch === 4 ? (png.data[i * ch + 3] as number) : 255;
      }
      const img: RgbaImage = { width: png.width, height: png.height, data };
      const chi = chiSquare(img);
      expect(chi.statistic).toBeCloseTo(exp.statistic, 6);
      expect(chi.pValue).toBeCloseTo(exp.p_value, 9);
      const rs = rsAnalysis(img);
      expect(rs.estimatedRate).toBeCloseTo(exp.estimated_rate, 9);
      rs.perChannel.forEach((v, i) => expect(v).toBeCloseTo(exp.per_channel[i] as number, 9));
      expect(lsbEntropy(img)).toBeCloseTo(exp.lsb_entropy, 12);
      const flipped: RgbaImage = { ...img, data: new Uint8ClampedArray(img.data) };
      for (let i = 0; i < flipped.data.length; i += 7)
        if ((i & 3) !== 3) flipped.data[i] = (flipped.data[i] as number) ^ 1;
      const hm = diffHeatmap(img, flipped);
      let sum = 0;
      for (let i = 0; i < hm.data.length; i++) sum += hm.data[i] as number;
      expect(sum).toBe(exp.heatmap_sum);
    });
  }
});
