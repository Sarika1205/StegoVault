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
    pad_to,
    padded_length,
    safe_filename,
)
from stegovault.stealth import parse_container


def _container(kind=1, flags=0, orig_len=None, meta=b"", data=b"hello", stored=None, pad=b""):
    n = len(data) if orig_len is None else orig_len
    st = len(data) if stored is None else stored
    return bytes([kind, flags]) + n.to_bytes(4, "big") + st.to_bytes(4, "big") + meta + data + pad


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
    raw = encode_payload(Payload.from_text("hi"), "never")
    assert raw == bytes.fromhex("01000000000200000002") + b"hi"


def test_layout_file_uncompressed():
    raw = encode_payload(Payload.from_file("n.txt", "text/plain", b"abc"), "never")
    assert raw == (
        b"\x02\x00\x00\x00\x00\x03\x00\x00\x00\x03"
        + b"\x00\x05n.txt"
        + b"\x00\x0atext/plain"
        + b"abc"
    )


def test_zero_padding_is_accepted():
    raw = encode_payload(Payload.from_text("pad me"), "auto")
    assert decode_payload(pad_to(raw, 256)) == Payload.from_text("pad me")
    z = encode_payload(Payload.from_text("z" * 600), "auto")
    assert z[1] == 1 and decode_payload(pad_to(z, 300)).text == "z" * 600


@pytest.mark.parametrize(
    ("u", "cap", "expected"),
    [(0, 704, 256), (6, 704, 256), (256, 704, 256), (257, 704, 512), (512, 704, 512),
     (513, 704, 704), (704, 704, 704), (513, 4000, 768)],
)  # fmt: skip
def test_padded_length(u, cap, expected):
    assert padded_length(u, cap) == expected


def test_padded_length_rejects_over_capacity():
    with pytest.raises(StegoError) as e:
        padded_length(705, 704)
    assert e.value.code == "TOO_LARGE"


def test_padding_vectors(vectors):
    for case in vectors["primitives"]["padding"]["cases"]:
        assert padded_length(case["u"], case["cap"]) == case["padded"]


@pytest.mark.parametrize(
    ("raw", "safe"),
    [
        ("report.pdf", "report.pdf"),
        ("../../etc/passwd", "passwd"),
        ("..\\..\\Windows\\System32\\evil.dll", "evil.dll"),
        ("C:\\Users\\x\\Startup\\run.bat", "run.bat"),
        ("invoice\u202etxt.exe", "invoicetxt.exe"),
        ("a\u2066b\u200fc\ufeff.txt", "abc.txt"),
        ("bell\x07\x1b[31m.txt", "bell[31m.txt"),
        ("CON", "_CON"),
        ("nul.txt", "_nul.txt"),
        ("com1", "_com1"),
        ("  ...hidden. ", "hidden"),
        ("..", "revealed.bin"),
        ("", "revealed.bin"),
        ('a:b*c?d|e<f>g"h', "abcdefgh"),
        ("é" * 150, "é" * 100),
        ("Cafe\u0301.txt", "Caf\u00e9.txt"),
    ],
)
def test_safe_filename(raw, safe):
    assert safe_filename(raw) == safe


def test_safe_filename_never_escapes():
    import random

    rnd = random.Random(7)
    alphabet = "a./\\:\x00\u202e\u2066 ." + "CONnul"
    for _ in range(2000):
        name = "".join(rnd.choice(alphabet) for _ in range(rnd.randint(0, 20)))
        out = safe_filename(name)
        assert out and out not in (".", "..")
        assert "/" not in out and "\\" not in out and ":" not in out
        assert not out.startswith(".") and not out.endswith((".", " "))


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
    "short (old rev-1 header)": b"\x01\x00\x00\x00\x00\x02hi",
    "non-zero padding": _container(pad=b"\x00\x00\x01"),
    "stored length past end": _container(stored=6),
    "stored shorter than data, junk as padding": _container(stored=3),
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
    "deflate padded but stored too long": _container(
        flags=1, orig_len=3, data=deflate_raw(b"abc") + b"\x00\x00"
    ),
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
