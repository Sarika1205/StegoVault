import { describe, expect, it } from 'vitest';
import { IS_STUB, engine, errorCode } from '../src/engine';
import { STUB_MESSAGE, STUB_PASSWORD } from '../src/engine/stub-core';

const cover = () => {
  const data = new Uint8ClampedArray(64 * 64 * 4);
  for (let i = 0; i < data.length; i++) data[i] = (i * 37) & 0xff;
  return { width: 64, height: 64, data };
};

describe('engine boundary (stub)', () => {
  it('announces itself as the stub', () => {
    expect(IS_STUB).toBe(true);
  });

  it('embed returns a new image and leaves the cover alone', async () => {
    const c = cover();
    const before = c.data.slice();
    const r = await engine.embed(c, {
      password: STUB_PASSWORD,
      payload: { kind: 'text', text: 'hi' },
    });
    expect(c.data).toEqual(before);
    expect(r.image.data).not.toBe(c.data);
    expect(r.psnr).toBeGreaterThan(40);
    for (let i = 3; i < r.image.data.length; i += 4) expect(r.image.data[i]).toBe(before[i]); // alpha untouched
  });

  it('extract: fixed message for the stub password, NO_MESSAGE otherwise', async () => {
    await expect(engine.extract(cover(), STUB_PASSWORD)).resolves.toEqual({
      kind: 'text',
      text: STUB_MESSAGE,
    });
    await expect(engine.extract(cover(), 'wrong')).rejects.toSatisfy(
      (e) => errorCode(e) === 'NO_MESSAGE',
    );
  });

  it('blocks weak passwords and oversize payloads', async () => {
    await expect(
      engine.embed(cover(), { password: 'password', payload: { kind: 'text', text: 'x' } }),
    ).rejects.toSatisfy((e) => errorCode(e) === 'WEAK_PASSWORD');
    const big = 'x'.repeat(engine.capacity(64, 64) + 1);
    await expect(
      engine.embed(cover(), { password: STUB_PASSWORD, payload: { kind: 'text', text: big } }),
    ).rejects.toSatisfy((e) => errorCode(e) === 'TOO_LARGE');
  });

  it('errorCode maps foreign errors to INTERNAL', () => {
    expect(errorCode(new Error('boom'))).toBe('INTERNAL');
    expect(errorCode({ code: 'SOMETHING' })).toBe('INTERNAL');
    expect(errorCode(null)).toBe('INTERNAL');
  });

  it('encodePng writes a valid PNG signature and IHDR', () => {
    const png = engine.encodePng(cover());
    expect(Array.from(png.slice(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    expect(new TextDecoder().decode(png.slice(12, 16))).toBe('IHDR');
  });
});
