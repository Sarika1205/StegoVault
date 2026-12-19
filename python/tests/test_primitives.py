"""PRNG, rand_below and PFY (FORMAT.md §4.1–§4.3)."""

from __future__ import annotations

import random

import numpy as np
import pytest
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes

from stegovault.pfy import LazyPFY, pfy_dense, pfy_prefix
from stegovault.prng import PRNG, TWO32, bit, keystream, keystream_bits, rand_below_seq

KEY = bytes(range(32))


def test_keystream_is_aes_ctr_of_zeros_with_zero_counter():
    # Independent construction: AES-256-ECB of the big-endian counter blocks.
    ecb = Cipher(algorithms.AES(KEY), modes.ECB()).encryptor()  # noqa: S305 (reference construction)
    expected = b"".join(ecb.update(i.to_bytes(16, "big")) for i in range(5))
    assert keystream(KEY, 80) == expected
    # offset_blocks continues the same stream
    assert keystream(KEY, 32, offset_blocks=3) == expected[48:80]


def test_prng_matches_vector(vectors):
    v = vectors["primitives"]["prng"]
    key = bytes.fromhex(v["key"])
    assert keystream(key, 64).hex() == v["keystream_first64"]
    r = PRNG(key)
    assert [r.next_u32() for _ in range(8)] == v["next_u32_first8"]


def test_prng_buffering_crosses_chunk_boundaries():
    r = PRNG(KEY)
    words = [r.next_u32() for _ in range(3000)]  # 12 000 bytes > several 4 KiB chunks
    ks = keystream(KEY, 12000)
    assert words == [int.from_bytes(ks[i : i + 4], "big") for i in range(0, 12000, 4)]


def test_bit_is_msb_first():
    ks = keystream(KEY, 8)
    bits = keystream_bits(KEY, 64)
    for t in (0, 1, 7, 8, 13, 63):
        expect = (ks[t >> 3] >> (7 - (t & 7))) & 1
        assert bit(KEY, t) == expect == bits[t]


def test_rand_below_vectors(vectors):
    v = vectors["primitives"]["rand_below"]
    key = bytes.fromhex(v["key"])
    for case in v["cases"]:
        r = PRNG(key)
        assert [r.rand_below(case["n"]) for _ in range(20)] == case["first20"], case["n"]


def test_rand_below_boundaries_and_rejection():
    r = PRNG(KEY)
    assert all(r.rand_below(1) == 0 for _ in range(50))
    # n = 2^32 never rejects: output == raw word
    a, b = PRNG(KEY), PRNG(KEY)
    assert [a.rand_below(TWO32) for _ in range(50)] == [b.next_u32() for _ in range(50)]
    # n = 2^31 + 1: lim = 2^31 + 1, words >= lim are skipped
    n = 2**31 + 1
    lim = TWO32 - TWO32 % n
    assert lim == n
    raw = PRNG(KEY)
    words = [raw.next_u32() for _ in range(200)]
    expected = [w % n for w in words if w < lim][:40]
    r = PRNG(KEY)
    assert [r.rand_below(n) for _ in range(40)] == expected
    with pytest.raises(ValueError):
        r.rand_below(0)
    with pytest.raises(ValueError):
        r.rand_below(TWO32 + 1)


def test_rand_below_is_unbiased_for_small_n():
    r = PRNG(KEY)
    counts = np.bincount([r.rand_below(6) for _ in range(60000)], minlength=6)
    # chi-square with 5 dof; 20.5 is the 0.999 quantile
    chi2 = float(((counts - 10000) ** 2 / 10000).sum())
    assert chi2 < 20.5


@pytest.mark.parametrize("n_total", [1, 2, 5, 1000, 2**31 + 7, 150_000_000, TWO32])
def test_rand_below_seq_matches_sequential(n_total):
    count = min(n_total, 3000)
    r = PRNG(KEY)
    expected = [r.rand_below(n_total - i) for i in range(count)]
    assert rand_below_seq(KEY, n_total, count).tolist() == expected


def test_pfy_vectors(vectors):
    v = vectors["primitives"]["pfy"]
    key = bytes.fromhex(v["key"])
    c1000, c7, cbig = v["cases"]
    assert pfy_prefix(key, 1000, 50).tolist() == c1000["first50"]
    assert pfy_dense(key, 7, 7) == c7["all"]
    assert sorted(c7["all"]) == list(range(7))
    assert LazyPFY(key, cbig["N"]).take(50) == cbig["first50"]
    assert pfy_prefix(key, cbig["N"], 50).tolist() == cbig["first50"]


def test_pfy_sparse_dense_vectorised_identical():
    rnd = random.Random(1234)
    for _ in range(120):
        key = rnd.randbytes(32)
        n = rnd.choice([1, 2, 3, 4, 7, 16, 100, 997, 3000])
        count = rnd.randint(0, n)
        dense = pfy_dense(key, n, count)
        assert LazyPFY(key, n).take(count) == dense
        assert pfy_prefix(key, n, count).tolist() == dense


def test_pfy_full_run_is_a_permutation():
    out = pfy_prefix(KEY, 5000, 5000)
    assert np.array_equal(np.sort(out), np.arange(5000))


def test_pfy_is_prefix_stable_and_lazy():
    n = 10_000
    lazy = LazyPFY(KEY, n)
    first = lazy.take(256)
    rest = lazy.take(744)
    assert first + rest == LazyPFY(KEY, n).take(1000) == pfy_prefix(KEY, n, 1000).tolist()
    assert pfy_prefix(KEY, n, 300).tolist() == first + rest[:44]


def test_pfy_sparse_large_n_matches_vectorised():
    n = 3 * 50_000_000
    assert LazyPFY(KEY, n).take(2000) == pfy_prefix(KEY, n, 2000).tolist()
