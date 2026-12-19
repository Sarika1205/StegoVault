/** Payload container (FORMAT.md §5.5). */
import { deflateSync, Inflate } from 'fflate';
import { StegoError } from './errors.js';

export type Payload =
  | { kind: 'text'; text: string }
  | { kind: 'file'; name: string; mime: string; bytes: Uint8Array };

export type CompressMode = 'auto' | 'never';

export const KIND_TEXT = 0x01;
export const KIND_FILE = 0x02;
export const FLAG_DEFLATE = 0x01;
export const MAX_DATA_BYTES = 64 * 1024 * 1024;
export const MAX_NAME_BYTES = 255;
export const MAX_MIME_BYTES = 127;

const utf8 = new TextEncoder();
const utf8Strict = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function bad(msg: string): StegoError {
  return new StegoError('BAD_INPUT', msg);
}

function isAscii(b: Uint8Array): boolean {
  for (let i = 0; i < b.length; i++) if ((b[i] ?? 0) > 0x7f) return false;
  return true;
}

/** Serialise a payload. Text is UTF-8 encoded as is (no normalisation). */
export function encodePayload(payload: Payload, compress: CompressMode = 'auto'): Uint8Array {
  let data: Uint8Array;
  let meta = new Uint8Array(0);
  let kind: number;
  if (payload.kind === 'text') {
    if (typeof payload.text !== 'string') throw bad('Text payload must be a string.');
    kind = KIND_TEXT;
    data = utf8.encode(payload.text);
  } else if (payload.kind === 'file') {
    if (!(payload.bytes instanceof Uint8Array)) throw bad('File payload must be bytes.');
    kind = KIND_FILE;
    data = payload.bytes;
    const name = utf8.encode(payload.name);
    const mime = utf8.encode(payload.mime);
    if (name.length > MAX_NAME_BYTES) throw bad('File name is longer than 255 bytes.');
    if (mime.length > MAX_MIME_BYTES || !isAscii(mime)) throw bad('Invalid MIME type.');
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
  const out = new Uint8Array(6 + meta.length + body.length);
  out[0] = kind;
  out[1] = flags;
  new DataView(out.buffer).setUint32(2, data.length);
  out.set(meta, 6);
  out.set(body, 6 + meta.length);
  return out;
}

/** Inflate raw deflate with a hard output cap; rejects if output length ≠ expected. */
export function inflateCapped(input: Uint8Array, expected: number): Uint8Array {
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

/** Parse a payload container; throws StegoError('BAD_INPUT') on any malformation. */
export function decodePayload(bytes: Uint8Array): Payload {
  if (!(bytes instanceof Uint8Array) || bytes.length < 6) throw bad('Payload too short.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const kind = bytes[0];
  const flags = bytes[1] ?? 0;
  const origLen = view.getUint32(2);
  if (kind !== KIND_TEXT && kind !== KIND_FILE) throw bad('Unknown payload kind.');
  if ((flags & ~FLAG_DEFLATE) !== 0) throw bad('Unknown payload flags.');
  if (origLen > MAX_DATA_BYTES) throw bad('Declared length too large.');
  let off = 6;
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
      if (!isAscii(mimeBytes)) throw bad('MIME type is not ASCII.');
      mime = utf8Strict.decode(mimeBytes);
      off += mimeLen;
    }
    const raw = bytes.subarray(off);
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
