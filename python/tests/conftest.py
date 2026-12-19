"""Shared fixtures.

scrypt (N=2^17) costs ~0.5 s. Every call still runs the real scrypt the first
time for a given (password, salt); repeats are served from a cache so a
round-trip with a fixed salt costs one evaluation. CLI tests run in a
subprocess and are never cached.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "python"))
sys.path.insert(0, str(ROOT / "python" / "tools"))

from stegovault import kdf  # noqa: E402

VECTORS_DIR = ROOT / "vectors" / "v2"

_real_scrypt = kdf.scrypt_master
_cache: dict[tuple[bytes, bytes], bytes] = {}


def _cached_scrypt(pw, salt):
    key = (bytes(pw), bytes(salt))
    if key not in _cache:
        _cache[key] = bytes(_real_scrypt(pw, salt))
    return bytearray(_cache[key])  # fresh copy: callers wipe it


@pytest.fixture(autouse=True, scope="session")
def _scrypt_cache():
    mp = pytest.MonkeyPatch()
    mp.setattr(kdf, "scrypt_master", _cached_scrypt)
    yield
    mp.undo()


@pytest.fixture(scope="session")
def vectors() -> dict:
    return json.loads((VECTORS_DIR / "vectors.json").read_text(encoding="utf-8"))


def grad_v1(w: int, h: int) -> np.ndarray:
    y, x = np.mgrid[0:h, 0:w].astype(np.int64)
    img = np.empty((h, w, 4), dtype=np.uint8)
    for c in range(3):
        img[..., c] = ((x * 7 + y * 13 + c * 31 + ((x * y) % 17) * 5) % 256).astype(np.uint8)
    img[..., 3] = 255
    return img


def noise(w: int, h: int, seed: int = 0) -> np.ndarray:
    img = np.random.default_rng(seed).integers(0, 256, (h, w, 4), dtype=np.uint8)
    img[..., 3] = 255
    return img


SALT = bytes(range(16))
