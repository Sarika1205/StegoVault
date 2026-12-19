"""Slots, lanes, public salt slots and embedding order (FORMAT.md §3, §5.1–§5.3, §7)."""

from __future__ import annotations

import hashlib

import numpy as np

from .errors import StegoError
from .pfy import pfy_prefix

MIN_SIDE = 16
MAX_PIXELS = 50_000_000
SALT_BITS = 128
HEADER_CT_BYTES = 32
TAG_BYTES = 16


def validate_dimensions(width: int, height: int) -> None:
    if width < MIN_SIDE or height < MIN_SIDE:
        raise StegoError("IMAGE_TOO_SMALL")
    if width * height > MAX_PIXELS:
        raise StegoError("IMAGE_TOO_LARGE")


def lane_size(lane: int, width: int, height: int) -> int:
    """``N_L``: number of carrier slots in lane ``L`` (1 or 2; lane 0 is reserved)."""
    px = width * height
    if lane == 1:
        return 3 * ((px + 1) // 2)
    if lane == 2:
        return 3 * (px // 2)
    raise ValueError("lane must be 1 or 2")


def lane_to_global(lane: int, n: np.ndarray) -> np.ndarray:
    """Map lane-local slot indices to global slot indices (§5.2 table)."""
    if lane not in (1, 2):
        raise ValueError("lane must be 1 or 2")
    # 3*(2*pix + (L-1)) + ch  ==  n + 3*pix + 3*(L-1)   with pix = n // 3
    return n + 3 * (n // 3) + 3 * (lane - 1)


def slot_to_byte(slots: np.ndarray) -> np.ndarray:
    """Global slot -> byte offset in the RGBA buffer (``4p + c``)."""
    # 4p + c with p = s // 3, c = s - 3p  ==  s + s // 3
    return slots + slots // 3


def capacity_bytes(lane: int, width: int, height: int) -> int:
    """§7: ``floor((N_L - 128) / 8) - 48``. May be negative for tiny lanes."""
    return (lane_size(lane, width, height) - SALT_BITS) // 8 - 48


def public_keys(width: int, height: int) -> tuple[bytes, bytes]:
    dims = width.to_bytes(4, "big") + height.to_bytes(4, "big")
    k_pub = hashlib.sha256(b"StegoVault/v2/public" + dims).digest()
    k_pub_pm = hashlib.sha256(b"StegoVault/v2/public-pm" + dims).digest()
    return k_pub, k_pub_pm


def public_slots(width: int, height: int) -> np.ndarray:
    """``S_pub``: first 128 elements of ``PFY(k_pub, 3WH)`` (global slots)."""
    k_pub, _ = public_keys(width, height)
    return pfy_prefix(k_pub, 3 * width * height, SALT_BITS)


def embedding_order(
    k_perm: bytes | bytearray,
    lane: int,
    width: int,
    height: int,
    count: int,
    s_pub: np.ndarray,
) -> np.ndarray:
    """First ``count`` global slots of ``order_L`` (PFY mapped, ``S_pub`` skipped).

    Raises ``ValueError`` if the lane has fewer than ``count`` usable slots.
    """
    n_lane = lane_size(lane, width, height)
    draws = min(n_lane, count + SALT_BITS)  # at most 128 draws can be skipped
    g = lane_to_global(lane, pfy_prefix(k_perm, n_lane, draws))
    sp = np.sort(s_pub)
    pos = np.minimum(np.searchsorted(sp, g), len(sp) - 1)
    g = g[sp[pos] != g]  # drop draws that land on a public salt slot
    if len(g) < count:
        raise ValueError("lane too small")
    return g[:count]
