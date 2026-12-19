/**
 * File names inside payloads are chosen by the sender and untrusted (FORMAT.md §5.5).
 * Reduce one to a single safe path component for a download.
 */

const RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)$/i;
// C0/C1 controls, DEL, bidi controls and marks, zero-width and BOM, line/paragraph separators.
// eslint-disable-next-line no-control-regex
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/gu;
const WINDOWS_BAD = /[<>:"/\\|?*]/g;
const MAX_BYTES = 255;

export function safeFileName(name: string, fallback = 'file'): string {
  if (typeof name !== 'string') return fallback;
  let n = name.normalize('NFC').replace(UNSAFE, '');
  // Keep only the last path component (both separators).
  const parts = n.split(/[/\\]/);
  n = parts[parts.length - 1] ?? '';
  n = n.replace(WINDOWS_BAD, '_');
  // Windows strips trailing dots/spaces; leading dots make hidden files.
  n = n.replace(/^[\s.]+/, '').replace(/[\s.]+$/, '');
  if (n.length === 0) return fallback;
  const stem = n.split('.')[0] ?? '';
  if (RESERVED.test(stem.trim())) n = `_${n}`;
  // Truncate to 255 UTF-8 bytes without splitting a code point, keeping the extension.
  const enc = new TextEncoder();
  if (enc.encode(n).length > MAX_BYTES) {
    const dot = n.lastIndexOf('.');
    const ext = dot > 0 && n.length - dot <= 16 ? n.slice(dot) : '';
    let base = ext ? n.slice(0, dot) : n;
    const budget = MAX_BYTES - enc.encode(ext).length;
    const chars = [...base];
    while (enc.encode(chars.join('')).length > budget) chars.pop();
    base = chars.join('');
    n = base + ext;
  }
  return n.length > 0 ? n : fallback;
}
