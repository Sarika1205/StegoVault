"""The shared vectors reproduce bit-exactly, plus an independent re-implementation.

``independent_embed`` below is a deliberately naive, from-the-spec encoder that
imports nothing from ``stegovault``: if it agrees with the vectors, the vectors
encode the spec and not just the package's own helpers.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import unicodedata

import numpy as np
import pytest
from conftest import VECTORS_DIR, grad_v1
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from stegovault import StegoError, extract, kdf
from stegovault.image import load_rgba
from stegovault.layout import embedding_order, public_keys, public_slots
from stegovault.stealth import LaneSpec, embed_raw, extract_raw, extract_with_master

ALL = json.loads((VECTORS_DIR / "vectors.json").read_text(encoding="utf-8"))


def _sha(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def _payload_obj(p):
    if p.kind == "text":
        return {"kind": "text", "text": p.text}
    return {"kind": "file", "name": p.name, "mime": p.mime, "data": p.data.hex()}


def _ids(items):
    return [v["name"] for v in items]


def _lane_specs(vec) -> list[LaneSpec]:
    specs = [
        LaneSpec(
            m["lane"], bytes.fromhex(m["payload_plain"]), password=m["password"], role=m["role"]
        )  # fmt: skip
        for m in vec["messages"]
    ]
    if vec["chaff"]:
        c = vec["chaff"]
        specs.append(LaneSpec(c["lane"], bytes.fromhex(c["payload"]),
                              master=bytes.fromhex(c["master"]), role="chaff"))  # fmt: skip
    return specs


def test_vectors_header(vectors):
    assert vectors["spec"].startswith("docs/FORMAT.md v2")
    assert len(vectors["vectors"]) >= 5 and len(vectors["negative"]) >= 3


@pytest.mark.parametrize("vec", ALL["vectors"], ids=_ids(ALL["vectors"]))
def test_vector_encode_bit_exact(vec):
    w, h = vec["width"], vec["height"]
    cover = grad_v1(w, h)
    assert _sha(cover.tobytes()) == vec["cover_rgba_sha256"]
    salt = bytes.fromhex(vec["salt"])
    k_pub, k_pub_pm = public_keys(w, h)
    assert (k_pub.hex(), k_pub_pm.hex()) == (vec["k_pub"], vec["k_pub_pm"])
    s_pub = public_slots(w, h)
    assert s_pub[:16].tolist() == vec["s_pub_first16"]

    entries = [(m["lane"], m["password"], None, m["intermediates"]) for m in vec["messages"]]
    if vec["chaff"]:
        c = vec["chaff"]
        entries.append((c["lane"], None, bytes.fromhex(c["master"]), c["intermediates"]))
    assert sorted(e[0] for e in entries) == [1, 2]
    for lane, pw, chaff_master, im in entries:
        master = kdf.derive_master(pw, salt) if pw is not None else bytearray(chaff_master)
        keys = kdf.lane_keys(master, lane)
        assert bytes(master).hex() == im["master"]
        assert bytes(keys.enc).hex() == im["k_enc"]
        assert bytes(keys.perm).hex() == im["k_perm"]
        assert bytes(keys.pm).hex() == im["k_pm"]
        order = embedding_order(keys.perm, lane, w, h, 32, s_pub)
        assert order.tolist() == im["order_first32"]

    trace: dict = {}
    res = embed_raw(cover, _lane_specs(vec), salt, trace)
    by_lane = {tr["lane"]: tr for tr in trace["lanes"]}
    for lane, _, _, im in entries:
        tr = by_lane[lane]
        assert tr["header_plain"] == im["header_plain"]
        assert tr["hdr_ct"] == im["hdr_ct"]
        assert _sha(bytes.fromhex(tr["body_ct"])) == im["body_ct_sha256"]
        assert len(tr["order"]) == im["stream_bits"]
    exp = vec["expected"]
    assert _sha(res.image.tobytes()) == exp["stego_rgba_sha256"]
    assert res.changed_slots == exp["changed_slots"]
    assert res.bits_written == exp["bits_written"]


@pytest.mark.parametrize("vec", ALL["vectors"], ids=_ids(ALL["vectors"]))
def test_vector_png_decodes(vec):
    img = load_rgba((VECTORS_DIR / vec["expected"]["png"]).read_bytes())
    assert _sha(img.tobytes()) == vec["expected"]["stego_rgba_sha256"]
    for m in vec["messages"]:
        assert extract_raw(img, m["password"]).hex() == m["payload_plain"]
        assert _payload_obj(extract(img, m["password"])) == m["payload"]
        assert len(bytes.fromhex(m["payload_plain"])) == m["payload_padded_len"]
    if vec["chaff"]:
        chaff = extract_with_master(img, bytes.fromhex(vec["chaff"]["master"]))
        assert chaff.hex() == vec["chaff"]["payload"]


def test_lanes_have_equal_length(vectors):
    for vec in vectors["vectors"]:
        lens = [m["payload_padded_len"] for m in vec["messages"]]
        if vec["chaff"]:
            lens.append(len(vec["chaff"]["payload"]) // 2)
        assert len(lens) == 2 and lens[0] == lens[1], vec["name"]


@pytest.mark.parametrize("neg", ALL["negative"], ids=_ids(ALL["negative"]))
def test_negative_vectors(neg):
    if neg["base"] is None:
        img = grad_v1(neg["width"], neg["height"])
    else:
        base = next(v for v in ALL["vectors"] if v["name"] == neg["base"])
        img = load_rgba((VECTORS_DIR / base["expected"]["png"]).read_bytes())
    if neg["tamper"] is not None:
        img = img.copy()
        img.reshape(-1)[neg["tamper"]["byte_offset"]] ^= 1
        assert _sha(img.tobytes()) == neg["tampered_rgba_sha256"]
        assert np.array_equal(load_rgba((VECTORS_DIR / neg["png"]).read_bytes()), img)
    with pytest.raises(StegoError) as e:
        extract(img, neg["password"])
    assert e.value.code == neg["expected_error"] == "NO_MESSAGE"


def test_vectors_are_reproducible(tmp_path):
    """Regenerating from the current code gives byte-identical JSON and PNGs."""
    import gen_vectors

    doc = gen_vectors.build(tmp_path)
    assert gen_vectors.dumps(doc) == (VECTORS_DIR / "vectors.json").read_text(encoding="utf-8")
    for png in tmp_path.glob("*.png"):
        assert png.read_bytes() == (VECTORS_DIR / png.name).read_bytes(), png.name


# --------------------------------------------------------------------------- independent


class _Prng:
    def __init__(self, key: bytes) -> None:
        self.enc = Cipher(algorithms.AES(key), modes.CTR(bytes(16))).encryptor()
        self.buf = b""

    def u32(self) -> int:
        if len(self.buf) < 4:
            self.buf += self.enc.update(bytes(4096))
        r, self.buf = int.from_bytes(self.buf[:4], "big"), self.buf[4:]
        return r

    def below(self, n: int) -> int:
        lim = 2**32 - (2**32 % n)
        while True:
            r = self.u32()
            if r < lim:
                return r % n


def _pfy(key: bytes, n: int):
    rng, a = _Prng(key), {}
    for i in range(n):
        j = i + rng.below(n - i)
        a[i], a[j] = a.get(j, j), a.get(i, i)
        yield a[i]


def _bit(stream: bytes, t: int) -> int:
    return (stream[t >> 3] >> (7 - (t & 7))) & 1


def _hkdf(master: bytes, info: bytes) -> bytes:
    prk = hmac.new(bytes(32), master, hashlib.sha256).digest()
    return hmac.new(prk, info + b"\x01", hashlib.sha256).digest()


def independent_embed(cover, lanes, salt: bytes) -> np.ndarray:
    """lanes: [(lane, payload_bytes, password_or_None, master_or_None)]."""
    h, w = cover.shape[:2]
    buf = bytearray(cover.tobytes())

    def write(slot: int, b: int, dbit: int) -> None:
        off = 4 * (slot // 3) + slot % 3
        v = buf[off]
        if v & 1 != b:
            buf[off] = 1 if v == 0 else 254 if v == 255 else (v + 1 if dbit else v - 1)

    dims = w.to_bytes(4, "big") + h.to_bytes(4, "big")
    k_pub = hashlib.sha256(b"StegoVault/v2/public" + dims).digest()
    k_pub_pm = hashlib.sha256(b"StegoVault/v2/public-pm" + dims).digest()
    gen = _pfy(k_pub, 3 * w * h)
    s_pub = [next(gen) for _ in range(128)]
    pm_pub = Cipher(algorithms.AES(k_pub_pm), modes.CTR(bytes(16))).encryptor().update(bytes(16))
    for i, s in enumerate(s_pub):
        write(s, _bit(salt, i), _bit(pm_pub, i))
    s_pub_set = set(s_pub)

    for lane, payload, pw, master in lanes:
        if master is None:
            p = unicodedata.normalize("NFC", pw).encode()
            master = hashlib.scrypt(p, salt=salt, n=2**17, r=8, p=1, maxmem=2**28, dklen=32)
        k_enc = _hkdf(master, b"StegoVault/v2/enc/" + bytes([lane]))
        k_perm = _hkdf(master, b"StegoVault/v2/perm/" + bytes([lane]))
        k_pm = _hkdf(master, b"StegoVault/v2/pm/" + bytes([lane]))
        header = b"SV\x02" + bytes([lane, 1, 0, 0, 0]) + (len(payload) + 16).to_bytes(4, "big")
        header += bytes(4)
        g = AESGCM(k_enc)
        stream = g.encrypt(bytes(11) + b"\x01", header, b"SV2H" + salt)
        stream += g.encrypt(bytes(11) + b"\x02", payload, b"SV2B" + salt + header)
        nbits = 8 * len(stream)
        enc = Cipher(algorithms.AES(k_pm), modes.CTR(bytes(16))).encryptor()
        pm = enc.update(bytes(len(stream)))
        n_lane = 3 * ((w * h + 1) // 2) if lane == 1 else 3 * (w * h // 2)
        t = 0
        for n in _pfy(k_perm, n_lane):
            if t == nbits:
                break
            gs = 3 * (2 * (n // 3) + (lane - 1)) + n % 3
            if gs in s_pub_set:
                continue
            write(gs, _bit(stream, t), _bit(pm, t))
            t += 1
    return np.frombuffer(bytes(buf), dtype=np.uint8).reshape(cover.shape)


@pytest.mark.parametrize("name", ["a-text-ascii", "d-deniable", "e-full-capacity"])
def test_independent_implementation_matches_vectors(name):
    vec = next(v for v in ALL["vectors"] if v["name"] == name)
    lanes = [(m["lane"], bytes.fromhex(m["payload_plain"]), m["password"], None)
             for m in vec["messages"]]  # fmt: skip
    if vec["chaff"]:
        c = vec["chaff"]
        lanes.append((c["lane"], bytes.fromhex(c["payload"]), None, bytes.fromhex(c["master"])))
    out = independent_embed(grad_v1(vec["width"], vec["height"]), lanes,
                            bytes.fromhex(vec["salt"]))  # fmt: skip
    assert _sha(out.tobytes()) == vec["expected"]["stego_rgba_sha256"]
