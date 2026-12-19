"""Benchmark embed + extract on synthetic covers; prints a markdown table.

    python python/tools/bench.py [--quick]

KDF (scrypt N=2^17, r=8) time is measured separately from everything else
(layout, PFY, AES, LSB matching). Payloads are incompressible random files,
so the numbers are worst-case for a given size.
"""

from __future__ import annotations

import argparse
import os
import platform
import sys
import time
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
if str(REPO / "python") not in sys.path:
    sys.path.insert(0, str(REPO / "python"))

import numpy as np  # noqa: E402

from stegovault import Payload, capacity, embed, extract, kdf  # noqa: E402

_kdf_time = 0.0
_real_scrypt = kdf.scrypt_master


def _timed_scrypt(pw, salt):
    global _kdf_time
    t = time.perf_counter()
    try:
        return _real_scrypt(pw, salt)
    finally:
        _kdf_time += time.perf_counter() - t


kdf.scrypt_master = _timed_scrypt


def cover(w: int, h: int) -> np.ndarray:
    img = np.random.default_rng(1).integers(0, 256, (h, w, 4), dtype=np.uint8)
    img[..., 3] = 255
    return img


def run(w: int, h: int, size: int, pw: str = "benchmark passphrase 42") -> dict:
    global _kdf_time
    img = cover(w, h)
    p = Payload.from_file("bench.bin", "application/octet-stream", os.urandom(size))
    _kdf_time = 0.0
    t = time.perf_counter()
    res = embed(img, pw, p, compress="never")
    t_embed = time.perf_counter() - t
    k_embed = _kdf_time
    _kdf_time = 0.0
    t = time.perf_counter()
    out = extract(res.image, pw)
    t_extract = time.perf_counter() - t
    k_extract = _kdf_time
    if out != p:
        raise RuntimeError("round-trip failed")
    return {
        "mp": w * h / 1e6,
        "size": size,
        "fill": res.fill,
        "psnr": res.psnr,
        "embed": t_embed,
        "embed_kdf": k_embed,
        "extract": t_extract,
        "extract_kdf": k_extract,
    }


def human(n: int) -> str:
    return f"{n // 1024} KiB" if n < 1 << 20 else f"{n / (1 << 20):.1f} MiB"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--quick", action="store_true", help="1 MP only")
    args = ap.parse_args()
    cases = [(1000, 1000, s) for s in (1 << 10, 64 << 10, 160 << 10)]
    if not args.quick:
        cases += [(4000, 3000, s) for s in (1 << 10, 64 << 10, 1 << 20, 2 << 20)]
    print(
        f"Python {platform.python_version()} on {platform.system()} {platform.machine()}, "
        f"numpy {np.__version__}\n"
    )
    print(
        "| Image | Payload | Fill | PSNR (dB) | Embed total (s) | of which KDF | "
        "Embed w/o KDF | Extract total (s) | of which KDF | Extract w/o KDF |"
    )
    print("|---|---|---|---|---|---|---|---|---|---|")
    for w, h, size in cases:
        if size + 64 > capacity(w, h):
            continue
        r = run(w, h, size)
        print(
            f"| {w}x{h} ({r['mp']:.0f} MP) | {human(size)} | {100 * r['fill']:.2f}% | "
            f"{r['psnr']:.1f} | {r['embed']:.2f} | {r['embed_kdf']:.2f} | "
            f"{r['embed'] - r['embed_kdf']:.2f} | {r['extract']:.2f} | "
            f"{r['extract_kdf']:.2f} | {r['extract'] - r['extract_kdf']:.2f} |",
            flush=True,
        )
    return 0


if __name__ == "__main__":
    sys.exit(main())
