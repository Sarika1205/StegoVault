import { hkdfSync, scryptSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { StegoError } from '../src/errors.js';
import { deriveLaneKeys, deriveMaster, hkdfKey, laneInfo, passwordBytes } from '../src/kdf.js';

describe('kdf', () => {
  it('normalises to NFC and enforces 1..1024 bytes', () => {
    const decomposed = 'e\u0301';
    expect(Array.from(passwordBytes(decomposed))).toEqual([0xc3, 0xa9]);
    expect(() => passwordBytes('')).toThrow(StegoError);
    expect(passwordBytes('a'.repeat(1024)).length).toBe(1024);
    expect(() => passwordBytes('a'.repeat(1025))).toThrow(StegoError);
    expect(() => passwordBytes('\u0bb5'.repeat(342))).toThrow(StegoError); // 1026 bytes
  });

  it('info strings are exact', () => {
    expect(new TextDecoder().decode(laneInfo('enc', 0).subarray(0, -1))).toBe('StegoVault/v2/enc/');
    expect(laneInfo('perm', 2).at(-1)).toBe(2);
    expect(laneInfo('pm', 1).length).toBe('StegoVault/v2/pm/'.length + 1);
  });

  it('master matches node:crypto scrypt; HKDF matches node:crypto hkdf', async () => {
    const salt = Uint8Array.from({ length: 16 }, (_, i) => i * 7);
    const pw = 'correct horse \u0b95\u0bbe battery';
    let last = 0;
    const master = await deriveMaster(pw, salt, (f) => {
      last = f;
    });
    const expected = scryptSync(Buffer.from(pw.normalize('NFC')), salt, 32, {
      N: 2 ** 17,
      r: 8,
      p: 1,
      maxmem: 256 * 1024 * 1024,
    });
    expect(Buffer.from(master).toString('hex')).toBe(expected.toString('hex'));
    expect(last).toBeGreaterThan(0.9);

    const keys = deriveLaneKeys(master, 1);
    const ref = (info: string) =>
      Buffer.from(
        hkdfSync(
          'sha256',
          master,
          Buffer.alloc(32),
          Buffer.concat([Buffer.from(info), Buffer.from([1])]),
          32,
        ),
      ).toString('hex');
    expect(Buffer.from(keys.kEnc).toString('hex')).toBe(ref('StegoVault/v2/enc/'));
    expect(Buffer.from(keys.kPerm).toString('hex')).toBe(ref('StegoVault/v2/perm/'));
    expect(Buffer.from(keys.kPm).toString('hex')).toBe(ref('StegoVault/v2/pm/'));
    // empty HKDF salt is equivalent to 32 zero bytes (RFC 5869)
    expect(Buffer.from(hkdfKey(master, laneInfo('enc', 1))).toString('hex')).toBe(
      Buffer.from(hkdfSync('sha256', master, Buffer.alloc(0), laneInfo('enc', 1), 32)).toString(
        'hex',
      ),
    );
  });

  it('rejects bad salt length', async () => {
    await expect(deriveMaster('pw', new Uint8Array(15))).rejects.toThrow(StegoError);
  });
});

describe('password validation', () => {
  it('rejects lone surrogates', () => {
    expect(() => passwordBytes('ab\ud800c')).toThrow(StegoError);
    expect(() => passwordBytes('\udfff')).toThrow(StegoError);
    expect(passwordBytes('😀').length).toBe(4);
  });
});
