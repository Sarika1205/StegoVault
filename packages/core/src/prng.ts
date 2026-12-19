/* eslint-disable @typescript-eslint/no-non-null-assertion -- hot loops index within checked bounds */
/**
 * Keystream PRNG (FORMAT.md §4.1, §4.2): the AES-256-CTR keystream under a 32-byte key,
 * counter block starting at zero and incremented as a 128-bit big-endian integer.
 *
 * WebCrypto is asynchronous, so the keystream is produced in large chunks by `refill()`
 * and consumed synchronously by the hot loops (`nextU32`, `randBelow`). Consumers check
 * `available()` / the `-1` sentinel from `randBelow` and await `refill()` when needed.
 */

const DEFAULT_CHUNK = 1 << 20; // 1 MiB
const BLOCK = 16;
const TWO_32 = 4294967296;

function counterBlock(blockIndex: number): Uint8Array {
  const c = new Uint8Array(BLOCK);
  const view = new DataView(c.buffer);
  view.setUint32(8, Math.floor(blockIndex / TWO_32));
  view.setUint32(12, blockIndex >>> 0);
  return c;
}

export async function importAesCtrKey(key: Uint8Array): Promise<CryptoKey> {
  if (key.length !== 32) throw new RangeError('PRNG key must be 32 bytes');
  return globalThis.crypto.subtle.importKey(
    'raw',
    key as BufferSource,
    { name: 'AES-CTR' },
    false,
    ['encrypt'],
  );
}

/** Raw keystream bytes [blockIndex·16, blockIndex·16 + length). `length` must be a multiple of 16. */
export async function keystreamBlocks(
  key: CryptoKey,
  blockIndex: number,
  length: number,
): Promise<Uint8Array> {
  const zeros = new Uint8Array(length);
  const out = await globalThis.crypto.subtle.encrypt(
    { name: 'AES-CTR', counter: counterBlock(blockIndex) as BufferSource, length: 128 },
    key,
    zeros,
  );
  return new Uint8Array(out);
}

export class KeystreamPrng {
  private buf: Uint8Array = new Uint8Array(0);
  private view: DataView = new DataView(this.buf.buffer);
  private pos = 0;
  /** Number of 16-byte blocks generated so far. */
  private blocks = 0;
  /** Total bytes consumed since creation (for tests / diagnostics). */
  private consumedBase = 0;

  private constructor(
    private readonly key: CryptoKey,
    private readonly chunk: number,
  ) {}

  static async create(key: Uint8Array, chunkBytes = DEFAULT_CHUNK): Promise<KeystreamPrng> {
    const chunk = Math.max(BLOCK, Math.ceil(chunkBytes / BLOCK) * BLOCK);
    return new KeystreamPrng(await importAesCtrKey(key), chunk);
  }

  /** Bytes buffered and not yet consumed. */
  available(): number {
    return this.buf.length - this.pos;
  }

  /** Total keystream bytes consumed so far. */
  consumed(): number {
    return this.consumedBase + this.pos;
  }

  /**
   * Generate more keystream so that at least `minBytes` (default: one chunk) are available.
   * Unconsumed bytes are kept, so a value straddling the chunk boundary is read correctly.
   */
  async refill(minBytes = 0): Promise<void> {
    const leftover = this.buf.subarray(this.pos);
    const want = Math.max(this.chunk, minBytes - leftover.length);
    const len = Math.ceil(want / BLOCK) * BLOCK;
    const fresh = await keystreamBlocks(this.key, this.blocks, len);
    this.blocks += len / BLOCK;
    this.consumedBase += this.pos;
    let next: Uint8Array;
    if (leftover.length === 0) {
      next = fresh;
    } else {
      next = new Uint8Array(leftover.length + fresh.length);
      next.set(leftover, 0);
      next.set(fresh, leftover.length);
    }
    this.buf = next;
    this.view = new DataView(next.buffer, next.byteOffset, next.byteLength);
    this.pos = 0;
  }

  /** Ensure `n` bytes are buffered. */
  async ensure(n: number): Promise<void> {
    if (this.available() < n) await this.refill(n);
  }

  /** Next 4 keystream bytes as u32be. Throws if not buffered (call `ensure`/`refill`). */
  nextU32(): number {
    if (this.pos + 4 > this.buf.length) throw new RangeError('keystream exhausted');
    const v = this.view.getUint32(this.pos);
    this.pos += 4;
    return v;
  }

  /** Hot-loop access: the current buffer (read-only by convention) and read position. */
  get buffer(): Uint8Array {
    return this.buf;
  }

  get position(): number {
    return this.pos;
  }

  set position(p: number) {
    if (p < this.pos || p > this.buf.length) throw new RangeError('bad keystream position');
    this.pos = p;
  }

  /**
   * Unbiased integer in [0, n), 1 ≤ n ≤ 2^32 (FORMAT.md §4.2).
   * Implementation note: r < lim ⇔ (floor(r/n) + 1)·n ≤ 2^32 (lim is the largest multiple
   * of n ≤ 2^32), which needs one exact double division instead of two modulo operations.
   * Returns -1 when the buffer runs dry; after `refill()` call again — rejected draws already
   * consumed stay consumed, which is exactly the rejection loop of the spec.
   */
  randBelow(n: number): number {
    const b = this.buf;
    const end = b.length - 4;
    let pos = this.pos;
    while (pos <= end) {
      const r = ((b[pos]! << 24) | (b[pos + 1]! << 16) | (b[pos + 2]! << 8) | b[pos + 3]!) >>> 0;
      pos += 4;
      const q = Math.floor(r / n);
      if ((q + 1) * n <= TWO_32) {
        this.pos = pos;
        return r - q * n;
      }
    }
    this.pos = pos;
    return -1;
  }

  /** Take `n` raw keystream bytes (async: refills as needed). */
  async take(n: number): Promise<Uint8Array> {
    await this.ensure(n);
    const out = this.buf.slice(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }
}

/** Bit `t` of a byte string, MSB-first (FORMAT.md §2). */
export function bitAt(bytes: Uint8Array, t: number): number {
  return ((bytes[t >>> 3] ?? 0) >>> (7 - (t & 7))) & 1;
}

/** The first `nBits` bits of PRNG(key) as packed bytes (for `bit(t)` consumers). */
export async function keystreamBits(key: Uint8Array, nBits: number): Promise<Uint8Array> {
  const nBytes = Math.ceil(nBits / 8);
  const len = Math.max(BLOCK, Math.ceil(nBytes / BLOCK) * BLOCK);
  const k = await importAesCtrKey(key);
  return (await keystreamBlocks(k, 0, len)).subarray(0, nBytes);
}
