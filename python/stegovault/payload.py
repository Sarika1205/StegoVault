"""Payload container (FORMAT.md §5.5, revision 2).

```
kind u8 | flags u8 | orig_len u32be | stored_len u32be
  | [file: u16be name_len, name, u16be mime_len, mime] | DATA (stored_len) | zero PADDING
```
"""

from __future__ import annotations

import re
import unicodedata
import zlib
from dataclasses import dataclass, field
from typing import Literal

from .errors import StegoError

KIND_TEXT = 0x01
KIND_FILE = 0x02
FLAG_DEFLATE = 0x01
MAX_DATA = 64 * 1024 * 1024
MAX_NAME = 255
MAX_MIME = 127

Compress = Literal["auto", "never", "always"]


class MalformedPayload(ValueError):
    """Internal: an authenticated body that is not a valid container."""


@dataclass(frozen=True)
class Payload:
    """A hidden message: either text or a file."""

    kind: Literal["text", "file"]
    text: str | None = None
    name: str | None = None
    mime: str | None = None
    data: bytes = field(default=b"", repr=False)

    @classmethod
    def from_text(cls, text: str) -> Payload:
        return cls(kind="text", text=text)

    @classmethod
    def from_file(cls, name: str, mime: str, data: bytes) -> Payload:
        return cls(kind="file", name=name, mime=mime, data=bytes(data))


def _is_mime_ascii(mime: str) -> bool:
    return all(0x20 <= ord(ch) < 0x7F for ch in mime)


def deflate_raw(data: bytes) -> bytes:
    c = zlib.compressobj(9, zlib.DEFLATED, -15, 9)
    return c.compress(data) + c.flush()


def inflate_raw(data: bytes, expected_len: int) -> bytes:
    """Inflate with an output cap (decompression-bomb guard)."""
    d = zlib.decompressobj(-15)
    try:
        out = d.decompress(data, expected_len + 1)
    except zlib.error:
        raise MalformedPayload("bad deflate stream") from None
    if len(out) != expected_len or not d.eof or d.unconsumed_tail or d.unused_data:
        raise MalformedPayload("inflated length mismatch")
    return out


def encode_payload(p: Payload, compress: Compress = "auto") -> bytes:
    """Serialise ``p`` to the container bytes (the body plaintext)."""
    if compress not in ("auto", "never", "always"):
        raise StegoError("BAD_INPUT", "compress must be 'auto' or 'never'")
    if p.kind == "text":
        if not isinstance(p.text, str):
            raise StegoError("BAD_INPUT", "text payload needs text")
        try:
            data = p.text.encode("utf-8")
        except UnicodeEncodeError:
            raise StegoError("BAD_INPUT", "text is not valid Unicode") from None
        meta = b""
        kind = KIND_TEXT
    elif p.kind == "file":
        if p.name is None or p.mime is None:
            raise StegoError("BAD_INPUT", "file payload needs name and mime")
        try:
            name = p.name.encode("utf-8")
        except UnicodeEncodeError:
            raise StegoError("BAD_INPUT", "file name is not valid Unicode") from None
        if len(name) > MAX_NAME:
            raise StegoError("BAD_INPUT", "file name longer than 255 bytes")
        if len(p.mime) > MAX_MIME or not _is_mime_ascii(p.mime):
            raise StegoError("BAD_INPUT", "mime must be printable ASCII, at most 127 bytes")
        mime = p.mime.encode("ascii")
        data = bytes(p.data)
        meta = len(name).to_bytes(2, "big") + name + len(mime).to_bytes(2, "big") + mime
        kind = KIND_FILE
    else:
        raise StegoError("BAD_INPUT", "unknown payload kind")
    if len(data) > MAX_DATA:
        raise StegoError("TOO_LARGE", "payload data larger than 64 MiB")

    flags = 0
    body = data
    if compress != "never" and data:
        z = deflate_raw(data)
        if compress == "always" or len(z) < len(data):
            flags |= FLAG_DEFLATE
            body = z
    return (
        bytes([kind, flags])
        + len(data).to_bytes(4, "big")
        + len(body).to_bytes(4, "big")
        + meta
        + body
    )


PAD_QUANTUM = 256


def padded_length(unpadded: int, cap: int) -> int:
    """``pad(u) = max(256, ceil(u/256)*256)`` capped at ``cap`` (requires ``u <= cap``)."""
    if unpadded > cap:
        raise StegoError("TOO_LARGE")
    q = -(-unpadded // PAD_QUANTUM) * PAD_QUANTUM
    return min(max(PAD_QUANTUM, q), cap)


def pad_to(container: bytes, length: int) -> bytes:
    if len(container) > length:
        raise ValueError("container longer than padded length")
    return container + bytes(length - len(container))


_BIDI_AND_INVISIBLE = re.compile(
    "[\u200b-\u200f\u202a-\u202e\u2060-\u2069\u061c\ufeff\ufff9-\ufffb]"
)
_WIN_RESERVED = re.compile(
    r"^(con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3]|conin\$|conout\$)(\..*)?$",
    re.IGNORECASE,
)
_WIN_FORBIDDEN = set('<>:"/\\|?*')


def safe_filename(name: str | None, default: str = "revealed.bin") -> str:
    """Reduce an untrusted embedded file name to one safe path component (§5.5).

    Strips directories, control / format / bidi characters and Windows-forbidden
    characters, trims dots and spaces, defuses Windows-reserved device names and
    limits the result to 200 UTF-8 bytes. Never returns '', '.', or '..'.
    """
    name = unicodedata.normalize("NFC", name or "")
    name = name.replace("\\", "/").split("/")[-1]
    name = _BIDI_AND_INVISIBLE.sub("", name)
    name = "".join(
        ch
        for ch in name
        if ch not in _WIN_FORBIDDEN
        and unicodedata.category(ch) not in ("Cc", "Cf", "Cs", "Zl", "Zp")
    )
    name = name.strip(" .")
    if _WIN_RESERVED.match(name):
        name = "_" + name
    while len(name.encode("utf-8")) > 200:
        name = name[:-1].rstrip(" .")
    return name or default


def decode_payload(buf: bytes) -> Payload:
    """Parse container bytes; raises :class:`MalformedPayload` on any defect."""
    if len(buf) < 10:
        raise MalformedPayload("short")
    kind, flags = buf[0], buf[1]
    orig_len = int.from_bytes(buf[2:6], "big")
    stored_len = int.from_bytes(buf[6:10], "big")
    if flags & ~FLAG_DEFLATE:
        raise MalformedPayload("reserved flags")
    if orig_len > MAX_DATA:
        raise MalformedPayload("declared length too large")
    pos = 10
    name = mime = None
    if kind == KIND_FILE:
        if len(buf) < pos + 2:
            raise MalformedPayload("short")
        nlen = int.from_bytes(buf[pos : pos + 2], "big")
        pos += 2
        if nlen > MAX_NAME or len(buf) < pos + nlen + 2:
            raise MalformedPayload("bad name")
        try:
            name = buf[pos : pos + nlen].decode("utf-8")
        except UnicodeDecodeError:
            raise MalformedPayload("bad name") from None
        pos += nlen
        mlen = int.from_bytes(buf[pos : pos + 2], "big")
        pos += 2
        if mlen > MAX_MIME or len(buf) < pos + mlen:
            raise MalformedPayload("bad mime")
        try:
            mime = buf[pos : pos + mlen].decode("ascii")
        except UnicodeDecodeError:
            raise MalformedPayload("bad mime") from None
        if not _is_mime_ascii(mime):
            raise MalformedPayload("bad mime")
        pos += mlen
    elif kind != KIND_TEXT:
        raise MalformedPayload("unknown kind")

    if len(buf) - pos < stored_len:
        raise MalformedPayload("stored length exceeds payload")
    raw = bytes(buf[pos : pos + stored_len])
    if any(buf[pos + stored_len :]):
        raise MalformedPayload("non-zero padding")
    if flags & FLAG_DEFLATE:
        data = inflate_raw(raw, orig_len)
    else:
        if len(raw) != orig_len:
            raise MalformedPayload("length mismatch")
        data = raw

    if kind == KIND_TEXT:
        try:
            return Payload(kind="text", text=data.decode("utf-8"))
        except UnicodeDecodeError:
            raise MalformedPayload("text is not UTF-8") from None
    return Payload(kind="file", name=name, mime=mime, data=data)
