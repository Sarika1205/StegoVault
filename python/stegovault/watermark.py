"""Robust watermark ("Robust" mode): a short keyed ID that survives JPEG and resizing.

Normative description: docs/WATERMARK.md. Mirrors ``packages/core/src/watermark``.

Outline: luma -> area-resample to a fixed 256x256 analysis grid -> 8x8 block DCT ->
keyed spread-spectrum over 26 mid-frequency coefficients per block (improved
spread spectrum, host-interference cancelling) carrying a rate-1/3 K=7 convolutional
code of (length, ID, CRC-16) -> bilinear upsample of the grid delta -> added equally to
R, G and B. Detection resamples to the same grid, correlates and runs soft-decision
Viterbi.

The watermark is *not* a confidentiality feature: the ID is not encrypted, only keyed.
Anyone with the key can read or (with effort) remove it.
"""

from __future__ import annotations

import hashlib
import math
import unicodedata
from typing import NamedTuple

import numpy as np
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes

__all__ = ["watermark_embed", "watermark_detect", "EmbedResult", "DEFAULT_STRENGTH", "WatermarkError"]

GRID = 256
BLOCK = 8
BLOCKS_PER_SIDE = GRID // BLOCK  # 32
#: (u, v) = (vertical, horizontal) DCT frequencies used, in this order.
COEFFS = tuple((u, s - u) for s in range(4, 8) for u in range(s + 1) if u < 8 and s - u < 8)
N_COEF = len(COEFFS)  # 26
N_SLOTS = BLOCKS_PER_SIDE * BLOCKS_PER_SIDE * N_COEF  # 26624
INFO_BITS = 88  # len(1) + id(8) + crc16(2)
TAIL = 6
GENERATORS = (0o133, 0o171, 0o165)
CODED_BITS = (INFO_BITS + TAIL) * len(GENERATORS)  # 282
BASE_AMPLITUDE = 3.0
DEFAULT_STRENGTH = 1.0
EMBED_ITERATIONS = 3
#: Cap on the total correction per coded bit, in multiples of the target amplitude. Bounds
#: distortion where the host strongly opposes a bit (ISS cancellation); ECC absorbs those bits.
BUDGET_FACTOR = 3.0
MIN_SIDE = 64
MAX_PIXELS = 50_000_000
#: Detection threshold on the normalised codeword correlation (see docs/WATERMARK.md).
RHO_FOUND = 0.70
#: An embed is "verified" when the fresh marked image decodes with at least this rho.
RHO_VERIFIED = 0.80


class WatermarkError(ValueError):
    def __init__(self, code: str, msg: str = ""):
        super().__init__(f"{code}: {msg}" if msg else code)
        self.code = code


# ----------------------------------------------------------------- keyed streams
def _derive(key: str) -> tuple[bytes, bytes]:
    if not isinstance(key, str) or len(key) == 0:
        raise WatermarkError("BAD_INPUT", "key must be a non-empty string")
    raw = unicodedata.normalize("NFC", key).encode("utf-8")
    seed = hashlib.sha256(b"StegoVault watermark v1\x00" + raw).digest()
    return hashlib.sha256(seed + b"perm").digest(), hashlib.sha256(seed + b"chip").digest()


def _keystream(k: bytes, nbytes: int) -> bytes:
    enc = Cipher(algorithms.AES(k), modes.CTR(b"\x00" * 16)).encryptor()
    return enc.update(b"\x00" * nbytes) + enc.finalize()


def _permutation(k: bytes, n: int) -> np.ndarray:
    """Full Fisher-Yates per FORMAT.md section 4.3 (rand_below on AES-CTR u32be)."""
    buf = _keystream(k, 4 * n + 4096)
    words = np.frombuffer(buf, dtype=">u4").tolist()
    pos = 0
    a = list(range(n))
    for i in range(n):
        m = n - i
        lim = (1 << 32) - ((1 << 32) % m)
        while True:
            if pos >= len(words):  # astronomically unlikely; extend deterministically
                buf = _keystream(k, 4 * (len(words) * 2))
                words = np.frombuffer(buf, dtype=">u4").tolist()
            r = words[pos]
            pos += 1
            if r < lim:
                break
        j = i + r % m
        a[i], a[j] = a[j], a[i]
    return np.asarray(a, dtype=np.int64)


def _layout(key: str) -> tuple[np.ndarray, np.ndarray]:
    """Returns (bit_of_slot, chip_of_slot) arrays of length N_SLOTS."""
    k_perm, k_chip = _derive(key)
    order = _permutation(k_perm, N_SLOTS)  # order[m] = slot emitted m-th
    chip_bits = np.unpackbits(np.frombuffer(_keystream(k_chip, N_SLOTS // 8), dtype=np.uint8))
    bit_of_slot = np.empty(N_SLOTS, dtype=np.int64)
    chip_of_slot = np.empty(N_SLOTS, dtype=np.float64)
    m = np.arange(N_SLOTS)
    bit_of_slot[order] = m % CODED_BITS
    chip_of_slot[order] = chip_bits[:N_SLOTS].astype(np.float64) * 2.0 - 1.0
    return bit_of_slot, chip_of_slot


# ----------------------------------------------------------------- message + ECC
def _crc16(data: bytes) -> int:
    """CRC-16/CCITT-FALSE (poly 0x1021, init 0xFFFF, no reflection, no xorout)."""
    crc = 0xFFFF
    for byte in data:
        crc ^= byte << 8
        for _ in range(8):
            crc = ((crc << 1) ^ 0x1021) & 0xFFFF if crc & 0x8000 else (crc << 1) & 0xFFFF
    return crc


def _message_bits(ident: bytes) -> list[int]:
    body = bytes([len(ident)]) + ident + b"\x00" * (8 - len(ident))
    msg = body + _crc16(body).to_bytes(2, "big")
    return [(msg[t >> 3] >> (7 - (t & 7))) & 1 for t in range(INFO_BITS)]


def _parity(x: int) -> int:
    return bin(x).count("1") & 1


def _conv_encode(bits: list[int]) -> list[int]:
    state = 0
    out: list[int] = []
    for b in list(bits) + [0] * TAIL:
        reg = (b << 6) | state
        out.extend(_parity(reg & g) for g in GENERATORS)
        state = reg >> 1
    return out


_TRELLIS = [
    [((u << 6 | s) >> 1, [(_parity((u << 6 | s) & g) * 2 - 1) for g in GENERATORS]) for u in (0, 1)]
    for s in range(64)
]


def _viterbi(soft: np.ndarray) -> list[int]:
    """Soft-decision Viterbi, maximising sum(soft * (+-1)); zero-terminated."""
    steps = INFO_BITS + TAIL
    neg = -math.inf
    metric = [neg] * 64
    metric[0] = 0.0
    prev_state = [[0] * 64 for _ in range(steps)]
    prev_bit = [[0] * 64 for _ in range(steps)]
    sv = soft.tolist()
    for t in range(steps):
        c0, c1, c2 = sv[3 * t], sv[3 * t + 1], sv[3 * t + 2]
        new = [neg] * 64
        ps, pb = prev_state[t], prev_bit[t]
        for s in range(64):
            m = metric[s]
            if m == neg:
                continue
            for u in (0, 1):
                ns, o = _TRELLIS[s][u]
                cand = m + (c0 * o[0] + c1 * o[1] + c2 * o[2])
                if cand > new[ns]:
                    new[ns] = cand
                    ps[ns] = s
                    pb[ns] = u
        metric = new
    state = 0
    bits = [0] * steps
    for t in range(steps - 1, -1, -1):
        bits[t] = prev_bit[t][state]
        state = prev_state[t][state]
    return bits[:INFO_BITS]


# ----------------------------------------------------------------- resampling
def _area_matrix(n: int) -> np.ndarray:
    """(GRID, n): grid cell i averages source pixels over [i*n/G, (i+1)*n/G)."""
    mat = np.zeros((GRID, n), dtype=np.float64)
    scale = n / GRID
    for i in range(GRID):
        lo, hi = i * scale, (i + 1) * scale
        x0, x1 = int(math.floor(lo)), min(n, int(math.ceil(hi)))
        for x in range(x0, x1):
            w = min(hi, x + 1.0) - max(lo, float(x))
            if w > 0:
                mat[i, x] = w / scale
    return mat


def _bilinear_matrix(n: int) -> np.ndarray:
    """(n, GRID): pixel-centre aligned bilinear interpolation from the grid."""
    mat = np.zeros((n, GRID), dtype=np.float64)
    for x in range(n):
        g = (x + 0.5) * GRID / n - 0.5
        if g <= 0.0:
            mat[x, 0] = 1.0
        elif g >= GRID - 1:
            mat[x, GRID - 1] = 1.0
        else:
            i0 = int(math.floor(g))
            f = g - i0
            mat[x, i0] += 1.0 - f
            mat[x, i0 + 1] += f
    return mat


def _basis() -> np.ndarray:
    """(N_COEF, 8, 8) orthonormal DCT-II basis images for COEFFS."""
    out = np.zeros((N_COEF, BLOCK, BLOCK), dtype=np.float64)
    for k, (u, v) in enumerate(COEFFS):
        cu = math.sqrt(1.0 / 8) if u == 0 else math.sqrt(2.0 / 8)
        cv = math.sqrt(1.0 / 8) if v == 0 else math.sqrt(2.0 / 8)
        for y in range(BLOCK):
            for x in range(BLOCK):
                out[k, y, x] = (
                    cu * cv * math.cos((2 * y + 1) * u * math.pi / 16) * math.cos((2 * x + 1) * v * math.pi / 16)
                )
    return out


_BASIS = _basis()


def _blocks(grid: np.ndarray) -> np.ndarray:
    """(G, G) -> (1024, 8, 8) blocks in raster order."""
    return grid.reshape(BLOCKS_PER_SIDE, BLOCK, BLOCKS_PER_SIDE, BLOCK).transpose(0, 2, 1, 3).reshape(-1, BLOCK, BLOCK)


def _coefficients(grid: np.ndarray) -> np.ndarray:
    """Slot values, slot s = block*26 + k."""
    return np.einsum("byx,kyx->bk", _blocks(grid), _BASIS).reshape(-1)


def _pattern(slot_delta: np.ndarray) -> np.ndarray:
    blocks = np.einsum("bk,kyx->byx", slot_delta.reshape(-1, N_COEF), _BASIS)
    return blocks.reshape(BLOCKS_PER_SIDE, BLOCKS_PER_SIDE, BLOCK, BLOCK).transpose(0, 2, 1, 3).reshape(GRID, GRID)


def _rgb_and_alpha(img) -> tuple[np.ndarray, np.ndarray | None]:
    arr = np.asarray(img)
    if arr.ndim != 3 or arr.shape[2] not in (3, 4) or arr.dtype != np.uint8:
        raise WatermarkError("BAD_INPUT", "expected a uint8 array of shape (H, W, 3|4)")
    h, w = arr.shape[:2]
    if h < MIN_SIDE or w < MIN_SIDE:
        raise WatermarkError("IMAGE_TOO_SMALL")
    if h * w > MAX_PIXELS:
        raise WatermarkError("IMAGE_TOO_LARGE")
    return arr[:, :, :3], (arr[:, :, 3] if arr.shape[2] == 4 else None)


def _luma(rgb: np.ndarray) -> np.ndarray:
    f = rgb.astype(np.float64)
    return 0.299 * f[:, :, 0] + 0.587 * f[:, :, 1] + 0.114 * f[:, :, 2]


def _grid(rgb: np.ndarray, ay: np.ndarray, ax: np.ndarray) -> np.ndarray:
    return ay @ _luma(rgb) @ ax.T


def _correlations(coefs: np.ndarray, bit_of_slot: np.ndarray, chip: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    sums = np.bincount(bit_of_slot, weights=coefs * chip, minlength=CODED_BITS)
    counts = np.bincount(bit_of_slot, minlength=CODED_BITS).astype(np.float64)
    return sums / counts, counts


def _block_weights(grid: np.ndarray) -> np.ndarray:
    """Perceptual weight per block from its grid-luma standard deviation."""
    sd = _blocks(grid).reshape(-1, BLOCK * BLOCK).std(axis=1)
    return np.clip((sd + 2.0) / 12.0, 0.5, 2.0)


# ----------------------------------------------------------------- public API
class EmbedResult(NamedTuple):
    image: np.ndarray  #: same shape as the input; alpha copied unchanged
    psnr: float  #: dB over R, G, B
    #: the marked image itself decodes to the ID with rho >= RHO_VERIFIED, i.e. with margin
    #: for recompression. False on covers the watermark cannot hold within the distortion
    #: budget (e.g. strong periodic high-contrast patterns); see docs/WATERMARK.md.
    verified: bool


def watermark_embed(img, key: str, ident: bytes, strength: float = DEFAULT_STRENGTH) -> EmbedResult:
    """Embed ``ident`` (1-8 bytes) under ``key``. Returns ``EmbedResult(image, psnr, verified)``."""
    rgb, alpha = _rgb_and_alpha(img)
    ident = bytes(ident)
    if not 1 <= len(ident) <= 8:
        raise WatermarkError("BAD_INPUT", "id must be 1..8 bytes")
    if not (isinstance(strength, (int, float)) and 0.0 < strength <= 8.0):
        raise WatermarkError("BAD_INPUT", "strength must be in (0, 8]")
    h, w = rgb.shape[:2]
    ay, ax = _area_matrix(h), _area_matrix(w)
    uy, ux = _bilinear_matrix(h), _bilinear_matrix(w)
    bit_of_slot, chip = _layout(key)
    coded = np.asarray(_conv_encode(_message_bits(ident)), dtype=np.float64) * 2.0 - 1.0
    alpha_target = BASE_AMPLITUDE * float(strength)

    base = rgb.astype(np.float64)
    weights = np.repeat(_block_weights(_grid(rgb, ay, ax)), N_COEF)
    wsum = np.bincount(bit_of_slot, weights=weights, minlength=CODED_BITS)
    delta = np.zeros(N_SLOTS, dtype=np.float64)
    spent = np.zeros(CODED_BITS, dtype=np.float64)  # correlation units added per bit
    budget = BUDGET_FACTOR * alpha_target
    marked = rgb
    for _ in range(EMBED_ITERATIONS):
        corr, counts = _correlations(_coefficients(_grid(marked, ay, ax)), bit_of_slot, chip)
        short = alpha_target - coded * corr  # > 0 where the bit is not yet strong enough
        add = np.minimum(np.maximum(short, 0.0), budget - spent)
        spent += add
        t = add * coded * counts / wsum
        delta += t[bit_of_slot] * weights * chip
        up = uy @ _pattern(delta) @ ux.T
        marked = np.clip(np.floor(base + up[:, :, None] + 0.5), 0, 255).astype(np.uint8)

    diff = marked.astype(np.float64) - base
    mse = float(np.mean(diff * diff))
    psnr = math.inf if mse == 0.0 else 10.0 * math.log10(255.0 * 255.0 / mse)
    out = np.empty(np.asarray(img).shape, dtype=np.uint8)
    out[:, :, :3] = marked
    if alpha is not None:
        out[:, :, 3] = alpha
    check = _detect_rgb(marked, bit_of_slot, chip)
    verified = bool(check["found"] and check["id"] == ident and check["rho"] >= RHO_VERIFIED)
    return EmbedResult(out, psnr, verified)


def watermark_detect(img, key: str) -> dict:
    """Returns ``{"found": bool, "id": bytes | None, "confidence": float, "rho": float}``."""
    rgb, _ = _rgb_and_alpha(img)
    bit_of_slot, chip = _layout(key)
    return _detect_rgb(rgb, bit_of_slot, chip)


def _detect_rgb(rgb: np.ndarray, bit_of_slot: np.ndarray, chip: np.ndarray) -> dict:
    h, w = rgb.shape[:2]
    corr, _ = _correlations(_coefficients(_grid(rgb, _area_matrix(h), _area_matrix(w))), bit_of_slot, chip)
    bits = _viterbi(corr)
    recoded = np.asarray(_conv_encode(bits), dtype=np.float64) * 2.0 - 1.0
    norm = math.sqrt(float(np.dot(corr, corr))) * math.sqrt(CODED_BITS)
    rho = 0.0 if norm == 0.0 else float(np.dot(recoded, corr)) / norm
    msg = bytes(int("".join(map(str, bits[i : i + 8])), 2) for i in range(0, INFO_BITS, 8))
    length = msg[0]
    valid = (
        1 <= length <= 8
        and all(b == 0 for b in msg[1 + length : 9])
        and _crc16(msg[:9]) == int.from_bytes(msg[9:11], "big")
    )
    found = valid and rho >= RHO_FOUND
    confidence = _confidence(rho) if valid else min(_confidence(rho), 0.1)
    return {"found": found, "id": msg[1 : 1 + length] if found else None, "confidence": confidence, "rho": rho}


def _confidence(rho: float) -> float:
    """Maps rho to [0, 1]: 0 at/below 0.60 (unmarked images score ~0.55), 1 at/above 0.90."""
    return min(1.0, max(0.0, (rho - 0.60) / 0.30))
