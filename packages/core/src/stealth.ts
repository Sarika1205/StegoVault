/** Stealth format v2: embed / extract (FORMAT.md §5–§8). */
import { bodyAad, gcmOpen, gcmSeal, headerAad, importGcmKey, NONCE_BODY, NONCE_HEADER } from './aead.js';
import { StegoError } from './errors.js';
import type { RgbaImage } from './image.js';
import { deriveLaneKeys, deriveMaster, passwordBytes, wipe, wipeLaneKeys } from './kdf.js';
import {
  HEADER_BITS,
  HEADER_PLAIN_BYTES,
  laneCapacity,
  laneSlots,
  publicPmKey,
  publicSlots,
  SALT_BITS,
  SALT_BYTES,
  SlotOrder,
  TAG_BYTES,
  validateDimensions,
  type Lane,
} from './layout.js';
import { decodePayload, encodePayload, type CompressMode, type Payload } from './payload.js';
import { keystreamBits } from './prng.js';

export const VERSION = 0x02;
export const MODE_STEALTH = 0x01;

export type EmbedStage = 'kdf' | 'encrypt' | 'embed';
export type ExtractStage = 'kdf' | 'extract';

export interface EmbedOptions {
  password: string;
  payload: Payload;
  decoy?: { password: string; payload: Payload };
  compress?: CompressMode;
  /** 16 bytes; TESTS ONLY (vectors). */
  salt?: Uint8Array;
  /** TESTS ONLY; default random. */
  laneForReal?: 1 | 2;
  onProgress?: (fraction: number, stage: EmbedStage) => void;
}

export interface EmbedResult {
  image: RgbaImage;
  changedSlots: number;
  bitsWritten: number;
  psnr: number;
  fill: number;
}

/** One message stream at the container level: exact payload bytes into a given lane. */
export interface RawMessage {
  password: string;
  lane: Lane;
  payload: Uint8Array;
}

export interface ExtractOptions {
  onProgress?: (fraction: number, stage: ExtractStage) => void;
}

export function checkImage(img: RgbaImage): void {
  if (img === null || typeof img !== 'object') throw new StegoError('BAD_INPUT', 'No image.');
  validateDimensions(img.width, img.height);
  const d: unknown = img.data;
  if (!(d instanceof Uint8ClampedArray) && !(d instanceof Uint8Array)) {
    throw new StegoError('BAD_INPUT', 'Image data must be a byte array.');
  }
  if (img.data.length !== 4 * img.width * img.height) {
    throw new StegoError('BAD_INPUT', 'Image data length does not match its dimensions.');
  }
}

export function buildHeader(lane: Lane, bodyLen: number): Uint8Array {
  const h = new Uint8Array(HEADER_PLAIN_BYTES);
  h[0] = 0x53;
  h[1] = 0x56;
  h[2] = VERSION;
  h[3] = lane;
  h[4] = MODE_STEALTH;
  new DataView(h.buffer).setUint32(8, bodyLen);
  return h;
}

/** Returns body_len, or -1 if the header is not valid for this lane/image. */
export function parseHeader(h: Uint8Array, lane: Lane, w: number, hgt: number): number {
  if (h.length !== HEADER_PLAIN_BYTES) return -1;
  if (h[0] !== 0x53 || h[1] !== 0x56 || h[2] !== VERSION || h[3] !== lane) return -1;
  if (h[4] !== MODE_STEALTH) return -1;
  if (h[5] !== 0 || h[6] !== 0 || h[7] !== 0) return -1;
  if (h[12] !== 0 || h[13] !== 0 || h[14] !== 0 || h[15] !== 0) return -1;
  const bodyLen = new DataView(h.buffer, h.byteOffset, 16).getUint32(8);
  if (bodyLen < TAG_BYTES || bodyLen > laneCapacity(w, hgt, lane) + TAG_BYTES) return -1;
  return bodyLen;
}

/**
 * LSB matching of `bits` (packed MSB-first, `count` bits) into `data` along `slots`;
 * direction bits from `dirs` (same indexing). Returns number of values changed.
 */
function writeBits(
  data: Uint8ClampedArray,
  slots: Uint32Array,
  bits: Uint8Array,
  dirs: Uint8Array,
  count: number,
): number {
  let changed = 0;
  for (let t = 0; t < count; t++) {
    const shift = 7 - (t & 7);
    const byteIx = t >>> 3;
    const b = ((bits[byteIx] ?? 0) >>> shift) & 1;
    const s = slots[t] ?? 0;
    const q = (s / 3) | 0;
    const off = 4 * q + (s - 3 * q);
    const v = data[off] ?? 0;
    if ((v & 1) === b) continue;
    let nv: number;
    if (v === 0) nv = 1;
    else if (v === 255) nv = 254;
    else nv = ((dirs[byteIx] ?? 0) >>> shift) & 1 ? v + 1 : v - 1;
    data[off] = nv;
    changed++;
  }
  return changed;
}

/** Read the LSBs at `slots` into packed MSB-first bytes. */
function readBits(data: Uint8ClampedArray | Uint8Array, slots: Uint32Array): Uint8Array {
  const out = new Uint8Array(Math.ceil(slots.length / 8));
  for (let t = 0; t < slots.length; t++) {
    const s = slots[t] ?? 0;
    const q = (s / 3) | 0;
    const bit = (data[4 * q + (s - 3 * q)] ?? 0) & 1;
    if (bit) out[t >>> 3] = (out[t >>> 3] ?? 0) | (0x80 >>> (t & 7));
  }
  return out;
}

export function measurePsnr(changedSlots: number, w: number, h: number): number {
  if (changedSlots === 0) return Infinity;
  const mse = changedSlots / (3 * w * h);
  return 10 * Math.log10((255 * 255) / mse);
}

function samePassword(a: string, b: string): boolean {
  return a.normalize('NFC') === b.normalize('NFC');
}

/**
 * Embed exact payload container bytes (no payload encoding). Used by `embed` and by the
 * interop vectors. `messages` is either one message in lane 0 or two in lanes 1 and 2.
 */
export async function embedRaw(
  cover: RgbaImage,
  messages: RawMessage[],
  salt: Uint8Array,
  onProgress?: (fraction: number, stage: EmbedStage) => void,
): Promise<EmbedResult> {
  checkImage(cover);
  const { width: w, height: h } = cover;
  if (!(salt instanceof Uint8Array) || salt.length !== SALT_BYTES) {
    throw new StegoError('BAD_INPUT', 'Salt must be 16 bytes.');
  }
  const lanes = messages.map((m) => m.lane).sort();
  const valid =
    (lanes.length === 1 && lanes[0] === 0) ||
    (lanes.length === 2 && lanes[0] === 1 && lanes[1] === 2);
  if (!valid) throw new StegoError('BAD_INPUT', 'Use lane 0 alone or lanes 1 and 2 together.');
  for (const m of messages) passwordBytes(m.password).fill(0); // validate early
  const [m0, m1] = messages;
  if (m0 && m1 && samePassword(m0.password, m1.password)) throw new StegoError('SAME_PASSWORD');
  for (const m of messages) {
    if (m.payload.length > laneCapacity(w, h, m.lane)) throw new StegoError('TOO_LARGE');
  }

  const data = new Uint8ClampedArray(cover.data);
  let changed = 0;
  let bitsWritten = 0;

  // Salt into S_pub (§5.1).
  const sPub = await publicSlots(w, h);
  const saltDirs = await keystreamBits(publicPmKey(w, h), SALT_BITS);
  changed += writeBits(data, sPub, salt, saltDirs, SALT_BITS);
  bitsWritten += SALT_BITS;

  const nMsg = messages.length;
  for (let k = 0; k < nMsg; k++) {
    const m = messages[k] as RawMessage;
    const master = await deriveMaster(m.password, salt, (f) => onProgress?.((k + f) / nMsg, 'kdf'));
    const keys = deriveLaneKeys(master, m.lane);
    wipe(master);
    try {
      onProgress?.(k / nMsg, 'encrypt');
      const header = buildHeader(m.lane, m.payload.length + TAG_BYTES);
      const gk = await importGcmKey(keys.kEnc);
      const hdrCt = await gcmSeal(gk, NONCE_HEADER, headerAad(salt), header);
      const bodyCt = await gcmSeal(gk, NONCE_BODY, bodyAad(salt, header), m.payload);
      const stream = new Uint8Array(hdrCt.length + bodyCt.length);
      stream.set(hdrCt, 0);
      stream.set(bodyCt, hdrCt.length);
      const nBits = stream.length * 8;
      onProgress?.(k / nMsg, 'embed');
      const order = await SlotOrder.create(keys.kPerm, w, h, m.lane, sPub);
      const slots = await order.next(nBits);
      const dirs = await keystreamBits(keys.kPm, nBits);
      changed += writeBits(data, slots, stream, dirs, nBits);
      bitsWritten += nBits;
      onProgress?.((k + 1) / nMsg, 'embed');
    } finally {
      wipeLaneKeys(keys);
    }
  }

  return {
    image: { width: w, height: h, data },
    changedSlots: changed,
    bitsWritten,
    psnr: measurePsnr(changed, w, h),
    fill: bitsWritten / (3 * w * h),
  };
}

function randomBytes(n: number): Uint8Array {
  return globalThis.crypto.getRandomValues(new Uint8Array(n));
}

/** Encode payload(s) and embed them (lane 0, or lanes 1 + 2 in deniable mode). */
export async function embed(cover: RgbaImage, opts: EmbedOptions): Promise<EmbedResult> {
  checkImage(cover);
  const compress = opts.compress ?? 'auto';
  const salt = opts.salt ?? randomBytes(SALT_BYTES);
  const real = encodePayload(opts.payload, compress);
  if (!opts.decoy) {
    return embedRaw(cover, [{ password: opts.password, lane: 0, payload: real }], salt, opts.onProgress);
  }
  if (samePassword(opts.password, opts.decoy.password)) throw new StegoError('SAME_PASSWORD');
  const decoy = encodePayload(opts.decoy.payload, compress);
  const realLane: 1 | 2 = opts.laneForReal ?? (((randomBytes(1)[0] ?? 0) & 1) === 0 ? 1 : 2);
  const decoyLane: 1 | 2 = realLane === 1 ? 2 : 1;
  return embedRaw(
    cover,
    [
      { password: opts.password, lane: realLane, payload: real },
      { password: opts.decoy.password, lane: decoyLane, payload: decoy },
    ],
    salt,
    opts.onProgress,
  );
}

/** Read the 16-byte public salt from S_pub. */
export async function readSalt(img: RgbaImage): Promise<Uint8Array> {
  return readBits(img.data, await publicSlots(img.width, img.height));
}

export interface RawExtractResult {
  lane: Lane;
  payload: Uint8Array;
}

/** Find and decrypt the payload container bytes for `password`. Throws NO_MESSAGE. */
export async function extractRaw(
  img: RgbaImage,
  password: string,
  opts?: ExtractOptions,
): Promise<RawExtractResult> {
  checkImage(img);
  const { width: w, height: h } = img;
  const salt = await readSalt(img);
  const master = await deriveMaster(password, salt, (f) => opts?.onProgress?.(f, 'kdf'));
  const sPub = await publicSlots(w, h);
  try {
    for (const lane of [0, 1, 2] as const) {
      if (laneSlots(w, h, lane) - SALT_BITS < HEADER_BITS) continue;
      const keys = deriveLaneKeys(master, lane);
      try {
        const order = await SlotOrder.create(keys.kPerm, w, h, lane, sPub);
        const hdrCt = readBits(img.data, await order.next(HEADER_BITS));
        const gk = await importGcmKey(keys.kEnc);
        const header = await gcmOpen(gk, NONCE_HEADER, headerAad(salt), hdrCt);
        if (header === null) continue;
        const bodyLen = parseHeader(header, lane, w, h);
        if (bodyLen < 0) continue;
        opts?.onProgress?.(0, 'extract');
        const bodyCt = readBits(img.data, await order.next(bodyLen * 8));
        const payload = await gcmOpen(gk, NONCE_BODY, bodyAad(salt, header), bodyCt);
        if (payload === null) continue;
        opts?.onProgress?.(1, 'extract');
        return { lane, payload };
      } finally {
        wipeLaneKeys(keys);
      }
    }
  } finally {
    wipe(master);
  }
  throw new StegoError('NO_MESSAGE');
}

/** Extract and parse the message for `password`. Any failure is StegoError('NO_MESSAGE'). */
export async function extract(img: RgbaImage, password: string, opts?: ExtractOptions): Promise<Payload> {
  const { payload } = await extractRaw(img, password, opts);
  try {
    return decodePayload(payload);
  } catch {
    throw new StegoError('NO_MESSAGE');
  } finally {
    payload.fill(0);
  }
}
