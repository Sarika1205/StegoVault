import { describe, expect, it } from 'vitest';
import { IS_STUB, engine, errorCode } from '../src/engine';

const PW = 'correct horse battery staple ledger';
const DECOY_PW = 'umbrella quartz meadow lantern ferry';

const cover = () => {
  const data = new Uint8ClampedArray(64 * 64 * 4);
  for (let i = 0; i < data.length; i++) data[i] = (i * 37) & 0xff;
  return { width: 64, height: 64, data };
};

// scrypt costs ~1.5 s per password.
describe('engine boundary (real core)', { timeout: 30_000 }, () => {
  it('is the real core', () => {
    expect(IS_STUB).toBe(false);
  });

  it('round-trips text and leaves the cover alone', async () => {
    const c = cover();
    const before = c.data.slice();
    const r = await engine.embed(c, { password: PW, payload: { kind: 'text', text: 'hi' } });
    expect(c.data).toEqual(before);
    expect(r.psnr).toBeGreaterThan(40);
    await expect(engine.extract(r.image, PW)).resolves.toEqual({ kind: 'text', text: 'hi' });
    await expect(engine.extract(r.image, 'not the password at all')).rejects.toSatisfy(
      (e) => errorCode(e) === 'NO_MESSAGE',
    );
  });

  it('deniable mode: each password opens its own message; same password rejected', async () => {
    const r = await engine.embed(cover(), {
      password: PW,
      payload: { kind: 'file', name: 'a.txt', mime: 'text/plain', bytes: new Uint8Array([1, 2]) },
      decoy: { password: DECOY_PW, payload: { kind: 'text', text: 'decoy' } },
    });
    await expect(engine.extract(r.image, DECOY_PW)).resolves.toEqual({
      kind: 'text',
      text: 'decoy',
    });
    const real = await engine.extract(r.image, PW);
    expect(real.kind === 'file' && Array.from(real.bytes)).toEqual([1, 2]);
    await expect(
      engine.embed(cover(), {
        password: PW,
        payload: { kind: 'text', text: 'a' },
        decoy: { password: PW, payload: { kind: 'text', text: 'b' } },
      }),
    ).rejects.toSatisfy((e) => errorCode(e) === 'SAME_PASSWORD');
  });

  it('flags weak passwords, blocks and oversize payloads', async () => {
    // The core leaves enforcement to callers; the worker refuses blocked passwords.
    expect(engine.passwordStrength('password').blocked).toBe(true);
    const big = new Uint8Array(engine.capacity(64, 64) + 64).map((_, i) => (i * 131) & 0xff);
    await expect(
      engine.embed(cover(), {
        password: PW,
        payload: { kind: 'file', name: 'b', mime: 'x/y', bytes: big },
        compress: 'never',
      }),
    ).rejects.toSatisfy((e) => errorCode(e) === 'TOO_LARGE');
  });

  it('estimates take the unpadded size', async () => {
    const n = await engine.payloadSize({ kind: 'text', text: 'hello' });
    expect(n).toBeLessThan(64);
    expect(engine.estimatePsnr(64, 64, n)).toBeGreaterThan(40);
    expect(engine.estimateFill(64, 64, n)).toBeGreaterThan(0);
  });

  it('safeFileName strips paths and controls', () => {
    expect(engine.safeFileName('../../etc/passwd')).toBe('passwd');
    expect(engine.safeFileName('a\u202egnp.exe')).toBe('agnp.exe');
    expect(engine.safeFileName('', 'hidden-file')).toBe('hidden-file');
  });

  it('errorCode maps foreign errors to INTERNAL', () => {
    expect(errorCode(new Error('boom'))).toBe('INTERNAL');
    expect(errorCode({ code: 'SOMETHING' })).toBe('INTERNAL');
    expect(errorCode(null)).toBe('INTERNAL');
  });
});
