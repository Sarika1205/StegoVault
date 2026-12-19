"""Steganalysis tests (python/stegovault/analysis.py). TS twin: packages/core/test/analysis."""

import json
import os

import numpy as np
import pytest
from PIL import Image

from stegovault import analysis

FIX = os.path.join(os.path.dirname(__file__), "..", "..", "packages", "core", "test", "analysis", "fixtures")


def cover(seed, h=240, w=320, noise=2.5):
    rng = np.random.default_rng(seed)
    yy, xx = np.mgrid[0:h, 0:w] / max(h, w)
    img = np.zeros((h, w, 3))
    for c in range(3):
        img[..., c] = 50 + 120 * (rng.random() * xx + rng.random() * yy) + 30 * np.sin(6 * xx * rng.random() + 4 * yy * rng.random())
    img += rng.normal(0, noise, img.shape)
    out = np.full((h, w, 4), 255, dtype=np.uint8)
    out[..., :3] = np.clip(np.floor(img + 0.5), 0, 255)
    return out


def lsb_replace(img, fill, seed):
    rng = np.random.default_rng(seed)
    out = img.copy()
    rgb = out[..., :3]
    m = rng.random(rgb.shape) < fill
    rgb[m] = (rgb[m] & 0xFE) | rng.integers(0, 2, int(m.sum()), dtype=np.uint8)
    return out


def lsb_match(img, fill, seed):
    rng = np.random.default_rng(seed)
    out = img.copy()
    rgb = out[..., :3].astype(np.int16)
    m = rng.random(rgb.shape) < fill
    need = m & ((rgb & 1) != rng.integers(0, 2, rgb.shape))
    step = rng.choice(np.array([-1, 1], dtype=np.int16), rgb.shape)
    step[rgb == 0] = 1
    step[rgb == 255] = -1
    rgb[need] += step[need]
    out[..., :3] = rgb.astype(np.uint8)
    return out


@pytest.mark.parametrize("seed", range(5))
def test_clean_not_flagged(seed):
    rep = analysis.analyze(cover(seed))
    assert not rep["chi_square"]["suspicious"]
    assert not rep["rs"]["suspicious"]


@pytest.mark.parametrize("seed", range(5))
def test_lsb_replacement_detected(seed):
    c = cover(seed)
    half = analysis.analyze(lsb_replace(c, 0.5, seed + 100))
    assert half["rs"]["suspicious"] and half["rs"]["estimated_rate"] > 0.3
    full = analysis.analyze(lsb_replace(c, 1.0, seed + 200))
    assert full["chi_square"]["suspicious"] and full["chi_square"]["p_value"] > 0.95
    assert full["rs"]["suspicious"]


@pytest.mark.parametrize("seed", range(5))
def test_lsb_matching_low_fill_not_flagged(seed):
    rep = analysis.analyze(lsb_match(cover(seed), 0.1, seed + 300))
    assert not rep["chi_square"]["suspicious"]
    assert not rep["rs"]["suspicious"]


def test_degenerate_inputs():
    flat = np.full((8, 8, 4), 128, dtype=np.uint8)
    rep = analysis.analyze(flat)
    assert rep["lsb_entropy"] == 0.0
    assert 0.0 <= rep["rs"]["estimated_rate"] <= 1.0
    with pytest.raises(ValueError):
        analysis.analyze(np.zeros((4, 4), dtype=np.uint8))


def test_heatmap():
    a = cover(7, 16, 16)
    b = a.copy()
    b[0, 0, 0] ^= 1
    hm = analysis.diff_heatmap(a, b)
    assert hm.shape == (16, 16, 4)
    r, g, bl = (int(x) for x in hm[0, 0, :3])
    assert r > g and r > bl
    assert hm[0, 1, 0] == hm[0, 1, 1] == hm[0, 1, 2]
    assert (hm[..., 3] == 255).all()
    assert analysis.diff_heatmap(a, b, 255, (0, 200, 0))[0, 0, 1] == 200
    with pytest.raises(ValueError):
        analysis.diff_heatmap(a, cover(7, 16, 17))


def test_fixture_numbers_stable():
    """The same numbers the TS test checks (packages/core/test/analysis/fixtures/expected.json)."""
    with open(os.path.join(FIX, "expected.json"), encoding="utf-8") as f:
        expected = json.load(f)
    for name, exp in expected.items():
        img = np.asarray(Image.open(os.path.join(FIX, name)).convert("RGBA"))
        chi = analysis.chi_square(img)
        assert chi["p_value"] == pytest.approx(exp["p_value"], abs=1e-12)
        assert chi["statistic"] == pytest.approx(exp["statistic"], rel=1e-12)
        rs = analysis.rs_analysis(img)
        assert rs["estimated_rate"] == pytest.approx(exp["estimated_rate"], abs=1e-12)
        assert analysis.lsb_entropy(img) == pytest.approx(exp["lsb_entropy"], abs=1e-12)
    assert expected["lsb_full.png"]["p_value"] > 0.95
    assert expected["clean.png"]["p_value"] < 0.5
