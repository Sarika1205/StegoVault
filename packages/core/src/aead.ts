/** AES-256-GCM via WebCrypto with the fixed nonces/AAD of FORMAT.md §5.4. */
const subtle = (): SubtleCrypto => globalThis.crypto.subtle;
const ascii = new TextEncoder();

export const NONCE_HEADER = nonce(1);
export const NONCE_BODY = nonce(2);

function nonce(last: number): Uint8Array {
  const n = new Uint8Array(12);
  n[11] = last;
  return n;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  let len = 0;
  for (const p of parts) len += p.length;
  const out = new Uint8Array(len);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export function headerAad(salt: Uint8Array): Uint8Array {
  return concat(ascii.encode('SV2H'), salt);
}

export function bodyAad(salt: Uint8Array, header: Uint8Array): Uint8Array {
  return concat(ascii.encode('SV2B'), salt, header);
}

export function importGcmKey(kEnc: Uint8Array): Promise<CryptoKey> {
  return subtle().importKey('raw', kEnc as BufferSource, { name: 'AES-GCM' }, false, [
    'encrypt',
    'decrypt',
  ]);
}

export async function gcmSeal(
  key: CryptoKey,
  iv: Uint8Array,
  aad: Uint8Array,
  pt: Uint8Array,
): Promise<Uint8Array> {
  const ct = await subtle().encrypt(
    {
      name: 'AES-GCM',
      iv: iv as BufferSource,
      additionalData: aad as BufferSource,
      tagLength: 128,
    },
    key,
    pt as BufferSource,
  );
  return new Uint8Array(ct);
}

/** Returns null on authentication failure (never throws for bad data). */
export async function gcmOpen(
  key: CryptoKey,
  iv: Uint8Array,
  aad: Uint8Array,
  ct: Uint8Array,
): Promise<Uint8Array | null> {
  if (ct.length < 16) return null;
  try {
    const pt = await subtle().decrypt(
      {
        name: 'AES-GCM',
        iv: iv as BufferSource,
        additionalData: aad as BufferSource,
        tagLength: 128,
      },
      key,
      ct as BufferSource,
    );
    return new Uint8Array(pt);
  } catch {
    return null;
  }
}
