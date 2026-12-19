/** Key derivation (FORMAT.md §4.4). */
import { scryptAsync } from '@noble/hashes/scrypt.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { StegoError } from './errors.js';
import { isWellFormed } from './payload.js';

export const SCRYPT_N = 1 << 17;
export const SCRYPT_R = 8;
export const SCRYPT_P = 1;
export const KEY_LEN = 32;
export const MAX_PASSWORD_BYTES = 1024;

const HKDF_SALT = new Uint8Array(32);
const utf8 = new TextEncoder();

/** UTF-8(NFC(password)); throws BAD_INPUT unless 1 ≤ length ≤ 1024 bytes. Caller wipes. */
export function passwordBytes(password: string): Uint8Array {
  if (typeof password !== 'string' || !isWellFormed(password)) {
    throw new StegoError('BAD_INPUT', 'Password must be well-formed text.');
  }
  const p = utf8.encode(password.normalize('NFC'));
  if (p.length < 1 || p.length > MAX_PASSWORD_BYTES) {
    p.fill(0);
    throw new StegoError('BAD_INPUT', 'Password must be 1 to 1024 bytes long.');
  }
  return p;
}

export function wipe(...arrays: (Uint8Array | null | undefined)[]): void {
  for (const a of arrays) a?.fill(0);
}

/** master = scrypt(P, salt, N=2^17, r=8, p=1, dkLen=32). */
export async function deriveMaster(
  password: string,
  salt: Uint8Array,
  onProgress?: (fraction: number) => void,
): Promise<Uint8Array> {
  if (salt.length !== 16) throw new StegoError('BAD_INPUT', 'Salt must be 16 bytes.');
  const p = passwordBytes(password);
  try {
    return await scryptAsync(p, salt, {
      N: SCRYPT_N,
      r: SCRYPT_R,
      p: SCRYPT_P,
      dkLen: KEY_LEN,
      maxmem: 256 * 1024 * 1024,
      asyncTick: 20,
      ...(onProgress ? { onProgress } : {}),
    });
  } finally {
    p.fill(0);
  }
}

/** HKDF-SHA256(IKM = master, salt = 32 zero bytes, info, L = 32). */
export function hkdfKey(master: Uint8Array, info: Uint8Array): Uint8Array {
  return hkdf(sha256, master, HKDF_SALT, info, KEY_LEN);
}

export function laneInfo(purpose: 'enc' | 'perm' | 'pm', lane: number): Uint8Array {
  const prefix = utf8.encode(`StegoVault/v2/${purpose}/`);
  const info = new Uint8Array(prefix.length + 1);
  info.set(prefix, 0);
  info[prefix.length] = lane;
  return info;
}

export interface LaneKeys {
  kEnc: Uint8Array;
  kPerm: Uint8Array;
  kPm: Uint8Array;
}

export function deriveLaneKeys(master: Uint8Array, lane: number): LaneKeys {
  return {
    kEnc: hkdfKey(master, laneInfo('enc', lane)),
    kPerm: hkdfKey(master, laneInfo('perm', lane)),
    kPm: hkdfKey(master, laneInfo('pm', lane)),
  };
}

export function wipeLaneKeys(k: LaneKeys): void {
  wipe(k.kEnc, k.kPerm, k.kPm);
}
