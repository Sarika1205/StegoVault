/* eslint-disable @typescript-eslint/no-non-null-assertion -- hot loops index within checked bounds */
/** Stealth format v2: embed / extract (FORMAT.md §5–§8). */
import {
  bodyAad,
  gcmOpen,
  gcmSeal,
  headerAad,
  importGcmKey,
  NONCE_BODY,
  NONCE_HEADER,
} from './aead.js';
import { StegoError } from './errors.js';
import type { RgbaImage } from './image.js';
import { deriveLaneKeys, deriveMaster, passwordBytes, wipe, wipeLaneKeys } from './kdf.js';
import {
  HEADER_BITS,
  HEADER_PLAIN_BYTES,
  laneCapacity,
  LANES,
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
import {
  decodePayload,
  encodePayload,
  paddedLength,
  padPayload,
  type CompressMode,
  type Payload,
} from './payload.js';
import { keystreamBits } from './prng.js';

export const VERSION = 0x02;
export const MODE_STEALTH = 0x01;

export type EmbedStage = 'kdf' | 'encrypt' | 'embed';
export type ExtractStage = 'kdf' | 'extract';

export interface EmbedOptions {
  password: string;
  payload: Payload;
  /** Deniable mode: a second message under a different password in the other lane. */
  decoy?: { password: string; payload: Payload };
  compress?: CompressMode;
  /** 16 bytes. Vectors only — never wire to UI, CLI, URL, worker or extension messages. */
  unsafeFixedSaltForTests?: Uint8Array;
  /** 32 bytes. Vectors only: the chaff lane's master key (single-message mode). */
  unsafeChaffMasterForTests?: Uint8Array;
  /** Vectors only: the chaff payload bytes (length = the real padded payload length). */
  unsafeChaffPayloadForTests?: Uint8Array;
  /** Tests only; default uniformly random. */
  laneForReal?: 1 | 2;
  /** Optional lower pixel limit (e.g. 25 MP in browsers). */
  maxPixels?: number;
  onProgress?: (fraction: number, stage: EmbedStage) => void;
}

export interface EmbedResult {
  image: RgbaImage;
  changedSlots: number;
  /** Salt bits + header/body bits of both lanes (chaff included). */
  bitsWritten: number;
  psnr: number;
  /** bitsWritten / (3·W·H). */
  fill: number;
}

/**
 * One lane at the container level: exact (padded) payload bytes into a given lane, keyed
 * either by a password (scrypt) or, for chaff, directly by a 32-byte master.
 */
export type RawMessage =
  | { lane: Lane; payload: Uint8Array; password: string; master?: undefined }
  | { lane: Lane; payload: Uint8Array; master: Uint8Array; password?: undefined };

export interface ExtractOptions {
  maxPixels?: number;
  onProgress?: (fraction: number, stage: ExtractStage) => void;
}

export function checkImage(img: RgbaImage, maxPixels?: number): void {
  if (img === null || typeof img !== 'object') throw new StegoError('BAD_INPUT', 'No image.');
  validateDimensions(img.width, img.height, maxPixels);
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
 * Below this many bits the slots are visited in order; above it they are first grouped by
 * image region (a counting sort on slot >> REGION_SHIFT, in chunks of SORT_CHUNK bits), so
 * the random accesses into the image become region-local sweeps. Results are identical:
 * slots of one call are distinct, so the visiting order does not matter.
 */
const DIRECT_MAX = 1 << 16;
const SORT_CHUNK = 1 << 21;
const REGION_SHIFT = 14;

/** Bucket boundaries for slots[c0 … c1): counts[b] = start of region b (length ≥ nb + 1). */
function regionCounts(slots: Uint32Array, c0: number, c1: number, counts: Int32Array): void {
  counts.fill(0);
  for (let t = c0; t < c1; t++) counts[(slots[t]! >>> REGION_SHIFT) + 1]!++;
  for (let r = 1; r < counts.length; r++) counts[r]! += counts[r - 1]!;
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
  if (count <= DIRECT_MAX) {
    let changed = 0;
    for (let t = 0; t < count; t++) {
      const sh = 7 - (t & 7);
      changed += lsbMatch(
        data,
        slots[t]!,
        (bits[t >>> 3]! >>> sh) & 1,
        (dirs[t >>> 3]! >>> sh) & 1,
      );
    }
    return changed;
  }
  // Records: slot << 2 | bit << 1 | dir (slots < 3 · 50 MP < 2^28).
  const counts = new Int32Array((((data.length >>> 2) * 3) >>> REGION_SHIFT) + 2);
  const rec = new Uint32Array(Math.min(count, SORT_CHUNK));
  let changed = 0;
  for (let c0 = 0; c0 < count; c0 += SORT_CHUNK) {
    const c1 = Math.min(count, c0 + SORT_CHUNK);
    regionCounts(slots, c0, c1, counts);
    for (let t = c0; t < c1; t++) {
      const s = slots[t]!;
      const sh = 7 - (t & 7);
      const r = (s << 2) | (((bits[t >>> 3]! >>> sh) & 1) << 1) | ((dirs[t >>> 3]! >>> sh) & 1);
      rec[counts[s >>> REGION_SHIFT]!++] = r;
    }
    const n = c1 - c0;
    for (let k = 0; k < n; k++) {
      const r = rec[k]!;
      changed += lsbMatch(data, r >>> 2, (r >>> 1) & 1, r & 1);
    }
  }
  return changed;
}

/** LSB-match one slot to bit `b` (`dir` 1 = +1, 0 = −1 unless clamped); returns 1 if changed. */
function lsbMatch(data: Uint8ClampedArray, s: number, b: number, dir: number): number {
  const q = (s / 3) | 0;
  const off = 4 * q + (s - 3 * q);
  const v = data[off]!;
  // Branch-free on the (random) "already matches" test; the clamp cases are rare.
  const diff = (v ^ b) & 1;
  data[off] = v + diff * (v === 0 ? 1 : v === 255 ? -1 : 2 * dir - 1);
  return diff;
}

/** Read the LSBs at `slots` into packed MSB-first bytes. */
function readBits(data: Uint8ClampedArray | Uint8Array, slots: Uint32Array): Uint8Array {
  const count = slots.length;
  const out = new Uint8Array(Math.ceil(count / 8));
  if (count <= DIRECT_MAX) {
    for (let t = 0; t < count; t++) {
      const s = slots[t]!;
      const q = (s / 3) | 0;
      if (data[4 * q + (s - 3 * q)]! & 1) out[t >>> 3]! |= 0x80 >>> (t & 7);
    }
    return out;
  }
  const counts = new Int32Array((((data.length >>> 2) * 3) >>> REGION_SHIFT) + 2);
  const recS = new Uint32Array(Math.min(count, SORT_CHUNK));
  const recT = new Uint32Array(recS.length);
  for (let c0 = 0; c0 < count; c0 += SORT_CHUNK) {
    const c1 = Math.min(count, c0 + SORT_CHUNK);
    regionCounts(slots, c0, c1, counts);
    for (let t = c0; t < c1; t++) {
      const s = slots[t]!;
      const k = counts[s >>> REGION_SHIFT]!++;
      recS[k] = s;
      recT[k] = t;
    }
    const n = c1 - c0;
    for (let k = 0; k < n; k++) {
      const s = recS[k]!;
      const q = (s / 3) | 0;
      const t = recT[k]!;
      out[t >>> 3]! |= (data[4 * q + (s - 3 * q)]! & 1) << (7 - (t & 7));
    }
  }
  return out;
}

export function measurePsnr(changedSlots: number, w: number, h: number): number {
  if (changedSlots === 0) return Infinity;
  const mse = changedSlots / (3 * w * h);
  return 10 * Math.log10((255 * 255) / mse);
}

/** Passwords are compared as UTF-8(NFC(password)) bytes (FORMAT.md §5.2). */
export function samePassword(a: string, b: string): boolean {
  const x = passwordBytes(a);
  const y = passwordBytes(b);
  try {
    if (x.length !== y.length) return false;
    let diff = 0;
    for (let i = 0; i < x.length; i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
    return diff === 0;
  } finally {
    wipe(x, y);
  }
}

/**
 * Embed exact (already padded) payload container bytes into lanes 1 and 2. Used by `embed`
 * and by the interop vectors. Exactly one message per lane.
 */
export async function embedRaw(
  cover: RgbaImage,
  messages: RawMessage[],
  salt: Uint8Array,
  onProgress?: (fraction: number, stage: EmbedStage) => void,
  maxPixels?: number,
): Promise<EmbedResult> {
  checkImage(cover, maxPixels);
  const { width: w, height: h } = cover;
  if (!(salt instanceof Uint8Array) || salt.length !== SALT_BYTES) {
    throw new StegoError('BAD_INPUT', 'Salt must be 16 bytes.');
  }
  const lanes = messages.map((m) => m.lane).sort();
  if (lanes.length !== 2 || lanes[0] !== 1 || lanes[1] !== 2) {
    throw new StegoError('BAD_INPUT', 'Write exactly one message into each of lanes 1 and 2.');
  }
  for (const m of messages) {
    if (m.password !== undefined)
      passwordBytes(m.password).fill(0); // validate early
    else if (!(m.master instanceof Uint8Array) || m.master.length !== 32) {
      throw new StegoError('BAD_INPUT', 'Chaff master must be 32 bytes.');
    }
  }
  const [m0, m1] = messages as [RawMessage, RawMessage];
  if (
    m0.password !== undefined &&
    m1.password !== undefined &&
    samePassword(m0.password, m1.password)
  ) {
    throw new StegoError('SAME_PASSWORD');
  }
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

  messages = [...messages].sort((a, b) => a.lane - b.lane); // write order: salt, lane 1, lane 2
  const nKdf = messages.filter((m) => m.password !== undefined).length;
  let kdfDone = 0;
  for (let k = 0; k < messages.length; k++) {
    const m = messages[k] as RawMessage;
    let master: Uint8Array;
    if (m.password !== undefined) {
      const base = kdfDone;
      master = await deriveMaster(m.password, salt, (f) => onProgress?.((base + f) / nKdf, 'kdf'));
      kdfDone++;
    } else {
      master = m.master.slice();
    }
    const keys = deriveLaneKeys(master, m.lane);
    wipe(master);
    try {
      onProgress?.(k / 2, 'encrypt');
      const header = buildHeader(m.lane, m.payload.length + TAG_BYTES);
      const gk = await importGcmKey(keys.kEnc);
      const hdrCt = await gcmSeal(gk, NONCE_HEADER, headerAad(salt), header);
      const bodyCt = await gcmSeal(gk, NONCE_BODY, bodyAad(salt, header), m.payload);
      const stream = new Uint8Array(hdrCt.length + bodyCt.length);
      stream.set(hdrCt, 0);
      stream.set(bodyCt, hdrCt.length);
      const nBits = stream.length * 8;
      onProgress?.(k / 2, 'embed');
      const order = await SlotOrder.create(keys.kPerm, w, h, m.lane, sPub);
      const slots = await order.next(nBits);
      const dirs = await keystreamBits(keys.kPm, nBits);
      changed += writeBits(data, slots, stream, dirs, nBits);
      bitsWritten += nBits;
      onProgress?.((k + 1) / 2, 'embed');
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
  const out = new Uint8Array(n);
  // getRandomValues is limited to 65536 bytes per call.
  for (let o = 0; o < n; o += 65536) {
    globalThis.crypto.getRandomValues(out.subarray(o, Math.min(n, o + 65536)));
  }
  return out;
}

/**
 * Encode the payload(s), pad (§5.5) and embed into both lanes: real + chaff, or real +
 * decoy in deniable mode.
 */
export async function embed(cover: RgbaImage, opts: EmbedOptions): Promise<EmbedResult> {
  checkImage(cover, opts.maxPixels);
  const { width: w, height: h } = cover;
  const cap = laneCapacity(w, h, 2);
  const compress = opts.compress ?? 'auto';
  const salt = opts.unsafeFixedSaltForTests ?? randomBytes(SALT_BYTES);
  passwordBytes(opts.password).fill(0);
  if (opts.decoy) {
    passwordBytes(opts.decoy.password).fill(0);
    if (samePassword(opts.password, opts.decoy.password)) throw new StegoError('SAME_PASSWORD');
  }
  const real = encodePayload(opts.payload, compress);
  if (real.length > cap) throw new StegoError('TOO_LARGE');
  const realLane: Lane = opts.laneForReal ?? (((randomBytes(1)[0] ?? 0) & 1) === 0 ? 1 : 2);
  const otherLane: Lane = realLane === 1 ? 2 : 1;

  if (opts.decoy) {
    const decoy = encodePayload(opts.decoy.payload, compress);
    if (decoy.length > cap) throw new StegoError('TOO_LARGE');
    const len = Math.max(paddedLength(real.length, cap), paddedLength(decoy.length, cap));
    return embedRaw(
      cover,
      [
        { password: opts.password, lane: realLane, payload: padPayload(real, len) },
        { password: opts.decoy.password, lane: otherLane, payload: padPayload(decoy, len) },
      ],
      salt,
      opts.onProgress,
      opts.maxPixels,
    );
  }

  const len = paddedLength(real.length, cap);
  const chaffMaster = opts.unsafeChaffMasterForTests ?? randomBytes(32);
  const chaffPayload = opts.unsafeChaffPayloadForTests ?? randomBytes(len);
  if (chaffPayload.length !== len) {
    throw new StegoError('BAD_INPUT', 'Chaff payload must have the padded payload length.');
  }
  try {
    return await embedRaw(
      cover,
      [
        { password: opts.password, lane: realLane, payload: padPayload(real, len) },
        { master: chaffMaster, lane: otherLane, payload: chaffPayload },
      ],
      salt,
      opts.onProgress,
      opts.maxPixels,
    );
  } finally {
    if (!opts.unsafeChaffMasterForTests) wipe(chaffMaster);
  }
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
  checkImage(img, opts?.maxPixels);
  const { width: w, height: h } = img;
  const salt = await readSalt(img);
  const master = await deriveMaster(password, salt, (f) => opts?.onProgress?.(f, 'kdf'));
  const sPub = await publicSlots(w, h);
  try {
    for (const lane of LANES) {
      // Skip a lane whose capacity_bytes(L) is negative (it cannot hold a header).
      if (Math.floor((laneSlots(w, h, lane) - SALT_BITS) / 8) - HEADER_BITS / 8 - TAG_BYTES < 0)
        continue;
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
export async function extract(
  img: RgbaImage,
  password: string,
  opts?: ExtractOptions,
): Promise<Payload> {
  const { payload } = await extractRaw(img, password, opts);
  try {
    return decodePayload(payload);
  } catch {
    throw new StegoError('NO_MESSAGE');
  } finally {
    payload.fill(0);
  }
}
