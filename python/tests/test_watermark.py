"""Robust watermark tests (python/stegovault/watermark.py). TS twin: packages/core/test/watermark."""

import io
import json
import os

import numpy as np
import pytest
from PIL import Image

from stegovault import watermark as wm

FIX = os.path.join(os.path.dirname(__file__), "..", "..", "packages", "core", "test", "watermark", "fixtures")
ID = b"SV-0042!"


def cover(seed, h=360, w=480):
    rng = np.random.default_rng(seed)
    yy, xx = np.mgrid[0:h, 0:w] / max(h, w)
    img = np.zeros((h, w, 3))
    for c in range(3):
        img[..., c] = 50 + 140 * (rng.random() * xx + rng.random() * yy) + 25 * np.sin(9 * xx * rng.random() + 7 * yy)
    img += rng.normal(0, 3, img.shape)
    out = np.full((h, w, 4), 255, dtype=np.uint8)
    out[..., :3] = np.clip(np.floor(img + 0.5), 0, 255)
    return out


def jpeg(a, q):
    b = io.BytesIO()
    Image.fromarray(a[..., :3]).save(b, "JPEG", quality=q)
    return np.asarray(Image.open(b).convert("RGBA"))


def resize(a, f):
    im = Image.fromarray(a[..., :3])
    return np.asarray(im.resize((round(im.width * f), round(im.height * f)), Image.LANCZOS).convert("RGBA"))


def load(name):
    return np.asarray(Image.open(os.path.join(FIX, name)).convert("RGBA"))


def test_ecc_primitives():
    assert wm._crc16(b"123456789") == 0x29B1
    bits = wm._message_bits(b"\x01\x02\x03")
    code = np.asarray(wm._conv_encode(bits), dtype=np.float64) * 2 - 1
    assert code.size == wm.CODED_BITS == 282
    code[::9] *= -1
    assert wm._viterbi(code) == bits


def test_round_trip_and_psnr():
    c = cover(1)
    before = c.copy()
    marked, psnr, verified = wm.watermark_embed(c, "owner key", ID)
    assert (c == before).all()
    assert psnr > 38 and verified
    assert (marked[..., 3] == 255).all()
    d = wm.watermark_detect(marked, "owner key")
    assert d["found"] and d["id"] == ID and d["confidence"] > 0.9


@pytest.mark.parametrize(
    "name,attack",
    [
        ("jpeg75", lambda a: jpeg(a, 75)),
        ("jpeg50", lambda a: jpeg(a, 50)),
        ("half", lambda a: resize(a, 0.5)),
        ("double", lambda a: resize(a, 2.0)),
        ("0.75+jpeg75", lambda a: jpeg(resize(a, 0.75), 75)),
    ],
)
def test_survives(name, attack):
    marked, _, _ = wm.watermark_embed(cover(2), "owner key", ID)
    d = wm.watermark_detect(attack(marked), "owner key")
    assert d["found"], name
    assert d["id"] == ID


def test_rgb_input_and_short_ids():
    c = cover(3, 192, 256)[..., :3].copy()
    for n in range(1, 9):
        marked, _, _ = wm.watermark_embed(c, f"k{n}", ID[:n])
        assert marked.shape == c.shape
        assert wm.watermark_detect(marked, f"k{n}")["id"] == ID[:n]


def test_no_false_positives():
    for s in range(10):
        c = cover(100 + s, 240, 320)
        d = wm.watermark_detect(c, f"random {s}")
        assert not d["found"] and d["id"] is None and d["rho"] < 0.7
    marked, _, _ = wm.watermark_embed(cover(5), "right key", ID)
    for s in range(4):
        d = wm.watermark_detect(marked, f"wrong {s}")
        assert not d["found"] and d["confidence"] < 0.5


def test_validation():
    with pytest.raises(wm.WatermarkError) as e:
        wm.watermark_embed(np.zeros((32, 32, 4), np.uint8), "k", ID)
    assert e.value.code == "IMAGE_TOO_SMALL"
    c = cover(4, 128, 128)
    for bad in (b"", b"123456789"):
        with pytest.raises(wm.WatermarkError):
            wm.watermark_embed(c, "k", bad)
    with pytest.raises(wm.WatermarkError):
        wm.watermark_embed(c, "", ID)
    with pytest.raises(wm.WatermarkError):
        wm.watermark_embed(c, "k", ID, strength=0)
    with pytest.raises(wm.WatermarkError):
        wm.watermark_detect(np.zeros((100, 100), np.uint8), "k")


def test_python_fixture_is_reproducible():
    with open(os.path.join(FIX, "expected.json"), encoding="utf-8") as f:
        exp = json.load(f)
    marked, psnr, _ = wm.watermark_embed(load("cover.png"), exp["key"], bytes.fromhex(exp["id_hex"]))
    assert (marked == load("py_marked.png")).all()
    assert psnr == pytest.approx(exp["psnr"], abs=1e-9)


def test_detects_ts_marked_fixture():
    """ts_marked.png is produced by the TS implementation (packages/core/test/watermark)."""
    ts = load("ts_marked.png")
    d = wm.watermark_detect(ts, "ts fixture key")
    assert d["found"] and d["id"] == b"TS-0001"
    d = wm.watermark_detect(jpeg(resize(ts, 0.75), 75), "ts fixture key")
    assert d["found"] and d["id"] == b"TS-0001"
    py, _, _ = wm.watermark_embed(load("cover.png"), "ts fixture key", b"TS-0001", strength=1.5)
    assert (py == ts).all()  # byte-identical across languages


def test_nfc_key_equivalence():
    marked, _, _ = wm.watermark_embed(cover(6, 128, 160), "caf\u00e9", ID)
    assert wm.watermark_detect(marked, "cafe\u0301")["id"] == ID
