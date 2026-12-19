"""Stealth mode: embed / extract per FORMAT.md §5–§8."""

from __future__ import annotations

import hmac
import math
import secrets
from dataclasses import dataclass
from typing import Any

import numpy as np

from . import kdf
from .errors import StegoError
from .format import (
    HEADER_CT_LEN,
    TAG_LEN,
    HeaderError,
    build_header,
    open_body,
    open_header,
    parse_header,
    seal_body,
    seal_header,
)
from .layout import (
    SALT_BITS,
    capacity_bytes,
    embedding_order,
    lane_size,
    public_keys,
    public_slots,
    slot_to_byte,
    validate_dimensions,
)
from .payload import Compress, MalformedPayload, Payload, decode_payload, encode_payload
from .prng import keystream_bits

HEADER_BITS = 8 * HEADER_CT_LEN


@dataclass
class EmbedResult:
    """Result of :func:`embed`. ``image`` is a new (H, W, 4) uint8 array."""

    image: np.ndarray
    changed_slots: int  # RGB byte values actually modified (salt included)
    bits_written: int  # 128 salt bits + every message stream bit
    psnr: float  # dB over the RGB channels; inf if identical
    fill: float  # bits_written / (3 * W * H)


def as_rgba(img: Any) -> np.ndarray:
    """Validate an image array; returns a C-contiguous (H, W, 4) uint8 array."""
    if not isinstance(img, np.ndarray) or img.dtype != np.uint8 or img.ndim != 3:
        raise StegoError("BAD_INPUT", "image must be a uint8 array of shape (H, W, 4)")
    if img.shape[2] == 3:
        alpha = np.full(img.shape[:2] + (1,), 255, dtype=np.uint8)
        img = np.concatenate([img, alpha], axis=2)
    if img.shape[2] != 4:
        raise StegoError("BAD_INPUT", "image must have 3 or 4 channels")
    validate_dimensions(img.shape[1], img.shape[0])
    return np.ascontiguousarray(img)


def capacity(width: int, height: int, deniable: bool = False) -> int:
    """Maximum payload (container) bytes per message; 0 if nothing fits."""
    validate_dimensions(width, height)
    lane = 2 if deniable else 0  # lane 2 is never larger than lane 1
    return max(0, capacity_bytes(lane, width, height))


def payload_size(payload: Payload, compress: Compress = "auto") -> int:
    return len(encode_payload(payload, compress))


def lsb_match(
    flat: np.ndarray, offsets: np.ndarray, bits: np.ndarray, dbits: np.ndarray
) -> None:
    """Vectorised §6 write of ``bits[t]`` into ``flat[offsets[t]]``."""
    v = flat[offsets].astype(np.int16)
    need = (v & 1) != bits
    up = np.where(v == 0, True, np.where(v == 255, False, dbits == 1))
    flat[offsets] = np.where(need, np.where(up, v + 1, v - 1), v).astype(np.uint8)


def psnr(a: np.ndarray, b: np.ndarray) -> float:
    d = a[..., :3].astype(np.float64) - b[..., :3].astype(np.float64)
    mse = float(np.mean(d * d))
    return math.inf if mse == 0 else 10.0 * math.log10(255.0 * 255.0 / mse)


def _same_password(a: str, b: str) -> bool:
    pa, pb = kdf.password_bytes(a), kdf.password_bytes(b)
    try:
        return hmac.compare_digest(bytes(pa), bytes(pb))
    finally:
        kdf.wipe(pa)
        kdf.wipe(pb)


def embed_raw(
    cover: np.ndarray,
    messages: list[tuple[str, bytes, int]],
    salt: bytes | None = None,
    trace: dict | None = None,
) -> EmbedResult:
    """Embed pre-encoded container bytes. ``messages`` = [(password, payload_bytes, lane)].

    Lane 0 alone, or lanes 1 and 2 together (deniable). ``trace`` (tests/vectors)
    receives intermediate values.
    """
    cover = as_rgba(cover)
    h, w = cover.shape[:2]
    lanes = sorted(m[2] for m in messages)
    if lanes not in ([0], [1, 2]):
        raise StegoError("BAD_INPUT", "use lane 0, or lanes 1 and 2")
    if len(messages) == 2 and _same_password(messages[0][0], messages[1][0]):
        raise StegoError("SAME_PASSWORD")
    for pw, data, lane in messages:
        kdf.wipe(kdf.password_bytes(pw))  # validates length before the slow KDF
        if len(data) > capacity_bytes(lane, w, h):
            raise StegoError("TOO_LARGE")
    if salt is None:
        salt = secrets.token_bytes(16)
    if len(salt) != 16:
        raise StegoError("BAD_INPUT", "salt must be 16 bytes")
    salt = bytes(salt)

    flat = cover.reshape(-1).copy()
    s_pub = public_slots(w, h)
    _, k_pub_pm = public_keys(w, h)
    salt_bits = np.unpackbits(np.frombuffer(salt, dtype=np.uint8))
    lsb_match(flat, slot_to_byte(s_pub), salt_bits, keystream_bits(k_pub_pm, SALT_BITS))
    bits_written = SALT_BITS
    if trace is not None:
        trace["s_pub"] = s_pub.tolist()
        trace["lanes"] = []

    for pw, data, lane in messages:
        master = kdf.derive_master(pw, salt)
        keys = kdf.lane_keys(master, lane)
        try:
            header = build_header(lane, len(data))
            hdr_ct = seal_header(keys.enc, salt, header)
            body_ct = seal_body(keys.enc, salt, header, data)
            bits = np.unpackbits(np.frombuffer(hdr_ct + body_ct, dtype=np.uint8))
            order = embedding_order(keys.perm, lane, w, h, len(bits), s_pub)
            dbits = keystream_bits(keys.pm, len(bits))
            lsb_match(flat, slot_to_byte(order), bits, dbits)
            bits_written += len(bits)
            if trace is not None:
                trace["lanes"].append(
                    {
                        "lane": lane,
                        "master": bytes(master).hex(),
                        "k_enc": bytes(keys.enc).hex(),
                        "k_perm": bytes(keys.perm).hex(),
                        "k_pm": bytes(keys.pm).hex(),
                        "order": order.tolist(),
                        "header_plain": header.hex(),
                        "hdr_ct": hdr_ct.hex(),
                        "body_ct": body_ct.hex(),
                    }
                )
        finally:
            keys.wipe()
            kdf.wipe(master)

    stego = flat.reshape(cover.shape)
    changed = int(np.count_nonzero(flat != cover.reshape(-1)))
    return EmbedResult(
        image=stego,
        changed_slots=changed,
        bits_written=bits_written,
        psnr=psnr(cover, stego),
        fill=bits_written / (3 * w * h),
    )


def embed(
    cover: np.ndarray,
    password: str,
    payload: Payload,
    decoy: tuple[str, Payload] | None = None,
    compress: Compress = "auto",
    salt: bytes | None = None,
    lane_for_real: int | None = None,
) -> EmbedResult:
    """Hide ``payload`` in ``cover`` under ``password``.

    ``decoy=(password2, payload2)`` enables deniable mode (lanes 1 and 2).
    ``salt`` and ``lane_for_real`` exist for test vectors only.
    """
    if compress not in ("auto", "never"):
        raise StegoError("BAD_INPUT", "compress must be 'auto' or 'never'")
    real = encode_payload(payload, compress)
    if decoy is None:
        return embed_raw(cover, [(password, real, 0)], salt)
    d_pw, d_payload = decoy
    fake = encode_payload(d_payload, compress)
    if lane_for_real is None:
        lane_for_real = 1 + secrets.randbelow(2)
    if lane_for_real not in (1, 2):
        raise StegoError("BAD_INPUT", "lane_for_real must be 1 or 2")
    return embed_raw(
        cover, [(password, real, lane_for_real), (d_pw, fake, 3 - lane_for_real)], salt
    )


def read_salt(flat: np.ndarray, s_pub: np.ndarray) -> bytes:
    """The public 16-byte salt: LSBs of the ``S_pub`` slots (§5.1)."""
    return np.packbits(flat[slot_to_byte(s_pub)] & 1).tobytes()


def _read_bits(flat: np.ndarray, order: np.ndarray) -> bytes:
    return np.packbits(flat[slot_to_byte(order)] & 1).tobytes()


def _try_lane(
    flat: np.ndarray, w: int, h: int, salt: bytes, master: bytearray, lane: int, s_pub: np.ndarray
) -> bytes:
    """Return the payload container bytes for ``lane`` or raise HeaderError."""
    cap = capacity_bytes(lane, w, h)
    if cap < 0:
        raise HeaderError
    keys = kdf.lane_keys(master, lane)
    try:
        order = embedding_order(keys.perm, lane, w, h, HEADER_BITS, s_pub)
        header = open_header(keys.enc, salt, _read_bits(flat, order))
        body_len = parse_header(header, lane, cap + TAG_LEN)
        order = embedding_order(keys.perm, lane, w, h, HEADER_BITS + 8 * body_len, s_pub)
        return open_body(keys.enc, salt, header, _read_bits(flat, order[HEADER_BITS:]))
    finally:
        keys.wipe()


def extract_with_master(img: np.ndarray, master: bytes | bytearray) -> bytes:
    """Steps 1–3 of §8 given an already derived ``master`` (tests, fuzzing).

    Returns the decrypted container bytes or raises ``StegoError('NO_MESSAGE')``.
    """
    img = as_rgba(img)
    h, w = img.shape[:2]
    flat = img.reshape(-1)
    s_pub = public_slots(w, h)
    salt = read_salt(flat, s_pub)
    for lane in (0, 1, 2):
        try:
            return _try_lane(flat, w, h, salt, master, lane, s_pub)
        except (HeaderError, ValueError):
            continue
    raise StegoError("NO_MESSAGE")


def extract_raw(img: np.ndarray, password: str) -> bytes:
    """Return the decrypted container bytes; ``StegoError('NO_MESSAGE')`` otherwise."""
    img = as_rgba(img)
    h, w = img.shape[:2]
    salt = read_salt(img.reshape(-1), public_slots(w, h))
    master = kdf.derive_master(password, salt)
    try:
        return extract_with_master(img, master)
    finally:
        kdf.wipe(master)


def parse_container(data: bytes) -> Payload:
    """Decode container bytes, mapping any defect to ``StegoError('NO_MESSAGE')``."""
    try:
        return decode_payload(data)
    except MalformedPayload:
        raise StegoError("NO_MESSAGE") from None


def extract(img: np.ndarray, password: str) -> Payload:
    """Reveal the message hidden under ``password``.

    Raises ``StegoError('NO_MESSAGE')`` for a wrong password, an image without a
    message, or any tampering — never with more detail.
    """
    return parse_container(extract_raw(img, password))


__all__ = [
    "EmbedResult",
    "capacity",
    "embed",
    "embed_raw",
    "extract",
    "extract_raw",
    "extract_with_master",
    "parse_container",
    "lane_size",
    "payload_size",
]
