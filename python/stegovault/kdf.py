"""Password -> keys (FORMAT.md §4.4).

Keys are kept in ``bytearray`` objects so callers can wipe them. CPython's
``hashlib``/``hmac``/``cryptography`` return immutable ``bytes`` internally, so
wiping is best-effort: we zero every buffer we own and drop references to the
rest as early as possible.
"""

from __future__ import annotations

import hashlib
import hmac
import unicodedata
from dataclasses import dataclass

from .errors import StegoError

SCRYPT_N = 1 << 17
SCRYPT_R = 8
SCRYPT_P = 1
SCRYPT_MAXMEM = 256 * 1024 * 1024
MAX_PASSWORD_BYTES = 1024

INFO_ENC = b"StegoVault/v2/enc/"
INFO_PERM = b"StegoVault/v2/perm/"
INFO_PM = b"StegoVault/v2/pm/"


def wipe(buf: bytearray | None) -> None:
    """Zero a mutable buffer in place."""
    if buf is not None:
        for i in range(len(buf)):
            buf[i] = 0


def password_bytes(password: str) -> bytearray:
    """``UTF-8(NFC(password))``; 1..1024 bytes, else ``BAD_INPUT``.

    Strings containing lone surrogates cannot be encoded and are rejected.
    """
    if not isinstance(password, str):
        raise StegoError("BAD_INPUT", "password must be a string")
    try:
        p = bytearray(unicodedata.normalize("NFC", password).encode("utf-8"))
    except UnicodeEncodeError:
        raise StegoError("BAD_INPUT", "password is not valid Unicode") from None
    if not 1 <= len(p) <= MAX_PASSWORD_BYTES:
        wipe(p)
        raise StegoError("BAD_INPUT", "password must be 1 to 1024 bytes")
    return p


def scrypt_master(pw: bytes | bytearray, salt: bytes) -> bytearray:
    """``master = scrypt(P, salt, N=2^17, r=8, p=1, dkLen=32)``."""
    if len(salt) != 16:
        raise ValueError("salt must be 16 bytes")
    return bytearray(
        hashlib.scrypt(
            bytes(pw),
            salt=bytes(salt),
            n=SCRYPT_N,
            r=SCRYPT_R,
            p=SCRYPT_P,
            maxmem=SCRYPT_MAXMEM,
            dklen=32,
        )
    )


def derive_master(password: str, salt: bytes) -> bytearray:
    pw = password_bytes(password)
    try:
        return scrypt_master(pw, salt)
    finally:
        wipe(pw)


def hkdf32(master: bytes | bytearray, info: bytes) -> bytearray:
    """HKDF-SHA256 with a 32-zero-byte salt and L = 32 (one expand block)."""
    prk = hmac.new(bytes(32), bytes(master), hashlib.sha256).digest()
    return bytearray(hmac.new(prk, info + b"\x01", hashlib.sha256).digest())


@dataclass
class LaneKeys:
    enc: bytearray
    perm: bytearray
    pm: bytearray

    def wipe(self) -> None:
        wipe(self.enc)
        wipe(self.perm)
        wipe(self.pm)


def lane_keys(master: bytes | bytearray, lane: int) -> LaneKeys:
    if lane not in (1, 2):
        raise ValueError("lane must be 1 or 2 (lane 0 is reserved)")
    tag = bytes([lane])
    return LaneKeys(
        enc=hkdf32(master, INFO_ENC + tag),
        perm=hkdf32(master, INFO_PERM + tag),
        pm=hkdf32(master, INFO_PM + tag),
    )
