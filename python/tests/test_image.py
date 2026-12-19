"""Image I/O: limits before decode, no colour management, metadata stripping."""

from __future__ import annotations

import io
import struct
import zlib

import numpy as np
import pytest
from conftest import noise
from PIL import Image, PngImagePlugin

from stegovault import StegoError
from stegovault.image import encode_png, load_rgba


def _chunk(kind: bytes, data: bytes) -> bytes:
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))


def _png_header_only(w: int, h: int) -> bytes:
    """A PNG whose IHDR claims w x h but whose pixel data is a few bytes."""
    ihdr = struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)
    idat = zlib.compress(b"\x00" * 64)
    return (
        b"\x89PNG\r\n\x1a\n" + _chunk(b"IHDR", ihdr) + _chunk(b"IDAT", idat) + _chunk(b"IEND", b"")
    )


def _code(fn) -> str:
    with pytest.raises(StegoError) as e:
        fn()
    return e.value.code


def test_png_roundtrip_rgb_and_rgba():
    img = noise(40, 30)
    png = encode_png(img)
    assert Image.open(io.BytesIO(png)).mode == "RGB"
    assert np.array_equal(load_rgba(png), img)
    img[0, 0, 3] = 7
    png = encode_png(img)
    assert Image.open(io.BytesIO(png)).mode == "RGBA"
    assert np.array_equal(load_rgba(png), img)


def test_output_has_no_ancillary_chunks():
    png = encode_png(noise(20, 20))
    pos, kinds = 8, []
    while pos < len(png):
        (n,) = struct.unpack(">I", png[pos : pos + 4])
        kinds.append(png[pos + 4 : pos + 8])
        pos += 12 + n
    assert set(kinds) <= {b"IHDR", b"IDAT", b"IEND"}


def test_huge_dimensions_rejected_from_header_alone():
    """A 60 000 x 60 000 claim is refused before any pixel buffer is allocated."""
    assert _code(lambda: load_rgba(_png_header_only(60_000, 60_000))) == "IMAGE_TOO_LARGE"
    assert _code(lambda: load_rgba(_png_header_only(10_001, 5_000))) == "IMAGE_TOO_LARGE"


def test_decompression_bomb_png_rejected():
    """~50 KB of zeros that would inflate to 3.6 GB of pixels."""
    w = h = 35_000
    raw = zlib.compressobj(9)
    row = b"\x00" * (1 + 3 * w)
    data = b"".join(raw.compress(row) for _ in range(50)) + raw.flush()
    ihdr = struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)
    bomb = (
        b"\x89PNG\r\n\x1a\n" + _chunk(b"IHDR", ihdr) + _chunk(b"IDAT", data) + _chunk(b"IEND", b"")
    )
    assert len(bomb) < 200_000
    assert _code(lambda: load_rgba(bomb)) == "IMAGE_TOO_LARGE"


def test_too_small_and_garbage():
    small = io.BytesIO()
    Image.new("RGB", (15, 40)).save(small, "PNG")
    assert _code(lambda: load_rgba(small.getvalue())) == "IMAGE_TOO_SMALL"
    assert _code(lambda: load_rgba(b"not an image at all")) == "UNSUPPORTED_FORMAT"
    assert _code(lambda: load_rgba(_png_header_only(32, 32))) == "UNSUPPORTED_FORMAT"  # truncated


def test_icc_profile_is_not_applied():
    img = noise(24, 24)[..., :3].copy()
    buf = io.BytesIO()
    fake_icc = b"\x00" * 128  # never interpreted: we read raw samples
    info = PngImagePlugin.PngInfo()
    info.add_text("Comment", "metadata that must not survive")
    Image.fromarray(img).save(buf, "PNG", icc_profile=fake_icc, pnginfo=info)
    out = load_rgba(buf.getvalue())
    assert np.array_equal(out[..., :3], img)
    assert b"iCCP" not in encode_png(out) and b"tEXt" not in encode_png(out)


def test_16bit_grey_uses_high_byte():
    grey = (np.arange(32 * 32, dtype=np.uint32).reshape(32, 32) * 61).astype(np.uint16)
    buf = io.BytesIO()
    Image.fromarray(grey).save(buf, "PNG")
    out = load_rgba(buf.getvalue())
    assert np.array_equal(out[..., 0], (grey >> 8).astype(np.uint8))
    assert np.all(out[..., 3] == 255)


def test_palette_with_transparency_and_grey():
    p = Image.new("P", (20, 20))
    p.putpalette([0, 0, 0, 255, 0, 0] + [0] * 762)
    p.putpixel((0, 0), 1)
    p.info["transparency"] = 0
    buf = io.BytesIO()
    p.save(buf, "PNG", transparency=0)
    out = load_rgba(buf.getvalue())
    assert tuple(out[0, 0]) == (255, 0, 0, 255) and out[5, 5, 3] == 0
    buf = io.BytesIO()
    Image.new("L", (20, 20), 77).save(buf, "PNG")
    assert tuple(load_rgba(buf.getvalue())[3, 3]) == (77, 77, 77, 255)


def test_bmp_and_lossless_webp_inputs(tmp_path):
    img = noise(32, 32)[..., :3].copy()
    Image.fromarray(img).save(tmp_path / "x.bmp")
    assert np.array_equal(load_rgba(tmp_path / "x.bmp")[..., :3], img)
    try:
        Image.fromarray(img).save(tmp_path / "x.webp", lossless=True)
    except (OSError, KeyError):
        pytest.skip("Pillow built without WebP")
    assert np.array_equal(load_rgba(tmp_path / "x.webp")[..., :3], img)
