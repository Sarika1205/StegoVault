"""Key derivation (§4.4), layout and capacity (§5.1–§5.3, §7)."""

from __future__ import annotations

import hashlib

import numpy as np
import pytest
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from stegovault import StegoError, capacity, kdf
from stegovault.layout import (
    capacity_bytes,
    embedding_order,
    lane_size,
    lane_to_global,
    public_keys,
    public_slots,
    slot_to_byte,
    validate_dimensions,
)


def test_kdf_vectors(vectors):
    for case in vectors["primitives"]["kdf"]:
        salt = bytes.fromhex(case["salt"])
        assert bytes(kdf.password_bytes(case["password"])).hex() == case["password_utf8_nfc"]
        master = kdf.derive_master(case["password"], salt)
        assert bytes(master).hex() == case["master"]
        for lane, keys in case["lanes"].items():
            k = kdf.lane_keys(master, int(lane))
            assert bytes(k.enc).hex() == keys["k_enc"]
            assert bytes(k.perm).hex() == keys["k_perm"]
            assert bytes(k.pm).hex() == keys["k_pm"]


def test_kdf_real_scrypt_matches_vector(vectors):
    """Bypass the test cache: plain hashlib.scrypt with the spec parameters."""
    case = vectors["primitives"]["kdf"][0]
    m = hashlib.scrypt(
        case["password"].encode(), salt=bytes.fromhex(case["salt"]),
        n=2**17, r=8, p=1, maxmem=256 * 1024 * 1024, dklen=32,
    )  # fmt: skip
    assert m.hex() == case["master"]


def test_hkdf_matches_cryptography():
    master = bytes(range(32))
    for info in (b"StegoVault/v2/enc/\x00", b"StegoVault/v2/pm/\x02"):
        ref = HKDF(algorithm=hashes.SHA256(), length=32, salt=None, info=info).derive(master)
        assert bytes(kdf.hkdf32(master, info)) == ref


def test_nfc_equivalent_passwords_give_same_bytes():
    assert kdf.password_bytes("Cafe\u0301") == kdf.password_bytes("Caf\u00e9")


@pytest.mark.parametrize("pw", ["", "x" * 1025, "\u00e9" * 513, "bad\ud800surrogate"])
def test_password_length_and_validity(pw):
    with pytest.raises(StegoError) as e:
        kdf.password_bytes(pw)
    assert e.value.code == "BAD_INPUT"


def test_password_limits_inclusive():
    assert len(kdf.password_bytes("x")) == 1
    assert len(kdf.password_bytes("x" * 1024)) == 1024
    assert len(kdf.password_bytes("\u00e9" * 512)) == 1024


def test_wipe_zeroes_key_material():
    keys = kdf.lane_keys(bytes(range(32)), 1)
    keys.wipe()
    assert keys.enc == bytearray(32) and keys.perm == bytearray(32) and keys.pm == bytearray(32)


@pytest.mark.parametrize(("w", "h"), [(16, 16), (17, 19), (97, 61), (64, 64)])
def test_lanes_partition_all_slots(w, h):
    n0 = 3 * w * h
    g1 = lane_to_global(1, np.arange(lane_size(1, w, h)))
    g2 = lane_to_global(2, np.arange(lane_size(2, w, h)))
    assert len(g1) + len(g2) == n0
    both = np.concatenate([g1, g2])
    assert np.array_equal(np.sort(both), np.arange(n0))
    assert np.all((g1 // 3) % 2 == 0) and np.all((g2 // 3) % 2 == 1)


def test_slot_to_byte_never_touches_alpha():
    offs = slot_to_byte(np.arange(3 * 20 * 20))
    assert np.all(offs % 4 != 3)
    assert len(np.unique(offs)) == len(offs)


def test_public_layout_vector(vectors):
    v = vectors["primitives"]["public"]
    k_pub, k_pub_pm = public_keys(v["width"], v["height"])
    assert k_pub.hex() == v["k_pub"] and k_pub_pm.hex() == v["k_pub_pm"]
    s = public_slots(v["width"], v["height"])
    assert s[:16].tolist() == v["s_pub_first16"]
    assert len(set(s.tolist())) == 128


def test_order_skips_public_slots_and_is_distinct():
    w = h = 16  # tiny: many draws collide with S_pub
    s_pub = public_slots(w, h)
    n = lane_size(1, w, h) - int(np.isin(s_pub, lane_to_global(1, np.arange(384))).sum())
    order = embedding_order(b"\x07" * 32, 1, w, h, n, s_pub)
    assert len(order) == n
    assert not np.isin(order, s_pub).any()
    assert len(np.unique(order)) == n
    with pytest.raises(ValueError):
        embedding_order(b"\x07" * 32, 1, w, h, n + 1, s_pub)


def test_capacity_formula():
    assert capacity_bytes(2, 64, 64) == (3 * 2048 - 128) // 8 - 48 == 704
    assert capacity(64, 64) == 704  # per message = lane 2, with or without a decoy
    assert capacity(97, 61) == capacity_bytes(2, 97, 61)
    assert lane_size(1, 97, 61) == lane_size(2, 97, 61) + 3  # odd pixel count
    assert capacity(16, 16) == 0  # lane 2 too small: clipped to 0
    assert capacity(20, 20) == (3 * 200 - 128) // 8 - 48


def test_lane_zero_is_reserved():
    for fn in (lambda: lane_size(0, 64, 64), lambda: kdf.lane_keys(bytes(32), 0),
               lambda: lane_to_global(0, np.arange(3))):  # fmt: skip
        with pytest.raises(ValueError):
            fn()


@pytest.mark.parametrize(
    ("w", "h", "code"),
    [
        (15, 100, "IMAGE_TOO_SMALL"),
        (100, 15, "IMAGE_TOO_SMALL"),
        (10_000, 5_001, "IMAGE_TOO_LARGE"),
    ],
)
def test_dimension_limits(w, h, code):
    with pytest.raises(StegoError) as e:
        validate_dimensions(w, h)
    assert e.value.code == code


def test_dimension_limit_inclusive():
    validate_dimensions(16, 16)
    validate_dimensions(10_000, 5_000)  # exactly 50 MP
