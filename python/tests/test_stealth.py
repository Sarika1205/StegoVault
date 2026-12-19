"""End-to-end embed / extract (§5–§8)."""

from __future__ import annotations

import numpy as np
import pytest
from conftest import SALT, grad_v1, noise

from stegovault import Payload, StegoError, capacity, embed, extract, payload_size
from stegovault.layout import public_slots, slot_to_byte
from stegovault.stealth import embed_raw, extract_raw

PW = "lantern under the bridge"


def _no_message(img, pw):
    with pytest.raises(StegoError) as e:
        extract(img, pw)
    assert e.value.code == "NO_MESSAGE"
    assert str(e.value) == "no message for this password"


def test_roundtrip_text_random_salt():
    cover = noise(80, 60)
    res = embed(cover, PW, Payload.from_text("meet at dawn"))
    assert extract(res.image, PW) == Payload.from_text("meet at dawn")


def test_roundtrip_unicode_and_compression():
    text = "மறைக்கப்பட்ட செய்தி 🗝️ — " * 30
    res = embed(grad_v1(97, 61), PW, Payload.from_text(text), salt=SALT)
    assert extract(res.image, PW).text == text
    small = embed(grad_v1(97, 61), PW, Payload.from_text(text), compress="never", salt=SALT)
    assert small.bits_written > res.bits_written  # auto compression helped


def test_roundtrip_file():
    blob = np.random.default_rng(5).bytes(700)
    p = Payload.from_file("scan 01.pdf", "application/pdf", blob)
    res = embed(noise(64, 64, 2), PW, p, salt=SALT)
    assert extract(res.image, PW) == p


def test_roundtrip_empty_text():
    res = embed(noise(32, 32, 3), PW, Payload.from_text(""), salt=SALT)
    assert extract(res.image, PW) == Payload.from_text("")


def test_deniable_each_password_reveals_only_its_own():
    real, fake = Payload.from_text("real secret"), Payload.from_text("shopping list")
    for lane_for_real in (1, 2):
        res = embed(noise(64, 64, 4), "real pass 1", real, decoy=("decoy pass 2", fake),
                    salt=SALT, lane_for_real=lane_for_real)  # fmt: skip
        assert extract(res.image, "real pass 1") == real
        assert extract(res.image, "decoy pass 2") == fake
        _no_message(res.image, "third pass 3")


def test_deniable_lanes_use_disjoint_pixels():
    cover = noise(48, 48, 6)
    a = embed_raw(cover, [("pa-123456", b"\x01\x00\x00\x00\x00\x00", 1),
                          ("pb-123456", b"\x01\x00\x00\x00\x00\x00", 2)], SALT)  # fmt: skip
    changed = np.nonzero(a.image.reshape(-1) != cover.reshape(-1))[0]
    pixels = changed // 4
    salt_pixels = set((slot_to_byte(public_slots(48, 48)) // 4).tolist())
    odd = {int(p) for p in pixels if p % 2 == 1 and int(p) not in salt_pixels}
    even = {int(p) for p in pixels if p % 2 == 0 and int(p) not in salt_pixels}
    assert odd and even


def test_same_password_rejected_including_nfc():
    for a, b in (("same pass", "same pass"), ("Caf\u00e9 pass", "Cafe\u0301 pass")):
        with pytest.raises(StegoError) as e:
            embed(noise(64, 64), a, Payload.from_text("x"), decoy=(b, Payload.from_text("y")))
        assert e.value.code == "SAME_PASSWORD"


def test_capacity_exact_fits_and_one_more_is_too_large():
    w = h = 40
    cap = capacity(w, h)
    data = b"\x01\x00" + (cap - 6).to_bytes(4, "big") + b"z" * (cap - 6)
    res = embed_raw(noise(w, h, 7), [(PW, data, 0)], SALT)
    assert extract_raw(res.image, PW) == data
    with pytest.raises(StegoError) as e:
        embed_raw(noise(w, h, 7), [(PW, data + b"z", 0)], SALT)
    assert e.value.code == "TOO_LARGE"


def test_too_large_text_via_public_api():
    big = Payload.from_text("".join(chr(33 + i % 90) for i in range(capacity(32, 32) + 1)))
    assert payload_size(big, "never") > capacity(32, 32)
    with pytest.raises(StegoError) as e:
        embed(noise(32, 32), PW, big, compress="never")
    assert e.value.code == "TOO_LARGE"


def test_deniable_capacity_applies_per_lane():
    cap2 = capacity(33, 33, deniable=True)
    ok = b"\x01\x00" + (cap2 - 6).to_bytes(4, "big") + b"q" * (cap2 - 6)
    embed_raw(noise(33, 33), [("p1-aaaaaa", ok, 1), ("p2-bbbbbb", ok, 2)], SALT)
    with pytest.raises(StegoError) as e:
        embed_raw(noise(33, 33), [("p1-aaaaaa", ok, 1), ("p2-bbbbbb", ok + b"q", 2)], SALT)
    assert e.value.code == "TOO_LARGE"


def test_wrong_password_and_plain_cover_fail_generically():
    res = embed(noise(64, 64), PW, Payload.from_text("x"), salt=SALT)
    _no_message(res.image, PW + "!")
    _no_message(noise(64, 64), PW)


def test_tampering_any_stream_bit_fails():
    from stegovault import kdf
    from stegovault.layout import embedding_order

    cover = noise(48, 48, 8)
    res = embed(cover, PW, Payload.from_text("tamper me"), salt=SALT, compress="never")
    master = kdf.derive_master(PW, SALT)
    keys = kdf.lane_keys(master, 0)
    nbits = res.bits_written - 128
    order = embedding_order(keys.perm, 0, 48, 48, nbits, public_slots(48, 48))
    for t in (0, 100, 255, 256, 300, nbits - 1):
        bad = res.image.copy()
        bad.reshape(-1)[slot_to_byte(order[t : t + 1])] ^= 1
        _no_message(bad, PW)
    # flipping a salt bit changes the salt -> different keys -> generic failure
    bad = res.image.copy()
    bad.reshape(-1)[slot_to_byte(public_slots(48, 48)[:1])] ^= 1
    _no_message(bad, PW)


def test_embedding_properties():
    cover = noise(64, 64, 9)
    cover[..., 3] = np.random.default_rng(1).integers(0, 256, (64, 64), dtype=np.uint8)
    cover[0, :, :3] = 0
    cover[1, :, :3] = 255  # saturated values exercise the 0 -> 1 / 255 -> 254 rules
    before = cover.copy()
    res = embed(cover, PW, Payload.from_text("properties " * 40), salt=SALT)
    assert np.array_equal(cover, before), "cover must not be modified"
    diff = res.image.astype(int) - cover.astype(int)
    assert np.all(np.abs(diff) <= 1)
    assert np.all(diff[..., 3] == 0), "alpha never changes"
    assert res.changed_slots == int(np.count_nonzero(diff))
    assert res.changed_slots <= res.bits_written
    assert res.fill == res.bits_written / (3 * 64 * 64)
    assert 50 < res.psnr < 100
    assert extract(res.image, PW).text == "properties " * 40


def test_rgb_input_accepted_and_bad_input_rejected():
    res = embed(noise(32, 32)[..., :3].copy(), PW, Payload.from_text("rgb"), salt=SALT)
    assert res.image.shape == (32, 32, 4)
    for bad in (np.zeros((32, 32, 4), np.float32), np.zeros((32, 32), np.uint8), "img"):
        with pytest.raises(StegoError) as e:
            embed(bad, PW, Payload.from_text("x"))
        assert e.value.code == "BAD_INPUT"
    with pytest.raises(StegoError) as e:
        embed(noise(16, 15), PW, Payload.from_text("x"))
    assert e.value.code == "IMAGE_TOO_SMALL"


def test_deterministic_given_salt():
    a = embed(grad_v1(40, 40), PW, Payload.from_text("same"), salt=SALT)
    b = embed(grad_v1(40, 40), PW, Payload.from_text("same"), salt=SALT)
    assert np.array_equal(a.image, b.image)


def test_random_salt_differs_between_encodes():
    a = embed(grad_v1(40, 40), PW, Payload.from_text("same"))
    b = embed(grad_v1(40, 40), PW, Payload.from_text("same"))
    assert not np.array_equal(a.image, b.image)
