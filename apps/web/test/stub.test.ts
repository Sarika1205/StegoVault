import { describe, expect, it } from 'vitest';
import * as stub from '../src/engine/stub-core';
import { pngDims, sniffFormat } from '../src/engine/handler';

describe('stub core (stand-in until @stegovault/core lands)', () => {
  it('capacity follows FORMAT §7', () => {
    expect(stub.capacity(100, 100)).toBe(Math.floor((30000 - 128) / 8) - 48);
    expect(stub.capacity(100, 100, true)).toBe(Math.floor((15000 - 128) / 8) - 48);
  });

  it('PSNR estimate falls as the payload grows', () => {
    const a = stub.estimatePsnr(1000, 1000, 100);
    const b = stub.estimatePsnr(1000, 1000, 10000);
    expect(a).toBeGreaterThan(b);
    expect(b).toBeGreaterThan(50);
  });

  it('risk levels', () => {
    expect(stub.riskLevel(0.01).level).toBe('low');
    expect(stub.riskLevel(0.2).level).toBe('moderate');
    expect(stub.riskLevel(0.6).level).toBe('high');
  });

  it('blocks trivially weak passwords', () => {
    for (const pw of ['', 'password', '123456', 'aaaaaaaa', 'qwerty', 'abc'])
      expect(stub.passwordStrength(pw).blocked, pw).toBe(true);
    expect(stub.passwordStrength('copper lantern orchard midnight').blocked).toBe(false);
  });

  it('encodes a PNG the sniffer recognises, with the right dimensions', () => {
    const img = { width: 20, height: 17, data: new Uint8ClampedArray(20 * 17 * 4).fill(200) };
    const png = stub.encodePng(img);
    expect(sniffFormat(png).format).toBe('png');
    expect(pngDims(png)).toEqual({ w: 20, h: 17 });
  });

  it('rejects images that are too small or too large', () => {
    expect(() => stub.validateDimensions(8, 100)).toThrowError();
    expect(() => stub.validateDimensions(10000, 10000)).toThrowError();
  });

  it('diffHeatmap marks exactly the changed pixels', () => {
    const a = { width: 16, height: 16, data: new Uint8ClampedArray(16 * 16 * 4).fill(100) };
    const b = { width: 16, height: 16, data: new Uint8ClampedArray(a.data) };
    b.data[4 * 5] = 101;
    const h = stub.diffHeatmap(a, b);
    expect(h.data[4 * 5]).not.toBe(h.data[0]);
  });
});
