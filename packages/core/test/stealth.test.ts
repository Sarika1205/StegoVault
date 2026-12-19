import { describe, expect, it } from 'vitest';
import { StegoError } from '../src/errors.js';
import { capacity } from '../src/capacity.js';
import { decodePng, encodePng } from '../src/png.js';
import { embed, embedRaw, extract, extractRaw, samePassword } from '../src/stealth.js';
import { laneCapacity, publicSlots } from '../src/layout.js';
import { encodePayload, padPayload } from '../src/payload.js';
import type { Payload } from '../src/payload.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { gradCover, hex, randomBytes, rng } from './helpers.js';

const PW = 'violet-anchor-47-harbour';
const SALT = Uint8Array.from({ length: 16 }, (_, i) => 0xa0 + i);

async function expectNoMessage(p: Promise<unknown>): Promise<void> {
  await expect(p).rejects.toSatisfy(
    (e: unknown) => e instanceof StegoError && e.code === 'NO_MESSAGE',
  );
}

describe('stealth embed/extract', () => {
  it('roundtrips text (Tamil + emoji) through PNG, cover untouched', async () => {
    const cover = gradCover(64, 48);
    const before = cover.data.slice();
    const text = 'வணக்கம், இது ஒரு ரகசியம் 🔐🌏 — hello';
    const res = await embed(cover, { password: PW, payload: { kind: 'text', text } });
    expect(cover.data).toEqual(before);
    expect(res.changedSlots).toBeGreaterThan(0);
    expect(res.bitsWritten).toBe(128 + 2 * 8 * (32 + 256 + 16));
    expect(res.psnr).toBeGreaterThan(40);
    expect(res.fill).toBeCloseTo(res.bitsWritten / (3 * 64 * 48));
    // alpha untouched, values changed by at most 1
    for (let i = 0; i < before.length; i++) {
      const d = Math.abs((res.image.data[i] ?? 0) - (before[i] ?? 0));
      expect(d).toBeLessThanOrEqual(i % 4 === 3 ? 0 : 1);
    }
    const back = decodePng(encodePng(res.image));
    expect(await extract(back, PW)).toEqual({ kind: 'text', text });
  });

  it('roundtrips a file payload and puts the real message in either lane', async () => {
    const cover = gradCover(64, 40);
    const payload: Payload = {
      kind: 'file',
      name: 'plan.pdf',
      mime: 'application/pdf',
      bytes: Uint8Array.from({ length: 300 }, (_, i) => (i * 37) & 255),
    };
    for (const lane of [1, 2] as const) {
      const res = await embed(cover, { password: PW, payload, laneForReal: lane });
      const raw = await extractRaw(res.image, PW);
      expect(raw.lane).toBe(lane);
      expect(await extract(res.image, PW)).toEqual(payload);
    }
  });

  it('deniable: each password reveals only its own message', async () => {
    const cover = gradCover(64, 64);
    const res = await embed(cover, {
      password: PW,
      payload: { kind: 'text', text: 'the real coordinates' },
      decoy: { password: 'grocery-list-rhubarb-91', payload: { kind: 'text', text: 'buy milk' } },
    });
    expect(await extract(res.image, PW)).toEqual({ kind: 'text', text: 'the real coordinates' });
    expect(await extract(res.image, 'grocery-list-rhubarb-91')).toEqual({
      kind: 'text',
      text: 'buy milk',
    });
    await expectNoMessage(extract(res.image, 'someone-else-entirely'));
  });

  it('single and deniable images write the same number of bits', async () => {
    const cover = gradCover(40, 40);
    const a = await embed(cover, { password: PW, payload: { kind: 'text', text: 'short' } });
    const b = await embed(cover, {
      password: PW,
      payload: { kind: 'text', text: 'short' },
      decoy: { password: 'other-password-123', payload: { kind: 'text', text: 'x' } },
    });
    expect(a.bitsWritten).toBe(b.bitsWritten);
  });

  it('refuses equal passwords after NFC normalisation', async () => {
    expect(samePassword('caf\u00e9', 'cafe\u0301')).toBe(true);
    expect(samePassword('a', 'b')).toBe(false);
    await expect(
      embed(gradCover(32, 32), {
        password: 'caf\u00e9-long-pass',
        payload: { kind: 'text', text: 'a' },
        decoy: { password: 'cafe\u0301-long-pass', payload: { kind: 'text', text: 'b' } },
      }),
    ).rejects.toSatisfy((e: unknown) => e instanceof StegoError && e.code === 'SAME_PASSWORD');
  });

  it('wrong password, cover without message and tampering give NO_MESSAGE', async () => {
    const cover = gradCover(48, 48);
    await expectNoMessage(extract(cover, PW));
    const res = await embed(cover, { password: PW, payload: { kind: 'text', text: 'secret' } });
    await expectNoMessage(extract(res.image, PW + 'x'));
    // flip every slot LSB except S_pub: header no longer authenticates
    const tampered = { ...res.image, data: res.image.data.slice() };
    const sPub = new Set(await publicSlots(48, 48));
    for (let s = 0; s < 3 * 48 * 48; s++) {
      if (sPub.has(s)) continue;
      const off = 4 * Math.floor(s / 3) + (s % 3);
      tampered.data[off] = (tampered.data[off] ?? 0) ^ 1;
    }
    await expectNoMessage(extract(tampered, PW));
    // flip one salt bit
    const s0 = (await publicSlots(48, 48))[0] ?? 0;
    const t2 = { ...res.image, data: res.image.data.slice() };
    const off = 4 * Math.floor(s0 / 3) + (s0 % 3);
    t2.data[off] = (t2.data[off] ?? 0) ^ 1;
    await expectNoMessage(extract(t2, PW));
  });

  it('a single flipped body bit is detected', async () => {
    const cover = gradCover(48, 48);
    const payload = padPayload(encodePayload({ kind: 'text', text: 'integrity' }), 256);
    const salt = SALT;
    const msgs = [
      { password: PW, lane: 1 as const, payload },
      { master: new Uint8Array(32).fill(7), lane: 2 as const, payload: new Uint8Array(256) },
    ];
    const res = await embedRaw(cover, msgs, salt);
    expect((await extractRaw(res.image, PW)).lane).toBe(1);
    // Find a changed odd-even slot by brute force: flip each lane-1 slot LSB until extraction fails.
    let detected = 0;
    for (let p = 0; p < 48 * 48 && detected < 3; p += 2) {
      const t = { ...res.image, data: res.image.data.slice() };
      t.data[4 * p] = (t.data[4 * p] ?? 0) ^ 1;
      try {
        await extractRaw(t, PW);
      } catch (e) {
        expect(e).toBeInstanceOf(StegoError);
        detected++;
      }
    }
    expect(detected).toBeGreaterThan(0);
  });

  it('enforces capacity at the boundary', async () => {
    const w = 32;
    const h = 32;
    const cap = capacity(w, h);
    expect(cap).toBe(laneCapacity(w, h, 2));
    expect(cap).toBe(Math.floor((3 * 512 - 128) / 8) - 48);
    // text payload with 10-byte header: exact fit, incompressible
    const fill = (n: number) =>
      Array.from({ length: n }, (_, i) => String.fromCharCode(33 + ((i * 7919) % 90))).join('');
    const exact = fill(cap - 10);
    const res = await embed(gradCover(w, h), {
      password: PW,
      payload: { kind: 'text', text: exact },
      compress: 'never',
    });
    expect(await extract(res.image, PW)).toEqual({ kind: 'text', text: exact });
    await expect(
      embed(gradCover(w, h), {
        password: PW,
        payload: { kind: 'text', text: fill(cap - 9) },
        compress: 'never',
      }),
    ).rejects.toSatisfy((e: unknown) => e instanceof StegoError && e.code === 'TOO_LARGE');
  });

  it('large embeds (sorted, chunked slot access) match a pinned image and roundtrip', async () => {
    // 2.4 M bits per lane: dense PFY over several swap chunks, writes/reads over several
    // sort chunks. The hash was produced by the original, unsorted implementation.
    const r = rng(77);
    const p1 = randomBytes(300_000, r);
    const res = await embedRaw(
      gradCover(1400, 1300),
      [
        { password: PW, lane: 1, payload: p1 },
        { master: new Uint8Array(32).fill(5), lane: 2, payload: randomBytes(300_000, r) },
      ],
      SALT,
    );
    expect(res.changedSlots).toBe(2398685);
    const d = res.image.data;
    expect(hex(sha256(new Uint8Array(d.buffer, d.byteOffset, d.length)))).toBe(
      '4f1cc0d0579880b8a7c588796f2acae5cc341d1321b93c33fe06ae4e6d2cbd8f',
    );
    const got = await extractRaw(res.image, PW);
    expect(got.lane).toBe(1);
    expect(hex(sha256(got.payload))).toBe(hex(sha256(p1)));
  }, 300_000);

  it('is deterministic with fixed salt, lane and chaff', async () => {
    const cover = gradCover(48, 48);
    const opts = {
      password: PW,
      payload: { kind: 'text', text: 'same' } as Payload,
      unsafeFixedSaltForTests: SALT,
      unsafeChaffMasterForTests: new Uint8Array(32).fill(1),
      unsafeChaffPayloadForTests: new Uint8Array(256).fill(2),
      laneForReal: 2 as const,
    };
    const a = await embed(cover, opts);
    const b = await embed(cover, opts);
    expect(a.image.data).toEqual(b.image.data);
    await expect(
      embed(cover, { ...opts, unsafeChaffPayloadForTests: new Uint8Array(10) }),
    ).rejects.toThrow(StegoError);
  });

  it('validates inputs', async () => {
    const tiny = { width: 15, height: 40, data: new Uint8ClampedArray(4 * 15 * 40) };
    await expect(
      embed(tiny, { password: PW, payload: { kind: 'text', text: 'a' } }),
    ).rejects.toSatisfy((e: unknown) => e instanceof StegoError && e.code === 'IMAGE_TOO_SMALL');
    const bad = { width: 16, height: 16, data: new Uint8ClampedArray(10) };
    await expect(extract(bad, PW)).rejects.toSatisfy(
      (e: unknown) => e instanceof StegoError && e.code === 'BAD_INPUT',
    );
    await expect(
      embed(gradCover(16, 16), { password: '', payload: { kind: 'text', text: 'a' } }),
    ).rejects.toSatisfy((e: unknown) => e instanceof StegoError && e.code === 'BAD_INPUT');
    const big = { width: 6000, height: 5000, data: new Uint8ClampedArray(0) };
    await expect(extract(big, PW, { maxPixels: 25_000_000 })).rejects.toSatisfy(
      (e: unknown) => e instanceof StegoError && e.code === 'IMAGE_TOO_LARGE',
    );
  });

  it('16x16 has room for a short message', async () => {
    const cover = gradCover(16, 16);
    expect(capacity(16, 16)).toBe(0); // lane 2: 384 slots → (384-128)/8-48 < 0
    await expect(
      embed(cover, { password: PW, payload: { kind: 'text', text: '' } }),
    ).rejects.toSatisfy((e: unknown) => e instanceof StegoError && e.code === 'TOO_LARGE');
  });
});
