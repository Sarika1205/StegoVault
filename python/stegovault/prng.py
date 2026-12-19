"""Keystream PRNG (FORMAT.md §4.1, §4.2).

``PRNG(k)`` is the AES-256-CTR keystream under ``k`` with an all-zero initial
128-bit big-endian counter block, i.e. the AES-256-CTR encryption of zero bytes.
"""

from __future__ import annotations

import numpy as np
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes

TWO32 = 1 << 32


def keystream(key: bytes | bytearray, nbytes: int, offset_blocks: int = 0) -> bytes:
    """Return ``nbytes`` of keystream starting at 16-byte block ``offset_blocks``."""
    if len(key) != 32:
        raise ValueError("PRNG key must be 32 bytes")
    if nbytes <= 0:
        return b""
    counter = (offset_blocks % (1 << 128)).to_bytes(16, "big")
    enc = Cipher(algorithms.AES(bytes(key)), modes.CTR(counter)).encryptor()
    return enc.update(bytes(nbytes)) + enc.finalize()


def keystream_u32(key: bytes | bytearray, count: int) -> np.ndarray:
    """The first ``count`` ``next_u32()`` values as a uint64 numpy array."""
    return np.frombuffer(keystream(key, 4 * count), dtype=">u4").astype(np.uint64)


def keystream_bits(key: bytes | bytearray, nbits: int) -> np.ndarray:
    """``bit(t)`` for ``t in [0, nbits)`` (MSB-first) as a uint8 array of 0/1."""
    raw = np.frombuffer(keystream(key, (nbits + 7) // 8), dtype=np.uint8)
    return np.unpackbits(raw)[:nbits]


class PRNG:
    """Sequential reference PRNG: ``next_u32`` and ``rand_below``.

    Buffered so that a long run of draws costs one AES call per 4 KiB.
    """

    _CHUNK = 4096

    def __init__(self, key: bytes | bytearray) -> None:
        if len(key) != 32:
            raise ValueError("PRNG key must be 32 bytes")
        self._key = bytes(key)
        self._buf = b""
        self._pos = 0
        self._block = 0  # next 16-byte block to generate

    def _take(self, n: int) -> bytes:
        while len(self._buf) - self._pos < n:
            more = keystream(self._key, self._CHUNK, self._block)
            self._block += self._CHUNK // 16
            self._buf = self._buf[self._pos :] + more
            self._pos = 0
        out = self._buf[self._pos : self._pos + n]
        self._pos += n
        return out

    def next_u32(self) -> int:
        return int.from_bytes(self._take(4), "big")

    def rand_below(self, n: int) -> int:
        """Unbiased integer in ``[0, n)`` for ``1 <= n <= 2**32`` (§4.2)."""
        if not 1 <= n <= TWO32:
            raise ValueError("rand_below: n out of range")
        lim = TWO32 - (TWO32 % n)
        while True:
            r = self.next_u32()
            if r < lim:
                return r % n


def bit(key: bytes | bytearray, t: int) -> int:
    """``bit(t)`` of ``PRNG(key)`` (§2 MSB-first). Reference helper for tests."""
    byte = keystream(key, (t >> 3) + 1)[t >> 3]
    return (byte >> (7 - (t & 7))) & 1


def rand_below_seq(key: bytes | bytearray, n_total: int, count: int) -> np.ndarray:
    """Vectorised ``[rand_below(N - i) for i in range(count)]`` on one PRNG stream.

    Bit-identical to calling :meth:`PRNG.rand_below` sequentially with
    ``n = N, N-1, N-2, ...``. Rejections are rare, so we accept the longest
    prefix of a chunk that contains no rejected word, skip the rejected word,
    and continue.
    """
    if count < 0 or count > n_total:
        raise ValueError("rand_below_seq: bad count")
    if count == 0:
        return np.zeros(0, dtype=np.int64)
    if n_total > TWO32:
        raise ValueError("rand_below_seq: N too large")
    n = np.uint64(n_total) - np.arange(count, dtype=np.uint64)
    lim = np.uint64(TWO32) - (np.uint64(TWO32) % n)
    rate = n_total / TWO32  # upper bound on the per-draw rejection probability
    words = count + int(count * rate * 2) + 64
    u = keystream_u32(key, words)
    out = np.empty(count, dtype=np.uint64)
    chunk = int(min(1 << 16, max(64, 2.0 / rate if rate > 0 else 1 << 16)))
    i = 0
    pos = 0
    while i < count:
        c = min(count - i, chunk)
        if pos + c > len(u):
            words = max(2 * len(u), pos + c + 64)
            u = keystream_u32(key, words)
        cand = u[pos : pos + c]
        bad = cand >= lim[i : i + c]
        if not bad.any():
            out[i : i + c] = cand % n[i : i + c]
            i += c
            pos += c
            continue
        k0 = int(np.argmax(bad))
        if k0:
            out[i : i + k0] = cand[:k0] % n[i : i + k0]
        i += k0
        pos += k0 + 1  # the rejected word is consumed
    return out.astype(np.int64)
