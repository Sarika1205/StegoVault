"""Robustness matrix for the StegoVault robust watermark (docs/WATERMARK.md §7).

Usage (from the repo root, with the package on PYTHONPATH):

    python python/tools/watermark_robustness.py                 # full matrix, markdown to stdout
    python python/tools/watermark_robustness.py --covers 6      # quicker
    python python/tools/watermark_robustness.py --strength 0.5
    python python/tools/watermark_robustness.py --fpr 200       # false-positive runs (default 200)
    python python/tools/watermark_robustness.py --fixtures      # (re)write cross-language fixtures

Covers are procedurally generated (gradients, shapes, multi-octave noise, strong
texture, low-key, high-key, stripes) at 640x480, 1280x960 and 1920x1080, so the run is
reproducible with no image downloads.
"""

from __future__ import annotations

import argparse
import io
import json
import os
import re
import sys
import time

import numpy as np
from PIL import Image, ImageEnhance, ImageFilter

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))

from stegovault import analysis  # noqa: E402
from stegovault.watermark import watermark_detect, watermark_embed  # noqa: E402

REPO = os.path.dirname(os.path.dirname(HERE))
SIZES = [(640, 480), (1280, 960), (1920, 1080)]
KINDS = ["gradient", "shapes", "octave-noise", "texture", "low-key", "high-key", "stripes", "mixed"]


# ------------------------------------------------------------------ covers
def _octave_noise(rng: np.random.Generator, h: int, w: int, octaves: int = 5) -> np.ndarray:
    out = np.zeros((h, w))
    for o in range(octaves):
        gh, gw = max(2, h >> (octaves - o + 1)), max(2, w >> (octaves - o + 1))
        small = Image.fromarray((rng.random((gh, gw)) * 255).astype(np.uint8))
        out += np.asarray(small.resize((w, h), Image.BICUBIC), dtype=np.float64) / (1.6**o)
    out -= out.min()
    return out / max(out.max(), 1e-9)


def make_cover(seed: int, w: int, h: int, kind: str | None = None) -> np.ndarray:
    rng = np.random.default_rng(seed)
    kind = kind or KINDS[seed % len(KINDS)]
    yy, xx = np.mgrid[0:h, 0:w] / max(h, w)
    img = np.zeros((h, w, 3))
    for c in range(3):
        img[..., c] = 50 + 140 * (rng.random() * xx + rng.random() * yy)
    if kind in ("shapes", "mixed"):
        for _ in range(8):
            cx, cy, r = rng.random() * w, rng.random() * h, (0.05 + 0.25 * rng.random()) * min(h, w)
            m = (np.mgrid[0:h, 0:w][1] - cx) ** 2 + (np.mgrid[0:h, 0:w][0] - cy) ** 2 < r * r
            img[m] = rng.random(3) * 255
        x0, y0 = int(rng.random() * w / 2), int(rng.random() * h / 2)
        img[y0 : y0 + h // 4, x0 : x0 + w // 3] = rng.random(3) * 255
    if kind in ("octave-noise", "mixed"):
        n = _octave_noise(rng, h, w)
        img = img * 0.4 + n[..., None] * rng.random(3) * 200
    if kind == "texture":
        img += rng.normal(0, 22, img.shape)
    if kind == "stripes":
        img += 40 * np.sign(np.sin(2 * np.pi * (xx * (10 + 30 * rng.random()) + yy * 5)))[..., None]
    if kind == "low-key":
        img = img * 0.25
    if kind == "high-key":
        img = 255 - (255 - img) * 0.2
    img += rng.normal(0, 1.0 + 3.0 * rng.random(), img.shape)  # sensor noise
    rgb = np.clip(np.floor(img + 0.5), 0, 255).astype(np.uint8)
    out = np.empty((h, w, 4), dtype=np.uint8)
    out[..., :3] = rgb
    out[..., 3] = 255
    return out


# ------------------------------------------------------------------ attacks
def _pil(a: np.ndarray) -> Image.Image:
    return Image.fromarray(np.ascontiguousarray(a[..., :3]))


def _rgba(im: Image.Image) -> np.ndarray:
    a = np.asarray(im.convert("RGB"))
    out = np.empty(a.shape[:2] + (4,), dtype=np.uint8)
    out[..., :3] = a
    out[..., 3] = 255
    return out


def jpeg(a, q):
    b = io.BytesIO()
    _pil(a).save(b, "JPEG", quality=q)
    return _rgba(Image.open(b))


def webp(a, q):
    b = io.BytesIO()
    _pil(a).save(b, "WEBP", quality=q)
    return _rgba(Image.open(b))


def resize(a, f):
    im = _pil(a)
    return _rgba(im.resize((max(1, round(im.width * f)), max(1, round(im.height * f))), Image.LANCZOS))


def blur(a, r):
    return _rgba(_pil(a).filter(ImageFilter.GaussianBlur(r)))


def bright(a, f):
    return _rgba(ImageEnhance.Brightness(_pil(a)).enhance(f))


def crop(a, frac):
    h, w = a.shape[:2]
    dy, dx = int(h * frac / 2), int(w * frac / 2)
    return np.ascontiguousarray(a[dy : h - dy, dx : w - dx])


def rotate(a, deg):
    return _rgba(_pil(a).rotate(deg, Image.BICUBIC, expand=False))


ATTACKS = [
    ("none (PNG)", lambda a: a, True),
    ("JPEG q95", lambda a: jpeg(a, 95), True),
    ("JPEG q85", lambda a: jpeg(a, 85), True),
    ("JPEG q75", lambda a: jpeg(a, 75), True),
    ("JPEG q60", lambda a: jpeg(a, 60), True),
    ("JPEG q50", lambda a: jpeg(a, 50), True),
    ("resize 0.5x", lambda a: resize(a, 0.5), True),
    ("resize 0.75x", lambda a: resize(a, 0.75), True),
    ("resize 1.5x", lambda a: resize(a, 1.5), True),
    ("resize 2.0x", lambda a: resize(a, 2.0), True),
    ("resize 0.5x + JPEG q75", lambda a: jpeg(resize(a, 0.5), 75), True),
    ("resize 0.75x + JPEG q85", lambda a: jpeg(resize(a, 0.75), 85), True),
    ("resize 1.5x + JPEG q75", lambda a: jpeg(resize(a, 1.5), 75), True),
    ("resize 2.0x + JPEG q60", lambda a: jpeg(resize(a, 2.0), 60), True),
    ("WebP lossy q80", lambda a: webp(a, 80), True),
    ("Gaussian blur r=1", lambda a: blur(a, 1.0), True),
    ("brightness +10%", lambda a: bright(a, 1.1), True),
    # beyond the design envelope (reported honestly)
    ("JPEG q30", lambda a: jpeg(a, 30), False),
    ("resize 0.25x + JPEG q75", lambda a: jpeg(resize(a, 0.25), 75), False),
    ("crop 5% border", lambda a: crop(a, 0.05), False),
    ("rotate 1 degree", lambda a: rotate(a, 1.0), False),
]


# ------------------------------------------------------------------ runs
def run_matrix(n_covers: int, strength: float, fpr_runs: int) -> None:
    results = {name: [] for name, _, _ in ATTACKS}
    psnrs = []
    verified_flags = []
    t0 = time.time()
    for i in range(n_covers):
        w, h = SIZES[i % len(SIZES)]
        cover = make_cover(1000 + i, w, h)
        key = f"robustness-key-{i}"
        ident = (0x5356_0000_0000_0000 + i * 7919).to_bytes(8, "big")
        marked, psnr, verified = watermark_embed(cover, key, ident, strength=strength)
        psnrs.append(psnr)
        verified_flags.append(verified)
        for name, fn, _ in ATTACKS:
            d = watermark_detect(fn(marked), key)
            results[name].append((d["found"] and d["id"] == ident, d["rho"]))
        print(f"cover {i + 1}/{n_covers} {KINDS[(1000 + i) % len(KINDS)]} {w}x{h} psnr={psnr:.2f} verified={verified}", file=sys.stderr)

    print(f"## Robustness at strength {strength} ({n_covers} covers, {time.time() - t0:.0f} s)\n")
    p = np.asarray(psnrs)
    print(f"PSNR (dB): mean {p.mean():.2f}, min {p.min():.2f}, max {p.max():.2f}\n")
    failed = [f"{KINDS[(1000 + i) % len(KINDS)]} #{i}" for i, v in enumerate(verified_flags) if not v]
    print(f"Embedder self-check passed on {sum(verified_flags)}/{n_covers} covers; not verified: {', '.join(failed) or 'none'}\n")
    print("| Transformation | In scope | ID recovered (all covers) | ID recovered (verified covers) | mean rho | min rho |")
    print("|---|---|---|---|---|---|")
    nv = max(1, sum(verified_flags))
    for name, _, scope in ATTACKS:
        r = results[name]
        ok = sum(1 for x in r if x[0])
        okv = sum(1 for x, v in zip(r, verified_flags, strict=True) if x[0] and v)
        rhos = np.asarray([x[1] for x in r])
        print(
            f"| {name} | {'yes' if scope else 'no'} | {ok}/{len(r)} ({100.0 * ok / len(r):.0f}%) "
            f"| {okv}/{sum(verified_flags)} ({100.0 * okv / nv:.0f}%) "
            f"| {rhos.mean():.3f} | {rhos.min():.3f} |"
        )
    print()

    if fpr_runs > 0:
        fp_unmarked = fp_wrongkey = 0
        rhos = []
        rng = np.random.default_rng(7)
        for i in range(fpr_runs):
            cover = make_cover(5000 + i, 640, 480)
            d = watermark_detect(cover, f"random-key-{rng.integers(1 << 62)}")
            fp_unmarked += int(d["found"])
            rhos.append(d["rho"])
            marked, _, _ = watermark_embed(cover, f"owner-{i}", b"OWNER%03d" % (i % 1000))
            d = watermark_detect(marked, f"other-{i}")
            fp_wrongkey += int(d["found"])
            rhos.append(d["rho"])
        r = np.asarray(rhos)
        print(f"## False positives ({fpr_runs} unmarked covers + {fpr_runs} marked covers with a wrong key)\n")
        print(f"- unmarked: {fp_unmarked}/{fpr_runs} reported found")
        print(f"- wrong key: {fp_wrongkey}/{fpr_runs} reported found")
        print(f"- rho on non-matching inputs: mean {r.mean():.3f}, std {r.std():.3f}, max {r.max():.3f} (threshold 0.70)")


# ------------------------------------------------------------------ fixtures
def _write_json(path: str, obj) -> None:
    """indent=2, LF, short number arrays on one line (matches Prettier)."""
    text = json.dumps(obj, indent=2)
    text = re.sub(r"\[\s+([^\[\]{}]*?)\s+\]", lambda m: "[" + re.sub(r",\s+", ", ", m.group(1)) + "]", text)
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(text + "\n")


def write_fixtures() -> None:
    wm_dir = os.path.join(REPO, "packages", "core", "test", "watermark", "fixtures")
    an_dir = os.path.join(REPO, "packages", "core", "test", "analysis", "fixtures")
    os.makedirs(wm_dir, exist_ok=True)
    os.makedirs(an_dir, exist_ok=True)

    cover = make_cover(42, 320, 240, "shapes")
    Image.fromarray(cover).save(os.path.join(wm_dir, "cover.png"), optimize=True)
    key, ident = "interop key e\u0301", bytes.fromhex("53560102030405ff")
    marked, psnr, _ = watermark_embed(cover, key, ident)
    Image.fromarray(marked).save(os.path.join(wm_dir, "py_marked.png"), optimize=True)
    jb = io.BytesIO()
    Image.fromarray(marked[..., :3]).save(jb, "JPEG", quality=75)
    with open(os.path.join(wm_dir, "py_marked_q75.jpg"), "wb") as f:
        f.write(jb.getvalue())
    _write_json(os.path.join(wm_dir, "expected.json"), {"key": key, "id_hex": ident.hex(), "strength": 1.0, "psnr": psnr})

    expected = {}
    clean = make_cover(43, 200, 150, "gradient")
    rng = np.random.default_rng(44)
    stego = clean.copy()
    bits = rng.integers(0, 2, stego[..., :3].shape, dtype=np.uint8)
    stego[..., :3] = (stego[..., :3] & 0xFE) | bits
    for name, img in (("clean.png", clean), ("lsb_full.png", stego)):
        Image.fromarray(img).save(os.path.join(an_dir, name), optimize=True)
        chi = analysis.chi_square(img)
        rs = analysis.rs_analysis(img)
        flipped = img.copy().reshape(-1)
        idx = np.arange(0, flipped.size, 7)
        idx = idx[(idx & 3) != 3]
        flipped[idx] ^= 1
        hm = analysis.diff_heatmap(img, flipped.reshape(img.shape))
        expected[name] = {
            "p_value": chi["p_value"],
            "statistic": chi["statistic"],
            "estimated_rate": rs["estimated_rate"],
            "per_channel": rs["per_channel"],
            "lsb_entropy": analysis.lsb_entropy(img),
            "heatmap_sum": int(hm.astype(np.int64).sum()),
        }
    _write_json(os.path.join(an_dir, "expected.json"), expected)
    print(f"fixtures written to {wm_dir} and {an_dir} (watermark PSNR {psnr:.2f} dB)")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--covers", type=int, default=24)
    ap.add_argument("--strength", type=float, default=1.0)
    ap.add_argument("--fpr", type=int, default=200)
    ap.add_argument("--fixtures", action="store_true")
    args = ap.parse_args()
    if args.fixtures:
        write_fixtures()
    else:
        run_matrix(args.covers, args.strength, args.fpr)


if __name__ == "__main__":
    main()
