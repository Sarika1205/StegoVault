import { readFileSync, writeFileSync } from 'node:fs';
import { encode as encodePng } from 'fast-png';
import { describe, expect, test } from 'vitest';
import type { RgbaImage } from '../../src/analysis/types.js';
import { WatermarkError, watermarkDetect, watermarkEmbed } from '../../src/watermark/index.js';
import { convEncode, crc16, messageBits, parseMessage, viterbi } from '../../src/watermark/ecc.js';
import { permutation } from '../../src/watermark/keyed.js';
import { syntheticCover } from '../analysis/covers.js';
import { jpegRoundtrip, loadJpeg, loadPng, resize } from './util.js';

const ID = new Uint8Array([0x53, 0x56, 0x2d, 0x30, 0x30, 0x34, 0x32, 0x21]);
const FIX = new URL('./fixtures/', import.meta.url);
const hex = (b: Uint8Array): string =>
  Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

describe('ECC building blocks', () => {
  test('CRC-16/CCITT-FALSE check value', () => {
    expect(crc16(new TextEncoder().encode('123456789'))).toBe(0x29b1);
  });

  test('Viterbi inverts the encoder and corrects errors', () => {
    const bits = messageBits(new Uint8Array([1, 2, 3]));
    const code = convEncode(bits);
    expect(code.length).toBe(282);
    const soft = Float64Array.from(code, (b) => b * 2 - 1);
    for (let i = 0; i < soft.length; i += 9) soft[i] = -(soft[i] as number); // ~11% hard errors
    const dec = viterbi(soft);
    expect(Array.from(dec)).toEqual(Array.from(bits));
    expect(parseMessage(dec)).toEqual(new Uint8Array([1, 2, 3]));
  });

  test('parseMessage rejects bad framing', () => {
    const bits = messageBits(new Uint8Array([9]));
    bits[87] = (bits[87] as number) ^ 1;
    expect(parseMessage(bits)).toBeNull();
  });

  test('Fisher–Yates permutation is a permutation', async () => {
    const p = await permutation(new Uint8Array(32), 1000);
    expect(new Set(p).size).toBe(1000);
  });
});

describe('robust watermark', () => {
  const cover = syntheticCover(11, 480, 360, 3);

  test('round trip, PSNR ≥ 38 dB, cover untouched', async () => {
    const before = new Uint8ClampedArray(cover.data);
    const { image, psnr, verified } = await watermarkEmbed(cover, 'owner key', ID);
    expect(cover.data).toEqual(before);
    expect(psnr).toBeGreaterThan(38);
    expect(verified).toBe(true);
    for (let i = 3; i < image.data.length; i += 4)
      if (image.data[i] !== 255) throw new Error('alpha changed');
    const det = await watermarkDetect(image, 'owner key');
    expect(det.found).toBe(true);
    expect(det.id).toEqual(ID);
    expect(det.confidence).toBeGreaterThan(0.9);
  });

  test('survives JPEG q75 / q50, resize 0.5x and 2x, resize+JPEG', async () => {
    const { image } = await watermarkEmbed(cover, 'owner key', ID);
    const attacks: [string, RgbaImage][] = [
      ['jpeg75', jpegRoundtrip(image, 75)],
      ['jpeg50', jpegRoundtrip(image, 50)],
      ['half', resize(image, 0.5)],
      ['double', resize(image, 2)],
      ['0.75+jpeg75', jpegRoundtrip(resize(image, 0.75), 75)],
    ];
    for (const [name, img] of attacks) {
      const det = await watermarkDetect(img, 'owner key');
      expect(det.found, name).toBe(true);
      expect(det.id, name).toEqual(ID);
    }
  });

  test('short ids of every length', async () => {
    const small = syntheticCover(12, 256, 192);
    for (let n = 1; n <= 8; n++) {
      const id = ID.slice(0, n);
      const { image } = await watermarkEmbed(small, `k${n}`, id, { strength: 1 });
      const det = await watermarkDetect(image, `k${n}`);
      expect(det.id).toEqual(id);
    }
  });

  test('unmarked images and wrong keys are not detected', async () => {
    let maxRho = 0;
    for (let s = 0; s < 12; s++) {
      const c = syntheticCover(100 + s, 320, 240);
      const un = await watermarkDetect(c, `random ${s}`);
      expect(un.found).toBe(false);
      maxRho = Math.max(maxRho, un.rho);
      if (s < 4) {
        const { image } = await watermarkEmbed(c, 'right key', ID);
        const wrong = await watermarkDetect(image, `wrong key ${s}`);
        expect(wrong.found).toBe(false);
        expect(wrong.id).toBeUndefined();
        expect(wrong.confidence).toBeLessThan(0.5);
        maxRho = Math.max(maxRho, wrong.rho);
      }
    }
    expect(maxRho).toBeLessThan(0.7);
  });

  test('input validation', async () => {
    const small: RgbaImage = { width: 32, height: 32, data: new Uint8ClampedArray(32 * 32 * 4) };
    await expect(watermarkEmbed(small, 'k', ID)).rejects.toMatchObject({ code: 'IMAGE_TOO_SMALL' });
    await expect(watermarkEmbed(cover, 'k', new Uint8Array(9))).rejects.toBeInstanceOf(
      WatermarkError,
    );
    await expect(watermarkEmbed(cover, 'k', new Uint8Array(0))).rejects.toBeInstanceOf(
      WatermarkError,
    );
    await expect(watermarkEmbed(cover, '', ID)).rejects.toMatchObject({ code: 'BAD_INPUT' });
    await expect(watermarkEmbed(cover, 'k', ID, { strength: 0 })).rejects.toMatchObject({
      code: 'BAD_INPUT',
    });
    await expect(
      watermarkDetect({ width: 100, height: 100, data: new Uint8ClampedArray(5) }, 'k'),
    ).rejects.toMatchObject({ code: 'BAD_INPUT' });
  });
});

describe('Python interop', () => {
  const exp = JSON.parse(readFileSync(new URL('expected.json', FIX), 'utf8')) as {
    key: string;
    id_hex: string;
    psnr: number;
  };

  test('TS detects the Python-marked PNG (and with the NFC-equivalent key)', async () => {
    const img = loadPng(new URL('py_marked.png', FIX));
    const det = await watermarkDetect(img, exp.key);
    expect(det.found).toBe(true);
    expect(hex(det.id ?? new Uint8Array())).toBe(exp.id_hex);
    const nfc = await watermarkDetect(img, exp.key.normalize('NFC'));
    expect(hex(nfc.id ?? new Uint8Array())).toBe(exp.id_hex);
  });

  test('TS detects the Python-marked image after Pillow JPEG q75', async () => {
    const det = await watermarkDetect(loadJpeg(new URL('py_marked_q75.jpg', FIX)), exp.key);
    expect(det.found).toBe(true);
    expect(hex(det.id ?? new Uint8Array())).toBe(exp.id_hex);
  });

  test('TS embedding of the same cover matches Python byte-for-byte', async () => {
    const cover = loadPng(new URL('cover.png', FIX));
    const py = loadPng(new URL('py_marked.png', FIX));
    const id = Uint8Array.from(exp.id_hex.match(/../g) ?? [], (h) => parseInt(h, 16));
    const { image, psnr } = await watermarkEmbed(cover, exp.key, id);
    let differing = 0;
    for (let i = 0; i < image.data.length; i++) if (image.data[i] !== py.data[i]) differing++;
    expect(differing).toBe(0);
    expect(psnr).toBeCloseTo(exp.psnr, 9);
  });

  test('TS-marked fixture (read by python/tests/test_watermark.py) is reproducible', async () => {
    const cover = loadPng(new URL('cover.png', FIX));
    const { image } = await watermarkEmbed(
      cover,
      'ts fixture key',
      new TextEncoder().encode('TS-0001'),
      {
        strength: 1.5,
      },
    );
    const url = new URL('ts_marked.png', FIX);
    // Regenerate with: WRITE_FIXTURES=1 NAPI_RS_FORCE_WASI=1 npx vitest run test/watermark
    if (
      (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env
        .WRITE_FIXTURES
    ) {
      writeFileSync(
        url,
        encodePng({ width: image.width, height: image.height, data: image.data, channels: 4 }),
      );
    }
    const stored = loadPng(url);
    expect(stored.data).toEqual(image.data);
  });
});
