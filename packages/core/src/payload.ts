/** Payload container (FORMAT.md §5.5, revision 2: stored length + zero padding). */
import { deflateSync, Inflate } from 'fflate';
import { StegoError } from './errors.js';

export type Payload =
  { kind: 'text'; text: string } | { kind: 'file'; name: string; mime: string; bytes: Uint8Array };

export type CompressMode = 'auto' | 'never';

export const KIND_TEXT = 0x01;
export const KIND_FILE = 0x02;
export const FLAG_DEFLATE = 0x01;
export const MAX_DATA_BYTES = 64 * 1024 * 1024;
export const MAX_NAME_BYTES = 255;
export const MAX_MIME_BYTES = 127;
export const FIXED_BYTES = 10;
export const PAD_BLOCK = 256;

/** pad(u) = max(256, ceil(u/256)·256), capped at `cap` (u itself must be ≤ cap). */
export function paddedLength(u: number, cap: number): number {
  const p = Math.max(PAD_BLOCK, Math.ceil(u / PAD_BLOCK) * PAD_BLOCK);
  return Math.min(p, cap);
}

/** Zero-pad an unpadded container to `length` bytes. */
export function padPayload(unpadded: Uint8Array, length: number): Uint8Array {
  if (length < unpadded.length) throw new StegoError('TOO_LARGE');
  const out = new Uint8Array(length);
  out.set(unpadded, 0);
  return out;
}

const utf8 = new TextEncoder();
const utf8Strict = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function bad(msg: string): StegoError {
  return new StegoError('BAD_INPUT', msg);
}

/** Printable ASCII 0x20–0x7E only. */
function isPrintableAscii(b: Uint8Array): boolean {
  for (let i = 0; i < b.length; i++) {
    const c = b[i] ?? 0;
    if (c < 0x20 || c > 0x7e) return false;
  }
  return true;
}

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** True if the string has no lone surrogates (i.e. encodes to UTF-8 without replacement). */
export function isWellFormed(s: string): boolean {
  return !LONE_SURROGATE.test(s);
}

/** Serialise a payload *without* padding. Text is UTF-8 encoded as is (no normalisation). */
export function encodePayload(payload: Payload, compress: CompressMode = 'auto'): Uint8Array {
  let data: Uint8Array;
  let meta = new Uint8Array(0);
  let kind: number;
  if (payload.kind === 'text') {
    if (typeof payload.text !== 'string' || !isWellFormed(payload.text)) {
      throw bad('Text payload must be well-formed Unicode text.');
    }
    kind = KIND_TEXT;
    data = utf8.encode(payload.text);
  } else if (payload.kind === 'file') {
    if (!(payload.bytes instanceof Uint8Array)) throw bad('File payload must be bytes.');
    kind = KIND_FILE;
    data = payload.bytes;
    if (typeof payload.name !== 'string' || !isWellFormed(payload.name))
      throw bad('Invalid file name.');
    if (typeof payload.mime !== 'string') throw bad('Invalid MIME type.');
    const name = utf8.encode(payload.name);
    const mime = utf8.encode(payload.mime);
    if (name.length > MAX_NAME_BYTES) throw bad('File name is longer than 255 bytes.');
    if (mime.length > MAX_MIME_BYTES || !isPrintableAscii(mime)) throw bad('Invalid MIME type.');
    meta = new Uint8Array(4 + name.length + mime.length);
    const mv = new DataView(meta.buffer);
    mv.setUint16(0, name.length);
    meta.set(name, 2);
    mv.setUint16(2 + name.length, mime.length);
    meta.set(mime, 4 + name.length);
  } else {
    throw bad('Unknown payload kind.');
  }
  if (data.length > MAX_DATA_BYTES) throw new StegoError('TOO_LARGE');

  let flags = 0;
  let body = data;
  if (compress === 'auto' && data.length > 0) {
    const z = deflateSync(data, { level: 9 });
    if (z.length < data.length) {
      flags = FLAG_DEFLATE;
      body = z;
    }
  }
  const out = new Uint8Array(FIXED_BYTES + meta.length + body.length);
  out[0] = kind;
  out[1] = flags;
  const dv = new DataView(out.buffer);
  dv.setUint32(2, data.length);
  dv.setUint32(6, body.length);
  out.set(meta, FIXED_BYTES);
  out.set(body, FIXED_BYTES + meta.length);
  return out;
}

/**
 * Inflate raw deflate with a hard output cap (expected + 1); rejects if the output length ≠
 * expected or if the deflate stream does not end exactly at the last input byte.
 */
export function inflateCapped(input: Uint8Array, expected: number): Uint8Array {
  const out = inflateRaw(input, expected);
  // Leftover input check: a stream ending exactly at the last byte cannot be decoded without
  // that byte (its final block's last bits live there), so a one-byte-shorter input must fail.
  let shorterOk = true;
  try {
    inflateRaw(input.subarray(0, input.length - 1), expected);
  } catch {
    shorterOk = false;
  }
  if (shorterOk) throw bad('Trailing data after the deflate stream.');
  return out;
}

function inflateRaw(input: Uint8Array, expected: number): Uint8Array {
  const out = new Uint8Array(expected);
  let written = 0;
  let ended = false;
  const inf = new Inflate((chunk, final) => {
    if (written + chunk.length > expected) throw bad('Inflated data exceeds declared length.');
    out.set(chunk, written);
    written += chunk.length;
    if (final) ended = true;
  });
  const STEP = 1024; // ≤ ~1 MiB output per push even for a maximal-ratio stream
  try {
    if (input.length === 0) throw bad('Empty deflate stream.');
    for (let off = 0; off < input.length; off += STEP) {
      const end = Math.min(input.length, off + STEP);
      inf.push(input.subarray(off, end), end === input.length);
    }
  } catch (e) {
    if (e instanceof StegoError) throw e;
    throw bad('Corrupt deflate stream.');
  }
  if (!ended || written !== expected) throw bad('Inflated length does not match.');
  return out;
}

/** Parse a (padded) payload container; throws StegoError('BAD_INPUT') on any malformation. */
export function decodePayload(bytes: Uint8Array): Payload {
  if (!(bytes instanceof Uint8Array) || bytes.length < FIXED_BYTES) throw bad('Payload too short.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const kind = bytes[0];
  const flags = bytes[1] ?? 0;
  const origLen = view.getUint32(2);
  const storedLen = view.getUint32(6);
  if (kind !== KIND_TEXT && kind !== KIND_FILE) throw bad('Unknown payload kind.');
  if ((flags & ~FLAG_DEFLATE) !== 0) throw bad('Unknown payload flags.');
  if (origLen > MAX_DATA_BYTES) throw bad('Declared length too large.');
  if (storedLen > bytes.length) throw bad('Stored length too large.');
  let off = FIXED_BYTES;
  let name = '';
  let mime = '';
  try {
    if (kind === KIND_FILE) {
      if (off + 2 > bytes.length) throw bad('Truncated name.');
      const nameLen = view.getUint16(off);
      off += 2;
      if (nameLen > MAX_NAME_BYTES || off + nameLen > bytes.length) throw bad('Bad name length.');
      name = utf8Strict.decode(bytes.subarray(off, off + nameLen));
      off += nameLen;
      if (off + 2 > bytes.length) throw bad('Truncated MIME type.');
      const mimeLen = view.getUint16(off);
      off += 2;
      if (mimeLen > MAX_MIME_BYTES || off + mimeLen > bytes.length) throw bad('Bad MIME length.');
      const mimeBytes = bytes.subarray(off, off + mimeLen);
      if (!isPrintableAscii(mimeBytes)) throw bad('MIME type is not printable ASCII.');
      mime = utf8Strict.decode(mimeBytes);
      off += mimeLen;
    }
    if (off + storedLen > bytes.length) throw bad('Stored length exceeds payload.');
    const raw = bytes.subarray(off, off + storedLen);
    for (let i = off + storedLen; i < bytes.length; i++) {
      if (bytes[i] !== 0) throw bad('Non-zero padding.');
    }
    let data: Uint8Array;
    if (flags & FLAG_DEFLATE) {
      data = inflateCapped(raw, origLen);
    } else {
      if (raw.length !== origLen) throw bad('Data length does not match.');
      data = raw.slice();
    }
    if (kind === KIND_TEXT) return { kind: 'text', text: utf8Strict.decode(data) };
    return { kind: 'file', name, mime, bytes: data };
  } catch (e) {
    if (e instanceof StegoError) throw e;
    throw bad('Malformed payload.');
  }
}
