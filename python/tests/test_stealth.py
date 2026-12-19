"""End-to-end embed / extract (FORMAT.md §5–§8, revision 2)."""

from __future__ import annotations

import numpy as np
import pytest
from conftest import SALT, grad_v1, noise

from stegovault import Payload, StegoError, capacity, embed, extract, kdf, payload_size
from stegovault.layout import embedding_order, public_slots, slot_to_byte
from stegovault.payload import encode_payload, pad_to
from stegovault.stealth import LaneSpec, embed_raw, extract_raw, extract_with_master

PW = "lantern under the bridge"


def _no_message(img, pw):
    with pytest.raises(StegoError) as e:
        extract(img, pw)
    assert e.value.code == "NO_MESSAGE"
    assert str(e.value) == "no message for this password"


def _fixed(**kw):
    return {"unsafe_fixed_salt_for_tests": SALT, **kw}


def test_roundtrip_text_random_salt():
    res = embed(noise(80, 60), PW, Payload.from_text("meet at dawn"))
    assert extract(res.image, PW) == Payload.from_text("meet at dawn")


def test_roundtrip_unicode_and_compression():
    text = "மறைக்கப்பட்ட செய்தி 🗝️ — " * 10
    res = embed(grad_v1(97, 61), PW, Payload.from_text(text), **_fixed())
    assert extract(res.image, PW).text == text
    small = embed(grad_v1(97, 61), PW, Payload.from_text(text), compress="never", **_fixed())
    assert small.bits_written > res.bits_written  # auto compression helped


def test_roundtrip_file():
    blob = np.random.default_rng(5).bytes(500)
    p = Payload.from_file("scan 01.pdf", "application/pdf", blob)
    res = embed(noise(64, 64, 2), PW, p, **_fixed())
    assert extract(res.image, PW) == p


def test_roundtrip_empty_text_both_lanes():
    for lane in (1, 2):
        res = embed(noise(32, 32, 3), PW, Payload.from_text(""), **_fixed(lane_for_real=lane))
        assert extract(res.image, PW) == Payload.from_text("")


def test_single_message_writes_both_lanes_with_equal_length():
    """Chaff fills the other lane: both lanes carry 256 + 8*(256+16) bits."""
    res = embed(noise(64, 64, 4), PW, Payload.from_text("short"), **_fixed())
    assert res.bits_written == 128 + 2 * (256 + 8 * (256 + 16))
    changed = np.nonzero(res.image.reshape(-1) != noise(64, 64, 4).reshape(-1))[0] // 4
    salt_px = set((slot_to_byte(public_slots(64, 64)) // 4).tolist())
    lanes = {int(p) % 2 for p in changed if int(p) not in salt_px}
    assert lanes == {0, 1}  # even (lane 1) and odd (lane 2) pixels both touched


def test_chaff_lane_opens_only_with_its_random_key():
    chaff_master = bytes(range(100, 132))
    chaff = bytes(range(256))
    res = embed(noise(64, 64), PW, Payload.from_text("x"), **_fixed(
        lane_for_real=2, unsafe_chaff_master_for_tests=chaff_master,
        unsafe_chaff_payload_for_tests=chaff))  # fmt: skip
    assert extract_with_master(res.image, chaff_master) == chaff
    assert extract(res.image, PW) == Payload.from_text("x")


def test_random_chaff_differs_each_time():
    a = embed(grad_v1(48, 48), PW, Payload.from_text("x"), **_fixed(lane_for_real=1))
    b = embed(grad_v1(48, 48), PW, Payload.from_text("x"), **_fixed(lane_for_real=1))
    assert not np.array_equal(a.image, b.image)  # same salt+password, fresh chaff
    assert extract(a.image, PW) == extract(b.image, PW)


def test_deniable_each_password_reveals_only_its_own():
    real, fake = Payload.from_text("real secret"), Payload.from_text("shopping list " * 30)
    for lane_for_real in (1, 2):
        res = embed(noise(64, 64, 4), "real pass 1", real, decoy=("decoy pass 2", fake), compress="never",
                    **_fixed(lane_for_real=lane_for_real))  # fmt: skip
        assert extract(res.image, "real pass 1") == real
        assert extract(res.image, "decoy pass 2") == fake
        _no_message(res.image, "third pass 3")
        # both payloads padded to the same length: max(pad(u_real), pad(u_decoy)) = 512
        assert res.bits_written == 128 + 2 * (256 + 8 * (512 + 16))


def test_same_password_rejected_including_nfc():
    for a, b in (("same pass", "same pass"), ("Caf\u00e9 pass", "Cafe\u0301 pass")):
        with pytest.raises(StegoError) as e:
            embed(noise(64, 64), a, Payload.from_text("x"), decoy=(b, Payload.from_text("y")))
        assert e.value.code == "SAME_PASSWORD"


def test_capacity_exact_fits_and_one_more_is_too_large():
    w = h = 40
    cap = capacity(w, h)
    for lane in (1, 2):
        text = "z" * (cap - 10)
        p = Payload.from_text(text)
        assert payload_size(p, "never") == cap
        res = embed(noise(w, h, 7), PW, p, compress="never", **_fixed(lane_for_real=lane))
        assert extract(res.image, PW).text == text
        with pytest.raises(StegoError) as e:
            embed(noise(w, h, 7), PW, Payload.from_text(text + "z"), compress="never", **_fixed())
        assert e.value.code == "TOO_LARGE"


def test_decoy_too_large():
    big = Payload.from_text("q" * capacity(33, 33))
    with pytest.raises(StegoError) as e:
        embed(noise(33, 33), "p1-aaaaaa", Payload.from_text("ok"), compress="never",
              decoy=("p2-bbbbbb", big))  # fmt: skip
    assert e.value.code == "TOO_LARGE"


def test_embed_raw_requires_both_lanes():
    p = pad_to(encode_payload(Payload.from_text("x")), 256)
    with pytest.raises(StegoError) as e:
        embed_raw(noise(64, 64), [LaneSpec(1, p, password=PW)], SALT)
    assert e.value.code == "BAD_INPUT"


def test_wrong_password_and_plain_cover_fail_generically():
    res = embed(noise(64, 64), PW, Payload.from_text("x"), **_fixed())
    _no_message(res.image, PW + "!")
    _no_message(noise(64, 64), PW)


def test_tampering_any_stream_bit_fails():
    cover = noise(48, 48, 8)
    res = embed(
        cover, PW, Payload.from_text("tamper me"), compress="never", **_fixed(lane_for_real=1)
    )
    master = kdf.derive_master(PW, SALT)
    keys = kdf.lane_keys(master, 1)
    nbits = 256 + 8 * (256 + 16)
    order = embedding_order(keys.perm, 1, 48, 48, nbits, public_slots(48, 48))
    for t in (0, 100, 255, 256, 300, 1000, nbits - 1):  # header, body, padding, tag
        bad = res.image.copy()
        bad.reshape(-1)[slot_to_byte(order[t : t + 1])] ^= 1
        _no_message(bad, PW)
    bad = res.image.copy()  # a salt bit: different salt -> different keys
    bad.reshape(-1)[slot_to_byte(public_slots(48, 48)[:1])] ^= 1
    _no_message(bad, PW)


def test_embedding_properties():
    cover = noise(64, 64, 9)
    cover[..., 3] = np.random.default_rng(1).integers(0, 256, (64, 64), dtype=np.uint8)
    cover[0, :, :3] = 0
    cover[1, :, :3] = 255  # saturated values exercise the 0 -> 1 / 255 -> 254 rules
    before = cover.copy()
    res = embed(cover, PW, Payload.from_text("properties " * 40), **_fixed())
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
    res = embed(noise(32, 32)[..., :3].copy(), PW, Payload.from_text("rgb"), **_fixed())
    assert res.image.shape == (32, 32, 4)
    for bad in (np.zeros((32, 32, 4), np.float32), np.zeros((32, 32), np.uint8), "img"):
        with pytest.raises(StegoError) as e:
            embed(bad, PW, Payload.from_text("x"))
        assert e.value.code == "BAD_INPUT"
    with pytest.raises(StegoError) as e:
        embed(noise(16, 15), PW, Payload.from_text("x"))
    assert e.value.code == "IMAGE_TOO_SMALL"
    with pytest.raises(StegoError) as e:
        embed(noise(32, 32), PW, Payload.from_text("x"), lane_for_real=0)
    assert e.value.code == "BAD_INPUT"


def test_deterministic_given_all_test_inputs():
    kw = _fixed(lane_for_real=2, unsafe_chaff_master_for_tests=bytes(32),
                unsafe_chaff_payload_for_tests=bytes(256))  # fmt: skip
    a = embed(grad_v1(64, 64), PW, Payload.from_text("same"), **kw)
    b = embed(grad_v1(64, 64), PW, Payload.from_text("same"), **kw)
    assert np.array_equal(a.image, b.image)


def test_extract_raw_returns_padded_container():
    res = embed(grad_v1(64, 64), PW, Payload.from_text("pad"), compress="never", **_fixed())
    raw = extract_raw(res.image, PW)
    assert len(raw) == 256 and raw.startswith(encode_payload(Payload.from_text("pad"), "never"))
