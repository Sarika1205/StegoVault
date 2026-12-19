"""Steganalysis for StegoVault: chi-square, RS analysis, LSB-plane entropy, diff heatmap.

Mirrors ``packages/core/src/analysis`` exactly (same sampling, same formulas), so
both implementations report the same numbers up to float rounding (see
docs/WATERMARK.md, "Steganalysis").

These detectors are *classic* (2000-2001) LSB detectors. A clean report does not mean
an image is undetectable by modern machine-learning steganalysis.
"""

from __future__ import annotations

import math

import numpy as np

__all__ = ["analyze", "chi_square", "rs_analysis", "lsb_entropy", "diff_heatmap"]

#: RS analysis looks at no more than this many pixels; larger images are row-subsampled
#: with a fixed stride ``ceil(H / floor(RS_MAX_PIXELS / W))`` (rows 0, s, 2s, ...).
RS_MAX_PIXELS = 1_000_000
CHI_SUSPICIOUS_P = 0.95
RS_SUSPICIOUS_RATE = 0.05
DEFAULT_ACCENT = (214, 64, 36)


def _rgb(img) -> np.ndarray:
    arr = np.asarray(img)
    if arr.ndim != 3 or arr.shape[2] not in (3, 4) or arr.dtype != np.uint8:
        raise ValueError("expected a uint8 array of shape (H, W, 3|4)")
    return arr[:, :, :3]


# ---------------------------------------------------------------- special functions
_LANCZOS = (
    676.5203681218851,
    -1259.1392167224028,
    771.32342877765313,
    -176.61502916214059,
    12.507343278686905,
    -0.13857109526572012,
    9.9843695780195716e-6,
    1.5056327351493116e-7,
)


def _lgamma(x: float) -> float:
    """Lanczos (g=7, n=9) log-gamma for x > 0; identical to the TS implementation."""
    if x < 0.5:
        return math.log(math.pi / abs(math.sin(math.pi * x))) - _lgamma(1.0 - x)
    x -= 1.0
    a = 0.99999999999980993
    t = x + 7.5
    for i, c in enumerate(_LANCZOS):
        a += c / (x + i + 1.0)
    return 0.5 * math.log(2.0 * math.pi) + (x + 0.5) * math.log(t) - t + math.log(a)


def _gammq(a: float, x: float) -> float:
    """Regularised upper incomplete gamma Q(a, x) (Numerical Recipes gser/gcf)."""
    if x <= 0.0:
        return 1.0
    gln = _lgamma(a)
    if x < a + 1.0:
        ap, total, delta = a, 1.0 / a, 1.0 / a
        for _ in range(1000):
            ap += 1.0
            delta *= x / ap
            total += delta
            if abs(delta) < abs(total) * 1e-15:
                break
        p = total * math.exp(-x + a * math.log(x) - gln)
        return max(0.0, 1.0 - p)
    tiny = 1e-300
    b = x + 1.0 - a
    c = 1.0 / tiny
    d = 1.0 / b
    h = d
    for i in range(1, 1000):
        an = -i * (i - a)
        b += 2.0
        d = an * d + b
        if abs(d) < tiny:
            d = tiny
        c = b + an / c
        if abs(c) < tiny:
            c = tiny
        d = 1.0 / d
        de = d * c
        h *= de
        if abs(de - 1.0) < 1e-15:
            break
    return min(1.0, math.exp(-x + a * math.log(x) - gln) * h)


# ---------------------------------------------------------------- chi-square
def chi_square(img) -> dict:
    """Westfeld-Pfitzmann pairs-of-values test on the pooled R,G,B histogram.

    Returns ``{"p_value", "suspicious", "statistic", "dof"}``. ``p_value`` close to 1
    means the pairs (2k, 2k+1) are suspiciously equalised (typical of LSB replacement).
    Pairs whose expected count is below 5 are skipped.
    """
    rgb = _rgb(img)
    hist = np.bincount(rgb.ravel(), minlength=256).astype(np.float64)
    even, odd = hist[0::2], hist[1::2]
    expected = (even + odd) / 2.0
    stat = 0.0
    used = 0
    for k in range(128):  # sequential sum: same order as the TS implementation
        e = float(expected[k])
        if e >= 5.0:
            d = float(even[k]) - e
            stat += d * d / e
            used += 1
    dof = used - 1
    p = 0.0 if dof < 1 else _gammq(dof / 2.0, stat / 2.0)
    return {"p_value": p, "suspicious": p > CHI_SUSPICIOUS_P, "statistic": stat, "dof": dof}


# ---------------------------------------------------------------- RS analysis
def _rs_rows(height: int, width: int) -> np.ndarray:
    rows_allowed = max(1, RS_MAX_PIXELS // width)
    stride = max(1, -(-height // rows_allowed))
    return np.arange(0, height, stride)


def _rs_counts(groups: np.ndarray) -> tuple[float, float, float, float]:
    """groups: (n, 4) int32. Returns (R_M, S_M, R_-M, S_-M) as fractions."""
    n = groups.shape[0]

    def f(g: np.ndarray) -> np.ndarray:
        return np.abs(np.diff(g, axis=1)).sum(axis=1)

    f0 = f(groups)
    pos = groups.copy()
    pos[:, 1:3] ^= 1  # F1 on mask [0,1,1,0]
    neg = groups.copy()
    neg[:, 1:3] = ((neg[:, 1:3] + 1) ^ 1) - 1  # F-1
    fp, fn = f(pos), f(neg)
    return (
        float(np.count_nonzero(fp > f0)) / n,
        float(np.count_nonzero(fp < f0)) / n,
        float(np.count_nonzero(fn > f0)) / n,
        float(np.count_nonzero(fn < f0)) / n,
    )


def _rs_channel(chan: np.ndarray) -> float:
    """Estimated embedding rate p in [0, 1] for one channel (already row-subsampled)."""
    h, w = chan.shape
    gw = w // 4
    if gw == 0 or h == 0:
        return 0.0
    groups = chan[:, : gw * 4].astype(np.int32).reshape(h * gw, 4)
    rm, sm, rnm, snm = _rs_counts(groups)
    rm1, sm1, rnm1, snm1 = _rs_counts(groups ^ 1)
    d0, d1 = rm - sm, rm1 - sm1
    dn0, dn1 = rnm - snm, rnm1 - snm1
    a = 2.0 * (d1 + d0)
    b = dn0 - dn1 - d1 - 3.0 * d0
    c = d0 - dn0
    if abs(a) < 1e-12:
        if abs(b) < 1e-12:
            return 0.0
        x = -c / b
    else:
        disc = b * b - 4.0 * a * c
        if disc < 0.0:
            disc = 0.0
        sq = math.sqrt(disc)
        x1 = (-b + sq) / (2.0 * a)
        x2 = (-b - sq) / (2.0 * a)
        x = x1 if abs(x1) <= abs(x2) else x2
    if abs(x - 0.5) < 1e-12:
        return 1.0
    p = x / (x - 0.5)
    return min(1.0, max(0.0, p))


def rs_analysis(img) -> dict:
    """Fridrich-Goljan-Du RS analysis, 1x4 horizontal groups, mask [0,1,1,0].

    Returns ``{"estimated_rate", "suspicious", "per_channel"}``; the rate is the mean
    over R, G, B of the per-channel estimate, clamped to [0, 1].
    """
    rgb = _rgb(img)
    rows = _rs_rows(rgb.shape[0], rgb.shape[1])
    sub = rgb[rows]
    per = [_rs_channel(sub[:, :, ch]) for ch in range(3)]
    rate = (per[0] + per[1] + per[2]) / 3.0
    return {"estimated_rate": rate, "suspicious": rate > RS_SUSPICIOUS_RATE, "per_channel": per}


# ---------------------------------------------------------------- LSB entropy
def lsb_entropy(img) -> float:
    """Shannon entropy of 2x2 LSB patterns (per channel, non-overlapping blocks),
    divided by 4: bits of entropy per LSB, in [0, 1]. Smooth or synthetic regions give
    structured (low-entropy) LSB planes; heavy LSB embedding pushes it towards 1."""
    rgb = _rgb(img)
    h, w = rgb.shape[0] // 2 * 2, rgb.shape[1] // 2 * 2
    if h == 0 or w == 0:
        return 0.0
    lsb = (rgb[:h, :w] & 1).astype(np.int32)
    code = lsb[0::2, 0::2] | (lsb[0::2, 1::2] << 1) | (lsb[1::2, 0::2] << 2) | (lsb[1::2, 1::2] << 3)
    counts = np.bincount(code.ravel(), minlength=16).astype(np.float64)
    total = counts.sum()
    ent = 0.0
    for k in range(16):
        if counts[k] > 0:
            q = counts[k] / total
            ent -= q * math.log2(q)
    return float(ent / 4.0)


def analyze(img) -> dict:
    """Full report; same fields as the TS ``AnalysisReport`` (snake_case)."""
    chi = chi_square(img)
    rs = rs_analysis(img)
    return {
        "chi_square": {"p_value": chi["p_value"], "suspicious": chi["suspicious"]},
        "rs": {"estimated_rate": rs["estimated_rate"], "suspicious": rs["suspicious"]},
        "lsb_entropy": lsb_entropy(img),
    }


# ---------------------------------------------------------------- heatmap
def diff_heatmap(a, b, amplify: float = 64.0, accent=DEFAULT_ACCENT) -> np.ndarray:
    """RGBA (H, W, 4) uint8 visualisation of where ``b`` differs from ``a``.

    Unchanged pixels: dim grey ``round(0.35 * luma(a))``. Changed pixels (max channel
    difference d > 0) blend towards ``accent`` with ``t = min(1, 0.35 + d*amplify/255)``.
    """
    ra, rb = _rgb(a).astype(np.int32), _rgb(b).astype(np.int32)
    if ra.shape != rb.shape:
        raise ValueError("images differ in size")
    luma = (299 * ra[:, :, 0] + 587 * ra[:, :, 1] + 114 * ra[:, :, 2]) / 1000.0
    grey = np.floor(luma * 0.35 + 0.5)
    d = np.abs(ra - rb).max(axis=2).astype(np.float64)
    t = np.where(d > 0, np.minimum(1.0, 0.35 + d * float(amplify) / 255.0), 0.0)
    out = np.empty(ra.shape[:2] + (4,), dtype=np.uint8)
    for ch in range(3):
        out[:, :, ch] = np.floor(grey * (1.0 - t) + float(accent[ch]) * t + 0.5).astype(np.uint8)
    out[:, :, 3] = 255
    return out
