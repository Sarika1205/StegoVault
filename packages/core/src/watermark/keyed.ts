// Keyed streams for the watermark (docs/WATERMARK.md §3). WebCrypto only.
// Mirrors python/stegovault/watermark.py (_derive, _keystream, _permutation, _layout).

import { WatermarkError } from './errors.js';
import { CODED_BITS, N_SLOTS } from './params.js';

const enc = new TextEncoder();

function subtle(): SubtleCrypto {
  const s = globalThis.crypto?.subtle;
  if (!s) throw new WatermarkError('BAD_INPUT', 'WebCrypto is not available');
  return s;
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

async function sha256(data: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await subtle().digest('SHA-256', data));
}

/** AES-256-CTR keystream under `k`, counter block starting at all-zero (FORMAT.md §4.1). */
export async function keystream(k: Uint8Array<ArrayBuffer>, nbytes: number): Promise<Uint8Array> {
  const key = await subtle().importKey('raw', k, 'AES-CTR', false, ['encrypt']);
  const out = await subtle().encrypt(
    { name: 'AES-CTR', counter: new Uint8Array(16), length: 128 },
    key,
    new Uint8Array(nbytes),
  );
  return new Uint8Array(out);
}

export async function deriveKeys(
  key: string,
): Promise<{ perm: Uint8Array<ArrayBuffer>; chip: Uint8Array<ArrayBuffer> }> {
  if (typeof key !== 'string' || key.length === 0) {
    throw new WatermarkError('BAD_INPUT', 'key must be a non-empty string');
  }
  const raw = enc.encode(key.normalize('NFC'));
  const seed = await sha256(concat(enc.encode('StegoVault watermark v1\0'), raw));
  return {
    perm: await sha256(concat(seed, enc.encode('perm'))),
    chip: await sha256(concat(seed, enc.encode('chip'))),
  };
}

/** Full Fisher–Yates over [0, n) with rand_below from the AES-CTR u32be stream. */
export async function permutation(k: Uint8Array<ArrayBuffer>, n: number): Promise<Uint32Array> {
  let buf = await keystream(k, 4 * n + 4096);
  let view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let words = buf.length >>> 2;
  let pos = 0;
  const a = new Uint32Array(n);
  for (let i = 0; i < n; i++) a[i] = i;
  for (let i = 0; i < n; i++) {
    const m = n - i;
    const lim = 4294967296 - (4294967296 % m);
    let r: number;
    for (;;) {
      if (pos >= words) {
        buf = await keystream(k, 4 * words * 2);
        view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
        words = buf.length >>> 2;
      }
      r = view.getUint32(4 * pos, false);
      pos++;
      if (r < lim) break;
    }
    const j = i + (r % m);
    const t = a[i] as number;
    a[i] = a[j] as number;
    a[j] = t;
  }
  return a;
}

export interface Layout {
  /** Coded-bit index carried by each slot. */
  bitOfSlot: Int32Array;
  /** ±1 chip of each slot. */
  chip: Float64Array;
}

export async function layout(key: string): Promise<Layout> {
  const { perm, chip: kChip } = await deriveKeys(key);
  const order = await permutation(perm, N_SLOTS);
  const chipBytes = await keystream(kChip, N_SLOTS / 8);
  const bitOfSlot = new Int32Array(N_SLOTS);
  const chip = new Float64Array(N_SLOTS);
  for (let m = 0; m < N_SLOTS; m++) {
    const s = order[m] as number;
    bitOfSlot[s] = m % CODED_BITS;
    const bit = ((chipBytes[m >> 3] as number) >> (7 - (m & 7))) & 1;
    chip[s] = bit * 2 - 1;
  }
  return { bitOfSlot, chip };
}
