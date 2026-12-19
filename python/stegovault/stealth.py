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
from .payload import (
    Compress,
    MalformedPayload,
    Payload,
    decode_payload,
    encode_payload,
    pad_to,
    padded_length,
)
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


def capacity(width: int, height: int) -> int:
    """Maximum payload (container) bytes per message: ``capacity_bytes(2)`` (§7).

    Both lanes are always written, so the smaller lane bounds every message.
    Returns 0 if nothing fits.
    """
    validate_dimensions(width, height)
    return max(0, capacity_bytes(2, width, height))


def payload_size(payload: Payload, compress: Compress = "auto") -> int:
    """Unpadded container bytes; the payload fits iff this is <= :func:`capacity`."""
    return len(encode_payload(payload, compress))


def lsb_match(flat: np.ndarray, offsets: np.ndarray, bits: np.ndarray, dbits: np.ndarray) -> None:
    """Vectorised §6 write of ``bits[t]`` into ``flat[offsets[t]]``."""
    v = flat[offsets]
    need = (v & 1) != bits
    if not need.any():
        return
    offsets, v, d = offsets[need], v[need], dbits[need]
    up = (v == 0) | ((d == 1) & (v != 255))
    flat[offsets] = np.where(up, v + np.uint8(1), v - np.uint8(1))


def psnr(a: np.ndarray, b: np.ndarray) -> float:
    d = a[..., :3].astype(np.float64) - b[..., :3].astype(np.float64)
    mse = float(np.mean(d * d))
    return math.inf if mse == 0 else 10.0 * math.log10(255.0 * 255.0 / mse)


def _same_password(a: str, b: str) -> bool:
    """Compare ``UTF-8(NFC(.))`` bytes in constant time (§5.2, SR-4)."""
    pa, pb = kdf.password_bytes(a), kdf.password_bytes(b)
    try:
        return hmac.compare_digest(bytes(pa), bytes(pb))
    finally:
        kdf.wipe(pa)
        kdf.wipe(pb)


@dataclass
class LaneSpec:
    """One lane to write. Exactly one of ``password`` / ``master`` is set
    (``master`` = the random chaff key of §5.2)."""

    lane: int
    payload: bytes  # exact (padded) container bytes, or chaff bytes
    password: str | None = None
    master: bytes | None = None
    role: str = "real"


def embed_raw(
    cover: np.ndarray,
    lanes: list[LaneSpec],
    salt: bytes,
    trace: dict | None = None,
) -> EmbedResult:
    """Write lanes 1 and 2 with pre-built payload bytes under ``salt``.

    Low-level: no padding, no randomness. :func:`embed` is the public entry
    point. ``trace`` (tests/vectors) receives intermediate values.
    """
    cover = as_rgba(cover)
    h, w = cover.shape[:2]
    if sorted(spec.lane for spec in lanes) != [1, 2]:
        raise StegoError("BAD_INPUT", "both lanes 1 and 2 must be written")
    if len(salt) != 16:
        raise StegoError("BAD_INPUT", "salt must be 16 bytes")
    salt = bytes(salt)
    for spec in lanes:
        if (spec.password is None) == (spec.master is None):
            raise StegoError("BAD_INPUT", "lane needs a password or a chaff master")
        if spec.password is not None:
            kdf.wipe(kdf.password_bytes(spec.password))  # validate before the slow KDF
        if len(spec.payload) > capacity_bytes(spec.lane, w, h):
            raise StegoError("TOO_LARGE")
    pws = [spec.password for spec in lanes if spec.password is not None]
    if len(pws) == 2 and _same_password(pws[0], pws[1]):
        raise StegoError("SAME_PASSWORD")

    flat = cover.reshape(-1).copy()
    s_pub = public_slots(w, h)
    _, k_pub_pm = public_keys(w, h)
    salt_bits = np.unpackbits(np.frombuffer(salt, dtype=np.uint8))
    lsb_match(flat, slot_to_byte(s_pub), salt_bits, keystream_bits(k_pub_pm, SALT_BITS))
    bits_written = SALT_BITS
    if trace is not None:
        trace["s_pub"] = s_pub.tolist()
        trace["lanes"] = []

    for spec in sorted(lanes, key=lambda x: x.lane):
        if spec.password is not None:
            master = kdf.derive_master(spec.password, salt)
        else:
            if len(spec.master) != 32:
                raise StegoError("BAD_INPUT", "chaff master must be 32 bytes")
            master = bytearray(spec.master)
        keys = kdf.lane_keys(master, spec.lane)
        try:
            data = spec.payload
            header = build_header(spec.lane, len(data))
            hdr_ct = seal_header(keys.enc, salt, header)
            body_ct = seal_body(keys.enc, salt, header, data)
            bits = np.unpackbits(np.frombuffer(hdr_ct + body_ct, dtype=np.uint8))
            order = embedding_order(keys.perm, spec.lane, w, h, len(bits), s_pub)
            dbits = keystream_bits(keys.pm, len(bits))
            lsb_match(flat, slot_to_byte(order), bits, dbits)
            bits_written += len(bits)
            if trace is not None:
                trace["lanes"].append(
                    {
                        "lane": spec.lane,
                        "role": spec.role,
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
    diff_at = np.flatnonzero(flat != cover.reshape(-1))  # never alpha: lsb_match skips it
    d = flat[diff_at].astype(np.int64) - cover.reshape(-1)[diff_at].astype(np.int64)
    sse = float(np.dot(d, d))
    return EmbedResult(
        image=stego,
        changed_slots=len(diff_at),
        bits_written=bits_written,
        psnr=math.inf if sse == 0 else 10.0 * math.log10(255.0**2 * 3 * w * h / sse),
        fill=bits_written / (3 * w * h),
    )


def plan_lanes(
    width: int,
    height: int,
    password: str,
    payload: Payload,
    decoy: tuple[str, Payload] | None = None,
    compress: Compress = "auto",
    *,
    unsafe_chaff_master_for_tests: bytes | None = None,
    unsafe_chaff_payload_for_tests: bytes | None = None,
    lane_for_real: int | None = None,
) -> list[LaneSpec]:
    """Encode, pad and assign payloads to lanes (§5.2, §5.5); no crypto yet."""
    if compress not in ("auto", "never"):
        raise StegoError("BAD_INPUT", "compress must be 'auto' or 'never'")
    validate_dimensions(width, height)
    cap = capacity_bytes(2, width, height)
    if lane_for_real is None:
        lane_for_real = 1 + secrets.randbelow(2)
    if lane_for_real not in (1, 2):
        raise StegoError("BAD_INPUT", "lane_for_real must be 1 or 2")
    other = 3 - lane_for_real
    real = encode_payload(payload, compress)
    if len(real) > cap:
        raise StegoError("TOO_LARGE")

    if decoy is not None:
        if not (isinstance(decoy, tuple) and len(decoy) == 2):
            raise StegoError("BAD_INPUT", "decoy must be (password, payload)")
        d_pw, d_payload = decoy
        if _same_password(password, d_pw):
            raise StegoError("SAME_PASSWORD")
        fake = encode_payload(d_payload, compress)
        if len(fake) > cap:
            raise StegoError("TOO_LARGE")
        n = max(padded_length(len(real), cap), padded_length(len(fake), cap))
        return [
            LaneSpec(lane_for_real, pad_to(real, n), password=password, role="real"),
            LaneSpec(other, pad_to(fake, n), password=d_pw, role="decoy"),
        ]

    n = padded_length(len(real), cap)
    chaff_master = unsafe_chaff_master_for_tests or secrets.token_bytes(32)
    chaff = unsafe_chaff_payload_for_tests
    if chaff is None:
        chaff = secrets.token_bytes(n)
    if len(chaff) != n or len(chaff_master) != 32:
        raise StegoError("BAD_INPUT", "chaff payload/master has the wrong length")
    return [
        LaneSpec(lane_for_real, pad_to(real, n), password=password, role="real"),
        LaneSpec(other, bytes(chaff), master=bytes(chaff_master), role="chaff"),
    ]


def embed(
    cover: np.ndarray,
    password: str,
    payload: Payload,
    decoy: tuple[str, Payload] | None = None,
    compress: Compress = "auto",
    *,
    unsafe_fixed_salt_for_tests: bytes | None = None,
    unsafe_chaff_master_for_tests: bytes | None = None,
    unsafe_chaff_payload_for_tests: bytes | None = None,
    lane_for_real: int | None = None,
) -> EmbedResult:
    """Hide ``payload`` in ``cover`` under ``password``.

    Both lanes are always written: with ``decoy=(password2, payload2)`` the second
    lane holds the decoy (deniable mode), otherwise random chaff under a discarded
    random key. The ``unsafe_*_for_tests`` and ``lane_for_real`` arguments exist
    only for test vectors; a fixed salt reused with the same password breaks
    AES-GCM nonce uniqueness. Never expose them to users.
    """
    cover = as_rgba(cover)
    h, w = cover.shape[:2]
    lanes = plan_lanes(
        w,
        h,
        password,
        payload,
        decoy,
        compress,
        unsafe_chaff_master_for_tests=unsafe_chaff_master_for_tests,
        unsafe_chaff_payload_for_tests=unsafe_chaff_payload_for_tests,
        lane_for_real=lane_for_real,
    )
    salt = unsafe_fixed_salt_for_tests
    if salt is None:
        salt = secrets.token_bytes(16)
    return embed_raw(cover, lanes, salt)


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
    for lane in (1, 2):  # lane 0 is reserved and never tried (rev 2)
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
    "LaneSpec",
    "capacity",
    "embed",
    "embed_raw",
    "extract",
    "extract_raw",
    "extract_with_master",
    "parse_container",
    "plan_lanes",
    "lane_size",
    "payload_size",
]
