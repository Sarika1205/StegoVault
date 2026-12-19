import { MARK_MAX_ID_BYTES } from '../engine/types';

export type IdMode = 'text' | 'hex';

export type ParsedId =
  | { ok: true; bytes: Uint8Array; count: number }
  | { ok: false; reason: 'empty' | 'tooLong' | 'badHex'; count: number };

const enc = new TextEncoder();

/** Watermark ID from the form: UTF-8 text (NFC) or hex pairs, 1..8 bytes. */
export function parseMarkId(value: string, mode: IdMode): ParsedId {
  if (mode === 'text') {
    const bytes = enc.encode(value.normalize('NFC'));
    if (bytes.length === 0) return { ok: false, reason: 'empty', count: 0 };
    if (bytes.length > MARK_MAX_ID_BYTES)
      return { ok: false, reason: 'tooLong', count: bytes.length };
    return { ok: true, bytes, count: bytes.length };
  }
  const clean = value.replace(/[\s:]/g, '');
  const count = Math.ceil(clean.length / 2);
  if (clean.length === 0) return { ok: false, reason: 'empty', count: 0 };
  if (!/^[0-9a-f]*$/i.test(clean) || clean.length % 2)
    return { ok: false, reason: 'badHex', count };
  if (count > MARK_MAX_ID_BYTES) return { ok: false, reason: 'tooLong', count };
  const bytes = new Uint8Array(count);
  for (let i = 0; i < count; i++) bytes[i] = parseInt(clean.slice(2 * i, 2 * i + 2), 16);
  return { ok: true, bytes, count };
}

export const toHex = (b: Uint8Array) =>
  [...b].map((x) => x.toString(16).padStart(2, '0')).join(' ');

/** The ID as readable text, if it is valid UTF-8 without control characters. */
export function idAsText(b: Uint8Array): string | null {
  try {
    const s = new TextDecoder('utf-8', { fatal: true }).decode(b);
    // eslint-disable-next-line no-control-regex
    return /[\u0000-\u001f\u007f-\u009f]/.test(s) ? null : s;
  } catch {
    return null;
  }
}
