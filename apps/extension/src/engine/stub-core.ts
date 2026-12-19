/**
 * ============================================================================
 *  FAKE ENGINE — FOR UI DEVELOPMENT AND TESTS ONLY. PROVIDES NO SECURITY.
 * ============================================================================
 * This stands in for @stegovault/core while the real core is written. It does
 * not encrypt anything and does not hide the message: `embed` flips random LSBs
 * by ±1 so the output *looks* like a stego image, and `extract` returns a fixed
 * message for the password "correct horse battery staple" and fails otherwise.
 *
 * Swap it out in src/engine/index.ts (one line).
 */
import type {
  EmbedOptions,
  EmbedResult,
  Engine,
  PasswordStrength,
  Payload,
  RgbaImage,
  Risk,
  StegoErrorCode,
} from './types';

export const IS_STUB = true;

export const STUB_PASSWORD = 'correct horse battery staple';
export const STUB_MESSAGE = 'Meet at the old mill at six. Bring the blue notebook.';

export class StegoError extends Error {
  readonly code: StegoErrorCode;
  constructor(code: StegoErrorCode) {
    super(code);
    this.name = 'StegoError';
    this.code = code;
  }
}

const MAX_PIXELS = 50_000_000;
const HEADER_OVERHEAD = 60; // stand-in for salt + nonce + tag + header
const enc = new TextEncoder();

export function validateDimensions(w: number, h: number): void {
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 16 || h < 16) {
    throw new StegoError('IMAGE_TOO_SMALL');
  }
  if (w * h > MAX_PIXELS) throw new StegoError('IMAGE_TOO_LARGE');
}

export function decodePng(bytes: Uint8Array): RgbaImage {
  void bytes;
  // The stub has no PNG decoder; the extension falls back to the browser's decoder.
  throw new StegoError('UNSUPPORTED_FORMAT');
}

// ---- minimal PNG writer (stored deflate blocks; valid but uncompressed) ----
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(parts: Uint8Array[]): number {
  let c = 0xffffffff;
  for (const p of parts)
    for (let i = 0; i < p.length; i++) c = (CRC_TABLE[(c ^ (p[i] ?? 0)) & 0xff] ?? 0) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function u32(n: number): Uint8Array {
  return new Uint8Array([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
}

function chunk(type: string, data: Uint8Array): Uint8Array[] {
  const t = enc.encode(type);
  return [u32(data.length), t, data, u32(crc32([t, data]))];
}

function zlibStored(raw: Uint8Array): Uint8Array {
  const blocks = Math.max(1, Math.ceil(raw.length / 65535));
  const out = new Uint8Array(2 + raw.length + blocks * 5 + 4);
  out[0] = 0x78;
  out[1] = 0x01;
  let o = 2;
  for (let b = 0; b < blocks; b++) {
    const start = b * 65535;
    const len = Math.min(65535, raw.length - start);
    out[o++] = b === blocks - 1 ? 1 : 0;
    out[o++] = len & 255;
    out[o++] = len >>> 8;
    out[o++] = ~len & 255;
    out[o++] = (~len >>> 8) & 255;
    out.set(raw.subarray(start, start + len), o);
    o += len;
  }
  let a = 1;
  let bsum = 0;
  for (let i = 0; i < raw.length; i++) {
    a = (a + (raw[i] ?? 0)) % 65521;
    bsum = (bsum + a) % 65521;
  }
  out.set(u32(((bsum << 16) | a) >>> 0), o);
  return out;
}

export function encodePng(img: RgbaImage): Uint8Array {
  const { width: w, height: h, data } = img;
  const raw = new Uint8Array(h * (1 + 4 * w));
  for (let y = 0; y < h; y++) {
    raw[y * (1 + 4 * w)] = 0;
    raw.set(data.subarray(y * 4 * w, (y + 1) * 4 * w), y * (1 + 4 * w) + 1);
  }
  const ihdr = new Uint8Array(13);
  ihdr.set(u32(w), 0);
  ihdr.set(u32(h), 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const parts = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    ...chunk('IHDR', ihdr),
    ...chunk('IDAT', zlibStored(raw)),
    ...chunk('IEND', new Uint8Array(0)),
  ];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

// ---- estimates ----
export function capacity(width: number, height: number, deniable = false): number {
  const slots = deniable ? Math.floor((3 * width * height) / 2) : 3 * width * height;
  return Math.max(0, Math.floor((slots - 128) / 8) - HEADER_OVERHEAD);
}

export async function payloadSize(
  payload: Payload,
  compress: 'auto' | 'never' = 'auto',
): Promise<number> {
  void compress; // the stub never compresses
  if (payload.kind === 'text') return 1 + enc.encode(payload.text).length;
  return (
    1 +
    2 +
    enc.encode(payload.name).length +
    1 +
    enc.encode(payload.mime).length +
    payload.bytes.length
  );
}

export function estimatePsnr(width: number, height: number, payloadBytes: number): number {
  const changes = ((payloadBytes + HEADER_OVERHEAD) * 8 + 128) / 2;
  const mse = changes / (3 * width * height);
  if (mse <= 0) return Infinity;
  return 10 * Math.log10((255 * 255) / mse);
}

export function riskLevel(fill: number): Risk {
  if (fill < 0.1)
    return {
      level: 'low',
      advice: 'Fill is under 10%. Statistical tests are unlikely to flag it.',
    };
  if (fill < 0.3)
    return {
      level: 'moderate',
      advice: 'Keep fill under 10% for better stealth. Use a larger image or a shorter message.',
    };
  return {
    level: 'high',
    advice: 'Over 30% of the image is carrying data. Steganalysis tools will likely notice.',
  };
}

const COMMON = new Set([
  'password',
  'password1',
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
  'abc123',
  'secret',
]);

export function passwordStrength(pw: string): PasswordStrength {
  if (pw.length === 0) return { score: 0, blocked: true, feedback: 'Enter a password.' };
  if (COMMON.has(pw.toLowerCase()))
    return { score: 0, blocked: true, feedback: 'This is one of the most common passwords.' };
  let classes = 0;
  if (/[a-z]/.test(pw)) classes++;
  if (/[A-Z]/.test(pw)) classes++;
  if (/[0-9]/.test(pw)) classes++;
  if (/[^A-Za-z0-9]/.test(pw)) classes++;
  const words = pw.trim().split(/\s+/).length;
  let score = 0;
  if (pw.length >= 8) score = 1;
  if (pw.length >= 10 && classes >= 2) score = 2;
  if (pw.length >= 14 || (words >= 3 && pw.length >= 12)) score = 3;
  if (pw.length >= 20 && (classes >= 2 || words >= 4)) score = 4;
  const clamped = Math.min(4, score) as PasswordStrength['score'];
  const feedback =
    clamped < 2
      ? 'Too easy to guess. Try four or more unrelated words.'
      : clamped < 3
        ? 'Acceptable. A longer passphrase would be stronger.'
        : 'Long passphrases like this are hard to guess.';
  return { score: clamped, blocked: clamped < 2, feedback };
}

// ---- fake embed / extract ----
function randomIndex(n: number): number {
  const b = new Uint32Array(1);
  crypto.getRandomValues(b);
  return (b[0] ?? 0) % n;
}

export async function embed(cover: RgbaImage, opts: EmbedOptions): Promise<EmbedResult> {
  validateDimensions(cover.width, cover.height);
  if (passwordStrength(opts.password).blocked) throw new StegoError('WEAK_PASSWORD');
  if (opts.decoy && opts.decoy.password === opts.password) throw new StegoError('SAME_PASSWORD');
  const size = await payloadSize(opts.payload, opts.compress);
  const cap = capacity(cover.width, cover.height, Boolean(opts.decoy));
  if (size > cap) throw new StegoError('TOO_LARGE');
  opts.onProgress?.(0.5, 'kdf');
  const data = new Uint8ClampedArray(cover.data);
  const bitsWritten = (size + HEADER_OVERHEAD) * 8 + 128;
  const slots = 3 * cover.width * cover.height;
  let changed = 0;
  for (let i = 0; i < bitsWritten / 2; i++) {
    const s = randomIndex(slots);
    const off = 4 * Math.floor(s / 3) + (s % 3);
    const v = data[off] ?? 0;
    data[off] = v === 255 ? 254 : v === 0 ? 1 : v + (randomIndex(2) ? 1 : -1);
    changed++;
  }
  opts.onProgress?.(1, 'embed');
  const image = { width: cover.width, height: cover.height, data };
  let se = 0;
  for (let i = 0; i < data.length; i++) {
    if ((i & 3) === 3) continue;
    const d = (data[i] ?? 0) - (cover.data[i] ?? 0);
    se += d * d;
  }
  const mse = se / slots;
  return {
    image,
    changedSlots: changed,
    bitsWritten,
    psnr: mse === 0 ? Infinity : 10 * Math.log10((255 * 255) / mse),
    fill: bitsWritten / slots,
  };
}

export async function extract(
  img: RgbaImage,
  password: string,
  opts?: { onProgress?: (f: number, stage: 'kdf' | 'extract') => void },
): Promise<Payload> {
  validateDimensions(img.width, img.height);
  opts?.onProgress?.(1, 'kdf');
  if (password !== STUB_PASSWORD) throw new StegoError('NO_MESSAGE');
  return { kind: 'text', text: STUB_MESSAGE };
}

/** Compile-time check that the stub satisfies the engine contract. */
export const stubEngine: Engine = {
  decodePng,
  encodePng,
  validateDimensions,
  embed,
  extract,
  capacity,
  payloadSize,
  estimatePsnr,
  riskLevel,
  passwordStrength,
};
