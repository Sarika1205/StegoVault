"""Header and AEAD framing for stealth format v2 (FORMAT.md §5.4)."""

from __future__ import annotations

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

MAGIC = b"SV"
VERSION = 0x02
MODE_STEALTH = 0x01
HEADER_LEN = 16
HEADER_CT_LEN = 32
TAG_LEN = 16

NONCE_HDR = bytes(11) + b"\x01"
NONCE_BODY = bytes(11) + b"\x02"
AAD_HDR = b"SV2H"
AAD_BODY = b"SV2B"


class HeaderError(ValueError):
    """Internal: header failed authentication or validation."""


def build_header(lane: int, payload_len: int) -> bytes:
    body_len = payload_len + TAG_LEN
    return (
        MAGIC
        + bytes([VERSION, lane, MODE_STEALTH, 0, 0, 0])
        + body_len.to_bytes(4, "big")
        + bytes(4)
    )


def parse_header(header: bytes, lane: int, max_body_len: int) -> int:
    """Validate a decrypted header for ``lane``; return ``body_len``."""
    if len(header) != HEADER_LEN:
        raise HeaderError
    if header[0:2] != MAGIC or header[2] != VERSION or header[3] != lane:
        raise HeaderError
    if header[4] != MODE_STEALTH or header[5:8] != bytes(3) or header[12:16] != bytes(4):
        raise HeaderError
    body_len = int.from_bytes(header[8:12], "big")
    if body_len < TAG_LEN or body_len > max_body_len:
        raise HeaderError
    return body_len


def seal_header(k_enc: bytes | bytearray, salt: bytes, header: bytes) -> bytes:
    return AESGCM(bytes(k_enc)).encrypt(NONCE_HDR, header, AAD_HDR + salt)


def seal_body(k_enc: bytes | bytearray, salt: bytes, header: bytes, payload: bytes) -> bytes:
    return AESGCM(bytes(k_enc)).encrypt(NONCE_BODY, payload, AAD_BODY + salt + header)


def open_header(k_enc: bytes | bytearray, salt: bytes, hdr_ct: bytes) -> bytes:
    try:
        return AESGCM(bytes(k_enc)).decrypt(NONCE_HDR, hdr_ct, AAD_HDR + salt)
    except InvalidTag:
        raise HeaderError from None


def open_body(k_enc: bytes | bytearray, salt: bytes, header: bytes, body_ct: bytes) -> bytes:
    try:
        return AESGCM(bytes(k_enc)).decrypt(NONCE_BODY, body_ct, AAD_BODY + salt + header)
    except InvalidTag:
        raise HeaderError from None
