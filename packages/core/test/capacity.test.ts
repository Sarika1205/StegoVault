import { describe, expect, it } from 'vitest';
import {
  capacity,
  estimateFill,
  estimatePsnr,
  paddedPayloadSize,
  payloadSize,
  riskLevel,
} from '../src/capacity.js';
import { StegoError } from '../src/errors.js';
import { validateDimensions } from '../src/layout.js';

describe('capacity and estimates', () => {
  it('capacity is lane 2 per message', () => {
    expect(capacity(100, 100)).toBe(Math.floor((3 * 5000 - 128) / 8) - 48);
    expect(capacity(101, 101)).toBe(Math.floor((3 * Math.floor(10201 / 2) - 128) / 8) - 48);
    expect(() => capacity(10, 100)).toThrow(StegoError);
  });

  it('dimension limits', () => {
    expect(() => validateDimensions(16, 16)).not.toThrow();
    expect(() => validateDimensions(7071, 7071)).not.toThrow(); // 49.99 MP
    expect(() => validateDimensions(10_000, 5_001)).toThrow(
      expect.objectContaining({ code: 'IMAGE_TOO_LARGE' }),
    );
    expect(() => validateDimensions(6000, 5000, 25_000_000)).toThrow(
      expect.objectContaining({ code: 'IMAGE_TOO_LARGE' }),
    );
    expect(() => validateDimensions(16, 15)).toThrow(
      expect.objectContaining({ code: 'IMAGE_TOO_SMALL' }),
    );
    expect(() => validateDimensions(16.5, 20)).toThrow(
      expect.objectContaining({ code: 'BAD_INPUT' }),
    );
  });

  it('payloadSize and padding', async () => {
    expect(await payloadSize({ kind: 'text', text: 'hi' })).toBe(12);
    expect(await payloadSize({ kind: 'text', text: 'a'.repeat(5000) }, 'never')).toBe(5010);
    expect(await payloadSize({ kind: 'text', text: 'a'.repeat(5000) })).toBeLessThan(100);
    expect(paddedPayloadSize(1000, 1000, 12)).toBe(256);
    expect(paddedPayloadSize(1000, 1000, 257)).toBe(512);
  });

  it('PSNR estimate follows the formula and decreases with payload', () => {
    const w = 1000;
    const h = 1000;
    const bits = 128 + 2 * 8 * (32 + 256 + 16);
    expect(estimatePsnr(w, h, 10)).toBeCloseTo(
      10 * Math.log10((255 * 255) / (bits / 2 / (3 * w * h))),
      6,
    );
    expect(estimatePsnr(w, h, 100_000)).toBeLessThan(estimatePsnr(w, h, 10));
    expect(estimateFill(w, h, 10)).toBeCloseTo(bits / (3 * w * h));
  });

  it('risk levels', () => {
    expect(riskLevel(0.01).level).toBe('low');
    expect(riskLevel(0.05).level).toBe('moderate');
    expect(riskLevel(0.15).advice).toMatch(/under 10%/);
    expect(riskLevel(0.2).level).toBe('high');
    expect(riskLevel(Number.NaN).level).toBe('high');
  });
});
