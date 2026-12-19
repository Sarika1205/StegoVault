"""Seeded fuzz loops over every parser that sees untrusted bytes.

The invariant: only ``StegoError`` (or a valid result) ever escapes. Iteration
counts default to 2000 and scale with env ``STEGOVAULT_FUZZ_ITERS`` (CI's
time-boxed fuzz job sets 20000). ``hypothesis`` is not used (blocked locally).

The decode-path fuzzers *encrypt* their mutated plaintexts with valid keys, so
the malformed headers/containers get past AES-GCM and actually reach the
parsers — which is what an attacker who knows the password could do.
"""

from __future__ import annotations

import io
import os
import random

import numpy as np
import pytest
from conftest import noise

from stegovault import StegoError, kdf
from stegovault.format import (
    HeaderError,
    build_header,
    parse_header,
    seal_body,
    seal_header,
)
from stegovault.image import encode_png, load_rgba
from stegovault.layout import capacity_bytes, embedding_order, public_slots, slot_to_byte
from stegovault.payload import Payload, deflate_raw, encode_payload, pad_to, safe_filename
from stegovault.prng import keystream_bits
from stegovault.stealth import (
    LaneSpec,
    embed_raw,
    extract_with_master,
    lsb_match,
    parse_container,
)

# Pillow warns (UserWarning) about corrupt TIFF/EXIF data while we feed it garbage.
pytestmark = pytest.mark.filterwarnings("ignore::UserWarning")

ITERS = int(os.environ.get("STEGOVAULT_FUZZ_ITERS", "2000"))
MASTER = bytes(range(32))
SALT = bytes(range(16))


def _mutate(rnd: random.Random, data: bytes) -> bytes:
    b = bytearray(data)
    for _ in range(rnd.randint(1, 4)):
        op = rnd.randrange(6)
        if op == 0 and b:  # flip a bit
            i = rnd.randrange(len(b))
            b[i] ^= 1 << rnd.randrange(8)
        elif op == 1 and b:  # random byte
            b[rnd.randrange(len(b))] = rnd.randrange(256)
        elif op == 2:  # insert
            b[rnd.randint(0, len(b)) : rnd.randint(0, len(b))] = rnd.randbytes(rnd.randint(0, 8))
        elif op == 3 and b:  # truncate
            del b[rnd.randrange(len(b)) :]
        elif op == 4:  # interesting u32 at a header offset
            if len(b) >= 10:
                off = rnd.choice([2, 6])
                b[off : off + 4] = rnd.choice(
                    [0, 1, 0xFF, 0xFFFF, 0x7FFFFFFF, 0xFFFFFFFF, 64 << 20, (64 << 20) + 1]
                ).to_bytes(4, "big")
        else:  # extend with zeros or junk
            b += bytes(rnd.randint(0, 16)) if rnd.random() < 0.5 else rnd.randbytes(4)
    return bytes(b)


def _seeds() -> list[bytes]:
    return [
        encode_payload(Payload.from_text("hello fuzz"), "never"),
        encode_payload(Payload.from_text("compress me " * 20), "auto"),
        encode_payload(Payload.from_file("a/b\\c.txt", "text/plain", b"\x00\xff" * 30), "auto"),
        pad_to(encode_payload(Payload.from_text("padded"), "never"), 256),
        b"\x01\x01"
        + (10**6).to_bytes(4, "big")
        + (20).to_bytes(4, "big")
        + deflate_raw(bytes(10**6))[:20],
    ]


def test_fuzz_payload_container():
    rnd = random.Random(0xC0FFEE)
    seeds = _seeds()
    ok = 0
    for _ in range(ITERS):
        data = (
            _mutate(rnd, rnd.choice(seeds))
            if rnd.random() < 0.9
            else rnd.randbytes(rnd.randint(0, 64))
        )
        try:
            p = parse_container(data)
        except StegoError as e:
            assert e.code == "NO_MESSAGE"
            continue
        ok += 1
        assert p.kind in ("text", "file")
        if p.kind == "file":
            name = safe_filename(p.name)
            assert "/" not in name and "\\" not in name and name not in ("", ".", "..")
    assert ok > 0  # some mutations (e.g. padding growth) are still valid


def test_fuzz_header_parser():
    rnd = random.Random(0x5EED)
    base = build_header(1, 300)
    for _ in range(ITERS):
        hdr = _mutate(rnd, base) if rnd.random() < 0.8 else rnd.randbytes(16)
        lane = rnd.choice([1, 2])
        try:
            body_len = parse_header(hdr, lane, 1000)
        except HeaderError:
            continue
        assert 16 <= body_len <= 1000 and hdr[3] == lane and hdr[:2] == b"SV"


def _write_lane(img: np.ndarray, lane: int, header: bytes, payload: bytes) -> np.ndarray:
    """Encrypt arbitrary header/payload bytes with valid keys and embed them."""
    h, w = img.shape[:2]
    flat = img.reshape(-1).copy()
    keys = kdf.lane_keys(MASTER, lane)
    stream = seal_header(keys.enc, SALT, header) + seal_body(keys.enc, SALT, header, payload)
    bits = np.unpackbits(np.frombuffer(stream, dtype=np.uint8))
    n = min(len(bits), capacity_bytes(lane, w, h) * 8 + 384)
    order = embedding_order(keys.perm, lane, w, h, n, public_slots(w, h))
    lsb_match(flat, slot_to_byte(order), bits[:n], keystream_bits(keys.pm, n))
    return flat.reshape(img.shape)


@pytest.fixture(scope="module")
def stego_base() -> np.ndarray:
    lanes = [
        LaneSpec(1, pad_to(encode_payload(Payload.from_text("x")), 256), master=MASTER),
        LaneSpec(2, bytes(256), master=bytes(32)),
    ]
    return embed_raw(noise(48, 48, 1), lanes, SALT).image


def test_fuzz_authenticated_decode_path(stego_base):
    """Mutated headers and containers that pass AES-GCM must still fail cleanly."""
    rnd = random.Random(0xDEC0DE)
    seeds = _seeds()
    iters = max(200, ITERS // 4)  # each iteration embeds + extracts (~1 ms)
    for _ in range(iters):
        lane = rnd.choice([1, 2])
        payload = _mutate(rnd, rnd.choice(seeds))[:200]
        header = build_header(lane, len(payload))
        if rnd.random() < 0.5:
            header = _mutate(rnd, header)[:16].ljust(16, b"\x00")
        img = _write_lane(stego_base, lane, header, payload)
        try:
            data = extract_with_master(img, MASTER)
            parse_container(data)
        except StegoError as e:
            assert e.code == "NO_MESSAGE"


def test_fuzz_random_bit_flips_in_stego(stego_base):
    rnd = random.Random(0xF11F)
    flat_len = stego_base.size
    for _ in range(max(200, ITERS // 10)):
        img = stego_base.copy()
        f = img.reshape(-1)
        for _ in range(rnd.randint(1, 6)):
            f[rnd.randrange(flat_len)] ^= 1
        try:
            extract_with_master(img, MASTER)
        except StegoError as e:
            assert e.code == "NO_MESSAGE"


def test_fuzz_image_loader():
    rnd = random.Random(0x1A6E)
    seeds = [encode_png(noise(20, 20, 3))]
    for fmt in ("BMP", "GIF", "TIFF"):
        from PIL import Image

        buf = io.BytesIO()
        Image.fromarray(noise(20, 20, 4)[..., :3].copy()).save(buf, fmt)
        seeds.append(buf.getvalue())
    for _ in range(max(300, ITERS // 4)):
        data = _mutate(rnd, rnd.choice(seeds))
        try:
            img = load_rgba(data)
        except StegoError as e:
            assert e.code in ("UNSUPPORTED_FORMAT", "IMAGE_TOO_LARGE", "IMAGE_TOO_SMALL")
            continue
        assert img.dtype == np.uint8 and img.ndim == 3 and img.shape[2] == 4
