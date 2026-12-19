// Message framing, CRC-16 and the rate-1/3 K=7 convolutional code with soft Viterbi
// (docs/WATERMARK.md §4). Mirrors python/stegovault/watermark.py.

import { GENERATORS, INFO_BITS, TAIL } from './params.js';

/** CRC-16/CCITT-FALSE: poly 0x1021, init 0xFFFF, no reflection, no final xor. */
export function crc16(data: Uint8Array): number {
  let crc = 0xffff;
  for (const byte of data) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

/** 88 info bits: len(1) || id zero-padded to 8 || crc16be over the first 9 bytes. */
export function messageBits(id: Uint8Array): Uint8Array {
  const msg = new Uint8Array(11);
  msg[0] = id.length;
  msg.set(id, 1);
  const crc = crc16(msg.subarray(0, 9));
  msg[9] = crc >> 8;
  msg[10] = crc & 0xff;
  const bits = new Uint8Array(INFO_BITS);
  for (let t = 0; t < INFO_BITS; t++) bits[t] = ((msg[t >> 3] as number) >> (7 - (t & 7))) & 1;
  return bits;
}

function parity(x: number): number {
  x ^= x >> 4;
  x ^= x >> 2;
  x ^= x >> 1;
  return x & 1;
}

export function convEncode(bits: Uint8Array): Uint8Array {
  const out = new Uint8Array((bits.length + TAIL) * GENERATORS.length);
  let state = 0;
  let o = 0;
  for (let t = 0; t < bits.length + TAIL; t++) {
    const b = t < bits.length ? (bits[t] as number) : 0;
    const reg = (b << 6) | state;
    for (const g of GENERATORS) out[o++] = parity(reg & g);
    state = reg >> 1;
  }
  return out;
}

// next state and ±1 outputs for (state, input)
const NEXT = new Int32Array(128);
const OUT = new Float64Array(128 * 3);
for (let s = 0; s < 64; s++) {
  for (let u = 0; u < 2; u++) {
    const reg = (u << 6) | s;
    NEXT[s * 2 + u] = reg >> 1;
    GENERATORS.forEach((g, j) => (OUT[(s * 2 + u) * 3 + j] = parity(reg & g) * 2 - 1));
  }
}

/** Soft-decision Viterbi maximising Σ soft·(±1); zero-terminated trellis. */
export function viterbi(soft: Float64Array): Uint8Array {
  const steps = INFO_BITS + TAIL;
  let metric = new Float64Array(64).fill(-Infinity);
  metric[0] = 0;
  let next = new Float64Array(64);
  const prevState = new Uint8Array(steps * 64);
  const prevBit = new Uint8Array(steps * 64);
  for (let t = 0; t < steps; t++) {
    const c0 = soft[3 * t] as number,
      c1 = soft[3 * t + 1] as number,
      c2 = soft[3 * t + 2] as number;
    next.fill(-Infinity);
    for (let s = 0; s < 64; s++) {
      const m = metric[s] as number;
      if (m === -Infinity) continue;
      for (let u = 0; u < 2; u++) {
        const idx = s * 2 + u;
        const ns = NEXT[idx] as number;
        const cand =
          m +
          (c0 * (OUT[idx * 3] as number) +
            c1 * (OUT[idx * 3 + 1] as number) +
            c2 * (OUT[idx * 3 + 2] as number));
        if (cand > (next[ns] as number)) {
          next[ns] = cand;
          prevState[t * 64 + ns] = s;
          prevBit[t * 64 + ns] = u;
        }
      }
    }
    const tmp = metric;
    metric = next;
    next = tmp;
  }
  const bits = new Uint8Array(steps);
  let state = 0;
  for (let t = steps - 1; t >= 0; t--) {
    bits[t] = prevBit[t * 64 + state] as number;
    state = prevState[t * 64 + state] as number;
  }
  return bits.subarray(0, INFO_BITS);
}

/** Parses 88 decoded bits; returns the id or null when framing/CRC fail. */
export function parseMessage(bits: Uint8Array): Uint8Array | null {
  const msg = new Uint8Array(11);
  for (let t = 0; t < INFO_BITS; t++)
    msg[t >> 3] = (msg[t >> 3] as number) | ((bits[t] as number) << (7 - (t & 7)));
  const len = msg[0] as number;
  if (len < 1 || len > 8) return null;
  for (let i = 1 + len; i < 9; i++) if (msg[i] !== 0) return null;
  if (crc16(msg.subarray(0, 9)) !== (((msg[9] as number) << 8) | (msg[10] as number))) return null;
  return msg.slice(1, 1 + len);
}
