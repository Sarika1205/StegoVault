/**
 * ============================================================================
 *  STUB — NOT THE REAL STEGOVAULT CORE. NOT SECURE. DO NOT SHIP.
 * ============================================================================
 *
 * A stand-in for @stegovault/core so the web app can be built and tested while
 * the real core is written in parallel. It implements the same API surface
 * (docs/API.md) with plausible behaviour:
 *
 *  - capacity / estimatePsnr / riskLevel use the real formulas (FORMAT §7).
 *  - embed really flips LSBs with ±1 (LSB matching) at keyed pseudo-random
 *    slots, so the before/after slider and the heatmap show genuine changes,
 *    and extract really reads the message back. But the "encryption" is a
 *    toy XOR keystream from SHA-256(password): it is not format v2.
 *  - decodePng throws UNSUPPORTED_FORMAT so the worker falls back to the
 *    browser decoder; encodePng writes valid but uncompressed PNGs.
 *  - analyze computes a real chi-square and RS estimate, but simply.
 *
 * Swap: in ./worker.ts, replace the `import * as core from './stub-core'` line
 * with `import * as core from '@stegovault/core'`.
 */
/* eslint-disable @typescript-eslint/no-non-null-assertion -- typed-array indexing under noUncheckedIndexedAccess; temporary stub */
import type {
  AnalysisReport,
  EmbedOptions,
  EmbedResult,
  ExtractStage,
  PasswordStrength,
  Payload,
  RgbaImage,
  RiskLevel,
  StegoErrorCode,
} from './types';

export const IS_STUB = true;

/** The robust watermark has no stub: it is the real core's (pure TypeScript, no secrets). */
export { watermarkEmbed, watermarkDetect } from '@stegovault/core';

export class StegoError extends Error {
  code: StegoErrorCode;
  constructor(code: StegoErrorCode, message?: string) {
    super(message ?? code);
    this.code = code;
    this.name = 'StegoError';
  }
}

const MAX_PIXELS = 50_000_000;
const MIN_SIDE = 16;

export function validateDimensions(w: number, h: number): void {
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < MIN_SIDE || h < MIN_SIDE) {
    throw new StegoError('IMAGE_TOO_SMALL');
  }
  if (w * h > MAX_PIXELS) throw new StegoError('IMAGE_TOO_LARGE');
}

// ---- capacity and live estimates (real formulas) ----------------------------

function laneSlots(w: number, h: number, lane: 0 | 1 | 2): number {
  const px = w * h;
  if (lane === 0) return 3 * px;
  if (lane === 1) return 3 * Math.ceil(px / 2);
  return 3 * Math.floor(px / 2);
}

export function capacity(width: number, height: number, deniable = false): number {
  const n = deniable
    ? Math.min(laneSlots(width, height, 1), laneSlots(width, height, 2))
    : laneSlots(width, height, 0);
  return Math.max(0, Math.floor((n - 128) / 8) - 48);
}

const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', { fatal: true });

async function deflateRawSize(bytes: Uint8Array): Promise<number> {
  if (typeof CompressionStream === 'undefined' || bytes.length < 32) return Infinity;
  const stream = new Blob([bytes as BlobPart])
    .stream()
    .pipeThrough(new CompressionStream('deflate-raw'));
  const out = await new Response(stream).arrayBuffer();
  return out.byteLength;
}

export async function payloadSize(
  payload: Payload,
  compress: 'auto' | 'never' = 'auto',
): Promise<number> {
  let head = 6;
  let data: Uint8Array;
  if (payload.kind === 'text') {
    data = enc.encode(payload.text);
  } else {
    head += 2 + enc.encode(payload.name).length + 2 + payload.mime.length;
    data = payload.bytes;
  }
  let size = data.length;
  if (compress === 'auto') size = Math.min(size, await deflateRawSize(data));
  return head + size;
}

/** LSB matching: each written bit changes a value by ±1 with probability 1/2. */
export function estimatePsnr(width: number, height: number, payloadBytes: number): number {
  const bits = (payloadBytes + 48) * 8 + 128;
  const mse = (0.5 * bits) / (3 * width * height);
  if (mse <= 0) return Infinity;
  return 10 * Math.log10((255 * 255) / mse);
}

export function riskLevel(fill: number): { level: RiskLevel; advice: string } {
  if (fill < 0.1)
    return { level: 'low', advice: 'Low fill. Changes are sparse and hard to spot statistically.' };
  if (fill < 0.35)
    return {
      level: 'moderate',
      advice: 'Keep fill under 10% for better stealth: use a larger image or a shorter message.',
    };
  return {
    level: 'high',
    advice: 'High fill. Statistical tests may flag this image. Use a much larger cover.',
  };
}

// ---- password strength (heuristic, zxcvbn-ish) ------------------------------

const COMMON = new Set([
  'password',
  'passw0rd',
  '123456',
  '12345678',
  '123456789',
  'qwerty',
  'letmein',
  'iloveyou',
  'admin',
  'welcome',
  'monkey',
  'dragon',
  'football',
  'abc123',
  'secret',
  'stegovault',
  'sunshine',
  'princess',
  'trustno1',
  '111111',
  '000000',
  'password1',
  'qwertyuiop',
]);

export function passwordStrength(pw: string): PasswordStrength {
  if (pw.length === 0) return { score: 0, blocked: true, feedback: 'Enter a password.' };
  const lower = pw.toLowerCase();
  if (COMMON.has(lower))
    return { score: 0, blocked: true, feedback: 'This is one of the most common passwords.' };
  if (/^(.)\1+$/.test(pw))
    return { score: 0, blocked: true, feedback: 'Repeated characters are guessed instantly.' };
  if (
    /^(?:0123456789|abcdefghijklmnopqrstuvwxyz|qwertyuiop)/i.test(pw) ||
    (/^\d+$/.test(pw) && pw.length < 10)
  ) {
    return {
      score: 0,
      blocked: true,
      feedback: 'Sequences and short numbers are guessed instantly.',
    };
  }
  let pool = 0;
  if (/[a-z]/.test(pw)) pool += 26;
  if (/[A-Z]/.test(pw)) pool += 26;
  if (/\d/.test(pw)) pool += 10;
  if (/[^A-Za-z0-9]/.test(pw)) pool += 33;
  const unique = new Set(pw).size;
  const bits = Math.log2(Math.max(pool, 2)) * Math.min(pw.length, unique * 2);
  const score = (
    bits < 28 ? 0 : bits < 40 ? 1 : bits < 60 ? 2 : bits < 80 ? 3 : 4
  ) as PasswordStrength['score'];
  const feedback =
    score <= 1
      ? 'Too easy to guess. Use four or more unrelated words.'
      : score === 2
        ? 'Acceptable. A few more words would make it much stronger.'
        : 'Strong.';
  return { score, blocked: score <= 1, feedback };
}

// ---- toy keyed PRNG ----------------------------------------------------------

async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource));
}

class Xoshiro {
  private s: Uint32Array;
  constructor(seed: Uint8Array) {
    const v = new DataView(seed.buffer, seed.byteOffset, 16);
    this.s = new Uint32Array([
      v.getUint32(0),
      v.getUint32(4),
      v.getUint32(8),
      v.getUint32(12) || 1,
    ]);
  }
  next(): number {
    const s = this.s;
    const r = Math.imul(rotl(Math.imul(s[1]!, 5), 7), 9) >>> 0;
    const t = s[1]! << 9;
    s[2]! ^= s[0]!;
    s[3]! ^= s[1]!;
    s[1]! ^= s[2]!;
    s[0]! ^= s[3]!;
    s[2]! ^= t;
    s[3] = rotl(s[3]!, 11);
    return r;
  }
  below(n: number): number {
    return Math.floor((this.next() / 4294967296) * n);
  }
}
function rotl(x: number, k: number): number {
  return ((x << k) | (x >>> (32 - k))) >>> 0;
}

/** Lazy partial Fisher–Yates over [0, n), sparse while small. */
function* shuffled(rng: Xoshiro, n: number): Generator<number> {
  const swaps = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    const j = i + rng.below(n - i);
    const aj = swaps.get(j) ?? j;
    const ai = swaps.get(i) ?? i;
    swaps.set(j, ai);
    swaps.delete(i);
    yield aj;
  }
}

function laneToByte(lane: 0 | 1 | 2, n: number): number {
  const c = n % 3;
  const k = Math.floor(n / 3);
  const p = lane === 0 ? k : lane === 1 ? 2 * k : 2 * k + 1;
  return 4 * p + c;
}

// ---- toy container -----------------------------------------------------------

function serialize(p: Payload): Uint8Array {
  if (p.kind === 'text') {
    const t = enc.encode(p.text);
    const out = new Uint8Array(1 + t.length);
    out[0] = 1;
    out.set(t, 1);
    return out;
  }
  const name = enc.encode(p.name).slice(0, 255);
  const mime = enc.encode(p.mime).slice(0, 127);
  const out = new Uint8Array(1 + 2 + name.length + 2 + mime.length + p.bytes.length);
  const v = new DataView(out.buffer);
  let o = 0;
  out[o++] = 2;
  v.setUint16(o, name.length);
  o += 2;
  out.set(name, o);
  o += name.length;
  v.setUint16(o, mime.length);
  o += 2;
  out.set(mime, o);
  o += mime.length;
  out.set(p.bytes, o);
  return out;
}

function deserialize(b: Uint8Array): Payload {
  if (b[0] === 1) return { kind: 'text', text: dec.decode(b.subarray(1)) };
  if (b[0] === 2) {
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    let o = 1;
    const nl = v.getUint16(o);
    o += 2;
    const name = dec.decode(b.subarray(o, o + nl));
    o += nl;
    const ml = v.getUint16(o);
    o += 2;
    const mime = dec.decode(b.subarray(o, o + ml));
    o += ml;
    return { kind: 'file', name, mime, bytes: b.slice(o) };
  }
  throw new StegoError('NO_MESSAGE');
}

const MAGIC = [0x53, 0x54, 0x55, 0x42]; // "STUB"

async function laneKeys(
  password: string,
  lane: number,
): Promise<{ order: Xoshiro; xor: Xoshiro; pm: Xoshiro }> {
  const base = await sha256(enc.encode(`stub/${lane}/${password.normalize('NFC')}`));
  const k2 = await sha256(base);
  return { order: new Xoshiro(base), xor: new Xoshiro(k2), pm: new Xoshiro(k2.subarray(16)) };
}

const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Pretend to be scrypt (128 MiB, ~0.5 s) so progress UI has something to show. */
async function fakeKdf(onProgress?: (f: number) => void): Promise<void> {
  for (let i = 1; i <= 8; i++) {
    await tick(45);
    onProgress?.(i / 8);
  }
}

async function writeLane(
  data: Uint8ClampedArray,
  lane: 0 | 1 | 2,
  nSlots: number,
  password: string,
  payload: Payload,
  onEmbed?: (f: number) => void,
): Promise<{ bits: number; changed: number }> {
  const body = serialize(payload);
  const stream = new Uint8Array(8 + body.length);
  stream.set(MAGIC, 0);
  new DataView(stream.buffer).setUint32(4, body.length);
  stream.set(body, 8);
  const { order, xor, pm } = await laneKeys(password, lane);
  for (let i = 0; i < stream.length; i += 4) {
    const k = xor.next();
    for (let j = 0; j < 4 && i + j < stream.length; j++) stream[i + j]! ^= (k >>> (8 * j)) & 0xff;
  }
  const total = stream.length * 8;
  if (total > nSlots) throw new StegoError('TOO_LARGE');
  const slots = shuffled(order, nSlots);
  let changed = 0;
  for (let t = 0; t < total; t++) {
    const bit = (stream[t >> 3]! >> (7 - (t & 7))) & 1;
    const off = laneToByte(lane, slots.next().value as number);
    const v = data[off]!;
    const up = (pm.next() & 1) === 1;
    if ((v & 1) !== bit) {
      changed++;
      data[off] = v === 0 ? 1 : v === 255 ? 254 : up ? v + 1 : v - 1;
    }
    if ((t & 0x3ffff) === 0) {
      onEmbed?.(t / total);
      await tick(0);
    }
  }
  return { bits: total, changed };
}

async function readLane(
  data: Uint8ClampedArray,
  lane: 0 | 1 | 2,
  nSlots: number,
  password: string,
): Promise<Payload | null> {
  const { order, xor } = await laneKeys(password, lane);
  const slots = shuffled(order, nSlots);
  const readBytes = (count: number): Uint8Array => {
    const out = new Uint8Array(count);
    for (let t = 0; t < count * 8; t++) {
      const off = laneToByte(lane, slots.next().value as number);
      out[t >> 3]! |= (data[off]! & 1) << (7 - (t & 7));
    }
    return out;
  };
  const keystream: number[] = [];
  const unxor = (b: Uint8Array, start: number) => {
    for (let i = 0; i < b.length; i++) {
      const idx = start + i;
      while (keystream.length <= idx >> 2) keystream.push(xor.next());
      b[i]! ^= (keystream[idx >> 2]! >>> (8 * (idx & 3))) & 0xff;
    }
    return b;
  };
  if (nSlots < 64) return null;
  const head = unxor(readBytes(8), 0);
  if (!MAGIC.every((m, i) => head[i] === m)) return null;
  const len = new DataView(head.buffer).getUint32(4);
  if ((8 + len) * 8 > nSlots || len < 1) return null;
  const body = unxor(readBytes(len), 8);
  try {
    return deserialize(body);
  } catch {
    return null;
  }
}

export async function embed(cover: RgbaImage, opts: EmbedOptions): Promise<EmbedResult> {
  validateDimensions(cover.width, cover.height);
  if (passwordStrength(opts.password).blocked) throw new StegoError('WEAK_PASSWORD');
  if (opts.decoy) {
    if (passwordStrength(opts.decoy.password).blocked) throw new StegoError('WEAK_PASSWORD');
    if (opts.decoy.password.normalize('NFC') === opts.password.normalize('NFC'))
      throw new StegoError('SAME_PASSWORD');
  }
  const deniable = !!opts.decoy;
  const cap = capacity(cover.width, cover.height, deniable);
  const size = await payloadSize(opts.payload, opts.compress);
  if (size > cap) throw new StegoError('TOO_LARGE');
  if (opts.decoy && (await payloadSize(opts.decoy.payload, opts.compress)) > cap)
    throw new StegoError('TOO_LARGE');

  await fakeKdf((f) => opts.onProgress?.(f, 'kdf'));
  if (opts.decoy) await fakeKdf((f) => opts.onProgress?.(f, 'kdf'));
  opts.onProgress?.(1, 'encrypt');

  const data = new Uint8ClampedArray(cover.data);
  const { width: w, height: h } = cover;
  let bits: number;
  let changed: number;
  let laneN: number;
  if (!opts.decoy) {
    laneN = laneSlots(w, h, 0);
    const r = await writeLane(data, 0, laneN, opts.password, opts.payload, (f) =>
      opts.onProgress?.(f, 'embed'),
    );
    bits = r.bits;
    changed = r.changed;
  } else {
    const realLane =
      opts.laneForReal ?? (crypto.getRandomValues(new Uint8Array(1))[0]! & 1 ? 1 : 2);
    const decoyLane = realLane === 1 ? 2 : 1;
    laneN = Math.min(laneSlots(w, h, 1), laneSlots(w, h, 2));
    const a = await writeLane(
      data,
      realLane,
      laneSlots(w, h, realLane),
      opts.password,
      opts.payload,
      (f) => opts.onProgress?.(f / 2, 'embed'),
    );
    const b = await writeLane(
      data,
      decoyLane,
      laneSlots(w, h, decoyLane),
      opts.decoy.password,
      opts.decoy.payload,
      (f) => opts.onProgress?.(0.5 + f / 2, 'embed'),
    );
    bits = Math.max(a.bits, b.bits);
    changed = a.changed + b.changed;
  }
  opts.onProgress?.(1, 'embed');
  const image = { width: w, height: h, data };
  return {
    image,
    changedSlots: changed,
    bitsWritten: bits,
    psnr: psnr(cover, image),
    fill: bits / laneN,
  };
}

export async function extract(
  img: RgbaImage,
  password: string,
  opts?: { onProgress?: (f: number, stage: ExtractStage) => void },
): Promise<Payload> {
  validateDimensions(img.width, img.height);
  await fakeKdf((f) => opts?.onProgress?.(f, 'kdf'));
  for (const lane of [0, 1, 2] as const) {
    const p = await readLane(img.data, lane, laneSlots(img.width, img.height, lane), password);
    opts?.onProgress?.((lane + 1) / 3, 'extract');
    if (p) return p;
  }
  throw new StegoError('NO_MESSAGE');
}

function psnr(a: RgbaImage, b: RgbaImage): number {
  let se = 0;
  const n = a.width * a.height;
  for (let i = 0; i < a.data.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      const d = a.data[i + c]! - b.data[i + c]!;
      se += d * d;
    }
  }
  if (se === 0) return Infinity;
  return 10 * Math.log10((255 * 255) / (se / (3 * n)));
}

// ---- analysis (simplified, but computed for real) -----------------------------

function lowerGammaRegularized(s: number, x: number): number {
  if (x <= 0) return 0;
  const lg = logGamma(s);
  if (x < s + 1) {
    let sum = 1 / s;
    let term = sum;
    for (let n = 1; n < 500; n++) {
      term *= x / (s + n);
      sum += term;
      if (Math.abs(term) < Math.abs(sum) * 1e-12) break;
    }
    return sum * Math.exp(-x + s * Math.log(x) - lg);
  }
  // continued fraction for Q, return 1 - Q
  let b = x + 1 - s;
  let c = 1 / 1e-300;
  let d = 1 / b;
  let hh = d;
  for (let i = 1; i < 500; i++) {
    const an = -i * (i - s);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < 1e-300) d = 1e-300;
    c = b + an / c;
    if (Math.abs(c) < 1e-300) c = 1e-300;
    d = 1 / d;
    const del = d * c;
    hh *= del;
    if (Math.abs(del - 1) < 1e-12) break;
  }
  return 1 - Math.exp(-x + s * Math.log(x) - lg) * hh;
}

function logGamma(z: number): number {
  const g = [
    76.180091729471, -86.505320329417, 24.014098240831, -1.2317395724502, 0.0012086509738662,
    -0.000005395239384953,
  ];
  const x = z;
  let y = z;
  let tmp = x + 5.5;
  tmp -= (x + 0.5) * Math.log(tmp);
  let ser = 1.00000000019;
  for (const gj of g) ser += gj / ++y;
  return -tmp + Math.log((2.506628274631 * ser) / x);
}

function rsRate(img: RgbaImage): number {
  // Fridrich RS with mask [0,1,1,0] on groups of 4 horizontally adjacent values, per channel.
  const { width: w, height: h, data } = img;
  const f1 = (v: number) => v ^ 1;
  const fm1 = (v: number) => ((v & 1) === 0 ? v - 1 : v + 1);
  const disc = (g: number[]) =>
    Math.abs(g[1]! - g[0]!) + Math.abs(g[2]! - g[1]!) + Math.abs(g[3]! - g[2]!);
  const stats = (flipAll: boolean) => {
    let rm = 0,
      sm = 0,
      rn = 0,
      sn = 0,
      n = 0;
    const step = Math.max(1, Math.floor((w * h) / 400_000));
    for (let c = 0; c < 3; c++) {
      for (let y = 0; y < h; y += step) {
        for (let x = 0; x + 3 < w; x += 4) {
          const g: number[] = [];
          for (let k = 0; k < 4; k++) {
            const v = data[4 * (y * w + x + k) + c]!;
            g.push(flipAll ? v ^ 1 : v);
          }
          const f0 = disc(g);
          const gp = [g[0]!, f1(g[1]!), f1(g[2]!), g[3]!];
          const gm = [g[0]!, fm1(g[1]!), fm1(g[2]!), g[3]!];
          const dp = disc(gp) - f0;
          const dm = disc(gm) - f0;
          if (dp > 0) rm++;
          else if (dp < 0) sm++;
          if (dm > 0) rn++;
          else if (dm < 0) sn++;
          n++;
        }
      }
    }
    return n ? { rm: rm / n, sm: sm / n, rn: rn / n, sn: sn / n } : { rm: 0, sm: 0, rn: 0, sn: 0 };
  };
  const a = stats(false);
  const b = stats(true);
  const d0 = a.rm - a.sm;
  const d1 = b.rm - b.sm;
  const dn0 = a.rn - a.sn;
  const dn1 = b.rn - b.sn;
  const A = 2 * (d1 + d0);
  const B = dn0 - dn1 - d1 - 3 * d0;
  const C = d0 - dn0;
  let z: number;
  if (Math.abs(A) < 1e-9) z = B !== 0 ? -C / B : 0;
  else {
    const disc2 = B * B - 4 * A * C;
    if (disc2 < 0) return 0;
    const r1 = (-B + Math.sqrt(disc2)) / (2 * A);
    const r2 = (-B - Math.sqrt(disc2)) / (2 * A);
    z = Math.abs(r1) < Math.abs(r2) ? r1 : r2;
  }
  const p = z / (z - 0.5);
  return Number.isFinite(p) ? Math.min(1, Math.max(0, p)) : 0;
}

export function analyze(img: RgbaImage): AnalysisReport {
  const hist = new Float64Array(256);
  let ones = 0;
  let total = 0;
  for (let i = 0; i < img.data.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      const v = img.data[i + c]!;
      hist[v]!++;
      ones += v & 1;
      total++;
    }
  }
  let chi = 0;
  let k = 0;
  for (let i = 0; i < 128; i++) {
    const e = (hist[2 * i]! + hist[2 * i + 1]!) / 2;
    if (e > 4) {
      chi += (hist[2 * i]! - e) ** 2 / e;
      k++;
    }
  }
  const dof = Math.max(1, k - 1);
  const pValue = 1 - lowerGammaRegularized(dof / 2, chi / 2);
  const p1 = total ? ones / total : 0;
  const ent = p1 <= 0 || p1 >= 1 ? 0 : -(p1 * Math.log2(p1) + (1 - p1) * Math.log2(1 - p1));
  const rate = rsRate(img);
  return {
    chiSquare: { pValue, suspicious: pValue > 0.95 },
    rs: { estimatedRate: rate, suspicious: rate > 0.1 },
    lsbEntropy: ent,
  };
}

export function diffHeatmap(a: RgbaImage, b: RgbaImage, amplify = 255): RgbaImage {
  if (a.width !== b.width || a.height !== b.height) throw new StegoError('BAD_INPUT');
  const out = new Uint8ClampedArray(a.data.length);
  for (let i = 0; i < a.data.length; i += 4) {
    let d = 0;
    for (let c = 0; c < 3; c++) d = Math.max(d, Math.abs(a.data[i + c]! - b.data[i + c]!));
    const lum = (a.data[i]! * 0.299 + a.data[i + 1]! * 0.587 + a.data[i + 2]! * 0.114) / 255;
    if (d === 0) {
      const g = 214 + lum * 30; // faint paper-toned ghost of the cover
      out[i] = g;
      out[i + 1] = g - 6;
      out[i + 2] = g - 18;
    } else {
      const t = Math.min(1, (d * amplify) / 255);
      out[i] = 200 - 40 * (1 - t);
      out[i + 1] = 48 + 120 * (1 - t);
      out[i + 2] = 28 + 120 * (1 - t);
    }
    out[i + 3] = 255;
  }
  return { width: a.width, height: a.height, data: out };
}

// ---- PNG ------------------------------------------------------------------------

/** The stub cannot decode PNG; the worker falls back to the browser decoder. */
export function decodePng(bytes: Uint8Array): RgbaImage {
  void bytes;
  throw new StegoError('UNSUPPORTED_FORMAT', 'stub: decodePng not implemented');
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array, start: number, end: number): number {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Valid PNG with stored (uncompressed) deflate blocks. RGB when fully opaque. */
export function encodePng(img: RgbaImage): Uint8Array {
  const { width: w, height: h, data } = img;
  let opaque = true;
  for (let i = 3; i < data.length; i += 4)
    if (data[i] !== 255) {
      opaque = false;
      break;
    }
  const ch = opaque ? 3 : 4;
  const rowLen = 1 + w * ch;
  const raw = new Uint8Array(rowLen * h);
  for (let y = 0; y < h; y++) {
    let o = y * rowLen + 1;
    for (let x = 0; x < w; x++) {
      const i = 4 * (y * w + x);
      raw[o++] = data[i]!;
      raw[o++] = data[i + 1]!;
      raw[o++] = data[i + 2]!;
      if (ch === 4) raw[o++] = data[i + 3]!;
    }
  }
  const blocks = Math.max(1, Math.ceil(raw.length / 65535));
  const zlen = 2 + raw.length + blocks * 5 + 4;
  const z = new Uint8Array(zlen);
  z[0] = 0x78;
  z[1] = 0x01;
  let zo = 2;
  for (let b = 0; b < blocks; b++) {
    const start = b * 65535;
    const len = Math.min(65535, raw.length - start);
    z[zo++] = b === blocks - 1 ? 1 : 0;
    z[zo++] = len & 0xff;
    z[zo++] = len >> 8;
    z[zo++] = ~len & 0xff;
    z[zo++] = (~len >> 8) & 0xff;
    z.set(raw.subarray(start, start + len), zo);
    zo += len;
  }
  let a = 1,
    bb = 0;
  for (let i = 0; i < raw.length; i++) {
    a = (a + raw[i]!) % 65521;
    bb = (bb + a) % 65521;
  }
  new DataView(z.buffer).setUint32(zo, ((bb << 16) | a) >>> 0);

  const chunks: Array<[string, Uint8Array]> = [];
  const ihdr = new Uint8Array(13);
  const iv = new DataView(ihdr.buffer);
  iv.setUint32(0, w);
  iv.setUint32(4, h);
  ihdr[8] = 8;
  ihdr[9] = opaque ? 2 : 6;
  chunks.push(['IHDR', ihdr], ['IDAT', z], ['IEND', new Uint8Array(0)]);
  const size = 8 + chunks.reduce((s, [, d]) => s + 12 + d.length, 0);
  const out = new Uint8Array(size);
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ov = new DataView(out.buffer);
  let o = 8;
  for (const [type, d] of chunks) {
    ov.setUint32(o, d.length);
    for (let i = 0; i < 4; i++) out[o + 4 + i] = type.charCodeAt(i);
    out.set(d, o + 8);
    ov.setUint32(o + 8 + d.length, crc32(out, o + 4, o + 8 + d.length));
    o += 12 + d.length;
  }
  return out;
}
