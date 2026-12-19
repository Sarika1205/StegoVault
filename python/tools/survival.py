"""Simulated platform survival matrix for Stealth and Robust modes.

    python python/tools/survival.py            # 6 covers, markdown table to stdout
    python python/tools/survival.py --covers 3 # quicker

This is a SIMULATION, not a test against live services. Each pipeline below is a
Pillow approximation of behaviour that is *commonly reported* for the platform
(blog posts, forum threads, developer write-ups). Platforms change their processing
without notice and may pick quality per image; none of these parameters is
documented by the platforms themselves, and none was measured here. Results on the
real service can differ. See docs/SURVIVAL_MATRIX.md.

For every cover the tool hides a stealth message (100 B and 2 KB of random bytes,
incompressible) and, separately, a robust watermark (8-byte ID). It runs the stego
image through each pipeline and tries to recover the payload with the right
password / key. A stealth recovery counts only if the decrypted payload is
byte-identical; a watermark recovery counts only if `found` and the ID matches.
"""

from __future__ import annotations

import argparse
import io
import os
import sys
import time

import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
sys.path.insert(0, HERE)

from watermark_robustness import make_cover  # noqa: E402

from stegovault import Payload, StegoError, embed, extract  # noqa: E402
from stegovault.image import encode_png, load_rgba  # noqa: E402
from stegovault.watermark import watermark_detect, watermark_embed  # noqa: E402

PASSWORD = "survival matrix walnut 7"  # noqa: S105 - fixed test fixture, not a secret
WM_KEY = "survival-key"
WM_ID = bytes.fromhex("5356000102030405")  # 8 bytes

# Varied sizes and content; several exceed the platforms' size caps so resizing happens.
COVERS = [
    (3000, 2000, "octave-noise"),
    (2048, 1536, "shapes"),
    (1920, 1080, "mixed"),
    (1080, 1350, "texture"),
    (1280, 960, "high-key"),
    (800, 600, "low-key"),
]


# ------------------------------------------------------------------ building blocks
def _decode(data: bytes) -> np.ndarray:
    return load_rgba(io.BytesIO(data))


def _rgb(a: np.ndarray) -> Image.Image:
    return Image.fromarray(np.ascontiguousarray(a[..., :3]))


def _fit_long(im: Image.Image, long_side: int) -> Image.Image:
    w, h = im.size
    if max(w, h) <= long_side:
        return im
    f = long_side / max(w, h)
    return im.resize((max(1, round(w * f)), max(1, round(h * f))), Image.LANCZOS)


def _fit_width(im: Image.Image, width: int) -> Image.Image:
    w, h = im.size
    if w <= width:
        return im
    return im.resize((width, max(1, round(h * width / w))), Image.LANCZOS)


def _jpeg(im: Image.Image, q: int, subsampling: int = 2) -> bytes:
    """Fresh JPEG encode; Pillow writes no EXIF unless asked, i.e. metadata stripped."""
    b = io.BytesIO()
    im.convert("RGB").save(b, "JPEG", quality=q, subsampling=subsampling)
    return b.getvalue()


def _png(im: Image.Image) -> bytes:
    b = io.BytesIO()
    im.save(b, "PNG")
    return b.getvalue()


# ------------------------------------------------------------------ pipelines
# Each takes the stego file bytes (PNG) and returns the bytes the recipient gets.
def identical(data: bytes) -> bytes:
    return data


def whatsapp_photo(data: bytes) -> bytes:
    return _jpeg(_fit_long(Image.open(io.BytesIO(data)), 1600), 75)


def telegram_1280(data: bytes) -> bytes:
    return _jpeg(_fit_long(Image.open(io.BytesIO(data)), 1280), 87)


def telegram_2560(data: bytes) -> bytes:
    return _jpeg(_fit_long(Image.open(io.BytesIO(data)), 2560), 87)


def instagram_q75(data: bytes) -> bytes:
    return _jpeg(_fit_width(Image.open(io.BytesIO(data)), 1080), 75, subsampling=2)


def instagram_q85(data: bytes) -> bytes:
    return _jpeg(_fit_width(Image.open(io.BytesIO(data)), 1080), 85, subsampling=2)


def x_png_kept(data: bytes) -> bytes:
    """Small PNG kept as PNG: pixels decoded and re-encoded losslessly."""
    return _png(_fit_long(Image.open(io.BytesIO(data)).convert("RGBA"), 4096))


def x_jpeg(data: bytes) -> bytes:
    return _jpeg(_fit_long(Image.open(io.BytesIO(data)), 4096), 85)


def screenshot(data: bytes) -> bytes:
    im = Image.open(io.BytesIO(data)).convert("RGB")
    return _png(im.resize((round(im.width * 1.25), round(im.height * 1.25)), Image.BICUBIC))


PIPELINES = [
    ("WhatsApp, sent as photo (≤1600 px, JPEG q75, EXIF stripped)", whatsapp_photo),
    ("WhatsApp, sent as document", identical),
    ("Telegram, compressed photo (≤1280 px, JPEG q87)", telegram_1280),
    ("Telegram, compressed photo (≤2560 px, JPEG q87)", telegram_2560),
    ("Telegram, sent as file", identical),
    ("Instagram feed (1080 w, JPEG q75, 4:2:0)", instagram_q75),
    ("Instagram feed (1080 w, JPEG q85, 4:2:0)", instagram_q85),
    ("X/Twitter, PNG kept as PNG (≤4096 px)", x_png_kept),
    ("X/Twitter, converted to JPEG q85 (≤4096 px)", x_jpeg),
    ("Email attachment", identical),
    ("Google Drive (download original)", identical),
    ("Screenshot (1.25× rescale, PNG)", screenshot),
]


# ------------------------------------------------------------------ run
def _stealth_ok(data: bytes, expect: Payload) -> bool:
    try:
        return extract(_decode(data), PASSWORD) == expect
    except StegoError:
        return False


def _wm_ok(data: bytes) -> bool:
    r = watermark_detect(_decode(data), WM_KEY)
    return bool(r.get("found")) and r.get("id") == WM_ID


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--covers", type=int, default=len(COVERS))
    args = ap.parse_args()
    covers = COVERS[: args.covers]
    rng = np.random.default_rng(20261219)
    sizes = [("Stealth 100 B", 100), ("Stealth 2 KB", 2048)]
    modes = [s[0] for s in sizes] + ["Robust (8-byte ID)"]
    hits = {(p, m): 0 for p, _ in PIPELINES for m in modes}
    t0 = time.perf_counter()

    for i, (w, h, kind) in enumerate(covers):
        cover = make_cover(1000 + i, w, h, kind)
        for label, n in sizes:
            payload = Payload.from_file("blob.bin", "application/octet-stream", rng.bytes(n))
            stego = encode_png(embed(cover, PASSWORD, payload).image)
            for name, fn in PIPELINES:
                hits[(name, label)] += _stealth_ok(fn(stego), payload)
        res = watermark_embed(cover, WM_KEY, WM_ID)
        marked = encode_png(res.image)
        for name, fn in PIPELINES:
            hits[(name, modes[2])] += _wm_ok(fn(marked))
        print(f"cover {i + 1}/{len(covers)} {w}x{h} {kind} done", file=sys.stderr)

    n = len(covers)
    print(f"Simulated pipelines, {n} covers ({', '.join(f'{w}×{h}' for w, h, _ in covers)}); "
          f"{time.perf_counter() - t0:.0f} s.\n")
    print("| Pipeline (simulated) | " + " | ".join(modes) + " |")
    print("|---|" + "---|" * len(modes))
    for name, _ in PIPELINES:
        cells = [f"{hits[(name, m)]}/{n}" for m in modes]
        print(f"| {name} | " + " | ".join(cells) + " |")


if __name__ == "__main__":
    main()
