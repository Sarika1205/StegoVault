"""Payload container (§5.5) including the decompression-bomb guard."""

from __future__ import annotations

import pytest

from stegovault import Payload, StegoError
from stegovault.payload import (
    MAX_DATA,
    MalformedPayload,
    decode_payload,
    deflate_raw,
    encode_payload,
)
from stegovault.stealth import parse_container


def _container(kind=1, flags=0, orig_len=None, meta=b"", data=b"hello"):
    n = len(data) if orig_len is None else orig_len
    return bytes([kind, flags]) + n.to_bytes(4, "big") + meta + data


@pytest.mark.parametrize("compress", ["auto", "never"])
@pytest.mark.parametrize(
    "payload",
    [
        Payload.from_text(""),
        Payload.from_text("plain ascii"),
        Payload.from_text("மறைக்கப்பட்ட செய்தி 🗝️ " * 10),
        Payload.from_file("a.bin", "application/octet-stream", bytes(range(256)) * 3),
        Payload.from_file("", "", b""),
        Payload.from_file("ü" * 127, "text/plain; charset=utf-8", b"x"),
    ],
)
def test_roundtrip(payload, compress):
    assert decode_payload(encode_payload(payload, compress)) == payload


def test_layout_text_uncompressed():
    assert encode_payload(Payload.from_text("hi"), "never") == bytes.fromhex("010000000002") + b"hi"


def test_layout_file_uncompressed():
    raw = encode_payload(Payload.from_file("n.txt", "text/plain", b"abc"), "never")
    assert raw == (
        b"\x02\x00\x00\x00\x00\x03" + b"\x00\x05n.txt" + b"\x00\x0atext/plain" + b"abc"
    )


def test_auto_compresses_only_when_smaller():
    rep = encode_payload(Payload.from_text("a" * 500), "auto")
    assert rep[1] == 1 and len(rep) < 100
    short = encode_payload(Payload.from_text("xq"), "auto")
    assert short[1] == 0


@pytest.mark.parametrize(
    ("payload", "code"),
    [
        (Payload.from_file("x" * 256, "a/b", b""), "BAD_INPUT"),
        (Payload.from_file("ok", "é/b", b""), "BAD_INPUT"),
        (Payload.from_file("ok", "a" * 128, b""), "BAD_INPUT"),
        (Payload.from_text("bad \ud800"), "BAD_INPUT"),
        (Payload(kind="text"), "BAD_INPUT"),
    ],
)
def test_encode_rejects_invalid(payload, code):
    with pytest.raises(StegoError) as e:
        encode_payload(payload)
    assert e.value.code == code


def test_encode_rejects_over_64mib():
    with pytest.raises(StegoError) as e:
        encode_payload(Payload.from_file("big", "a/b", bytes(MAX_DATA + 1)), "never")
    assert e.value.code == "TOO_LARGE"


BOMB = deflate_raw(bytes(10_000_000))  # ~10 KB that inflates to 10 MB

MALFORMED = {
    "empty": b"",
    "short": b"\x01\x00\x00\x00",
    "unknown kind": _container(kind=3),
    "kind zero": _container(kind=0),
    "reserved flag": _container(flags=2),
    "length mismatch": _container(orig_len=4),
    "declared too large": _container(orig_len=MAX_DATA + 1),
    "bad utf8 text": _container(data=b"\xff\xfe"),
    "file truncated name": _container(kind=2, meta=b"\x00\x10ab", data=b""),
    "file name too long": _container(kind=2, meta=b"\x01\x00" + b"a" * 256 + b"\x00\x00", data=b""),
    "file mime too long": _container(kind=2, meta=b"\x00\x00\x00\x80" + b"a" * 128, data=b""),
    "file mime non-ascii": _container(kind=2, meta=b"\x00\x00\x00\x02\xc3\xa9", data=b""),
    "file bad utf8 name": _container(kind=2, meta=b"\x00\x01\xff\x00\x00", data=b""),
    "deflate garbage": _container(flags=1, orig_len=5, data=b"\xff\xff\xff"),
    "deflate truncated": _container(flags=1, orig_len=1000, data=deflate_raw(b"a" * 1000)[:-2]),
    "deflate trailing junk": _container(flags=1, orig_len=3, data=deflate_raw(b"abc") + b"!"),
    "deflate shorter than declared": _container(flags=1, orig_len=4, data=deflate_raw(b"abc")),
    "bomb: declares 100 bytes": _container(flags=1, orig_len=100, data=BOMB),
    "bomb: declared over cap": _container(flags=1, orig_len=MAX_DATA + 1, data=BOMB),
}


@pytest.mark.parametrize("name", list(MALFORMED))
def test_malformed_containers_rejected(name):
    with pytest.raises(MalformedPayload):
        decode_payload(MALFORMED[name])
    with pytest.raises(StegoError) as e:
        parse_container(MALFORMED[name])
    assert e.value.code == "NO_MESSAGE"


def test_bomb_guard_caps_output():
    """Inflating stops at declared length + 1: the 10 MB bomb never materialises."""
    import tracemalloc

    tracemalloc.start()
    with pytest.raises(MalformedPayload):
        decode_payload(_container(flags=1, orig_len=100, data=BOMB))
    _, peak = tracemalloc.get_traced_memory()
    tracemalloc.stop()
    assert peak < 2_000_000
