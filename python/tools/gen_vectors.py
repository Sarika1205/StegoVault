"""Generate the shared interop test vectors: vectors/v2/vectors.json + PNGs.

Usage (from the repo root):

    PYTHONPATH=python python python/tools/gen_vectors.py [--out vectors/v2] [--check]

``--check`` regenerates in memory and fails if the committed JSON differs.
Everything is deterministic: salts are fixed, covers are the "grad-v1" formula.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
from pathlib import Path

import numpy as np

from stegovault import kdf
from stegovault.errors import StegoError
from stegovault.image import encode_png, load_rgba
from stegovault.layout import capacity_bytes, public_keys, public_slots, slot_to_byte
from stegovault.payload import Payload, decode_payload, encode_payload
from stegovault.pfy import pfy_dense
from stegovault.prng import PRNG, keystream
from stegovault.stealth import embed_raw, extract, extract_raw

REPO = Path(__file__).resolve().parents[2]
TAMIL = "மறைக்கப்பட்ட செய்தி"


def grad_v1(w: int, h: int) -> np.ndarray:
    """FORMAT.md §11 cover "grad-v1"."""
    y, x = np.mgrid[0:h, 0:w].astype(np.int64)
    img = np.empty((h, w, 4), dtype=np.uint8)
    for c in range(3):
        img[..., c] = ((x * 7 + y * 13 + c * 31 + ((x * y) % 17) * 5) % 256).astype(np.uint8)
    img[..., 3] = 255
    return img


def fixed_salt(name: str) -> bytes:
    return hashlib.sha256(b"stegovault-vector-salt/" + name.encode()).digest()[:16]


def sha256(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def payload_json(p: Payload) -> dict:
    if p.kind == "text":
        return {"kind": "text", "text": p.text}
    return {"kind": "file", "name": p.name, "mime": p.mime, "data": p.data.hex()}


def primitives() -> dict:
    key = bytes(range(32))
    prng = PRNG(key)
    rb_cases = []
    for n in (1, 2, 3, 7, 1000, 2**31 + 1, 2**32 - 1, 2**32):
        r = PRNG(key)
        rb_cases.append({"n": n, "first20": [r.rand_below(n) for _ in range(20)]})
    kdf_cases = []
    salt = bytes(range(16))
    for label, pw in (
        ("ascii", "correct horse battery staple"),
        ("nfc-composed", "Caf\u00e9 \u0bae\u0bb1\u0bc8"),
        ("nfc-decomposed (must equal nfc-composed)", "Cafe\u0301 \u0bae\u0bb1\u0bc8"),
    ):
        master = kdf.derive_master(pw, salt)
        kdf_cases.append(
            {
                "label": label,
                "password": pw,
                "password_utf8_raw": pw.encode("utf-8").hex(),
                "password_utf8_nfc": bytes(kdf.password_bytes(pw)).hex(),
                "salt": salt.hex(),
                "master": bytes(master).hex(),
                "lanes": {
                    str(lane): {
                        "k_enc": bytes(k.enc).hex(),
                        "k_perm": bytes(k.perm).hex(),
                        "k_pm": bytes(k.pm).hex(),
                    }
                    for lane in (0, 1, 2)
                    for k in [kdf.lane_keys(master, lane)]
                },
            }
        )
    k_pub, k_pub_pm = public_keys(64, 64)
    return {
        "prng": {
            "key": key.hex(),
            "keystream_first64": keystream(key, 64).hex(),
            "next_u32_first8": [prng.next_u32() for _ in range(8)],
        },
        "rand_below": {
            "key": key.hex(),
            "note": "each case starts from a fresh PRNG(key)",
            "cases": rb_cases,
        },
        "pfy": {
            "key": key.hex(),
            "cases": [
                {"N": 1000, "first50": pfy_dense(key, 1000, 50)},
                {"N": 7, "all": pfy_dense(key, 7, 7)},
                {"N": 3 * 2**24, "first50": _pfy_big(key)},
            ],
        },
        "kdf": kdf_cases,
        "public": {
            "width": 64,
            "height": 64,
            "k_pub": k_pub.hex(),
            "k_pub_pm": k_pub_pm.hex(),
            "s_pub_first16": public_slots(64, 64)[:16].tolist(),
        },
    }


def _pfy_big(key: bytes) -> list[int]:
    from stegovault.pfy import LazyPFY

    return LazyPFY(key, 3 * 2**24).take(50)


def make_vector(
    name: str,
    desc: str,
    w: int,
    h: int,
    messages: list[tuple[str, str, Payload, bytes, int]],  # role, pw, payload, bytes, lane
    out_dir: Path,
) -> tuple[dict, np.ndarray, dict]:
    cover = grad_v1(w, h)
    salt = fixed_salt(name)
    trace: dict = {}
    res = embed_raw(cover, [(pw, data, lane) for _, pw, _, data, lane in messages], salt, trace)
    stego = res.image
    png = encode_png(stego)
    (out_dir / f"{name}.png").write_bytes(png)
    assert np.array_equal(load_rgba(png), stego)

    msgs = []
    for (role, pw, payload, data, lane), tr in zip(messages, trace["lanes"], strict=True):
        assert tr["lane"] == lane
        decoded = extract(stego, pw)
        assert decoded == payload, (name, role)
        assert extract_raw(stego, pw) == data
        msgs.append(
            {
                "role": role,
                "password": pw,
                "lane": lane,
                "payload": payload_json(payload),
                "payload_plain": data.hex(),
                "payload_len": len(data),
                "compressed": bool(data[1] & 1),
                "capacity_bytes": capacity_bytes(lane, w, h),
                "intermediates": {
                    "master": tr["master"],
                    "k_enc": tr["k_enc"],
                    "k_perm": tr["k_perm"],
                    "k_pm": tr["k_pm"],
                    "order_first32": tr["order"][:32],
                    "header_plain": tr["header_plain"],
                    "hdr_ct": tr["hdr_ct"],
                    "body_ct_sha256": sha256(bytes.fromhex(tr["body_ct"])),
                    "stream_bits": len(tr["order"]),
                },
            }
        )
    k_pub, k_pub_pm = public_keys(w, h)
    vec = {
        "name": name,
        "description": desc,
        "width": w,
        "height": h,
        "cover": "grad-v1",
        "cover_rgba_sha256": sha256(cover.tobytes()),
        "salt": salt.hex(),
        "k_pub": k_pub.hex(),
        "k_pub_pm": k_pub_pm.hex(),
        "s_pub_first16": trace["s_pub"][:16],
        "messages": msgs,
        "expected": {
            "stego_rgba_sha256": sha256(stego.tobytes()),
            "changed_slots": res.changed_slots,
            "bits_written": res.bits_written,
            "fill": round(res.fill, 9),
            "psnr": round(res.psnr, 6),
            "png": f"{name}.png",
        },
    }
    return vec, stego, trace


def tamper(stego: np.ndarray, slot: int) -> tuple[np.ndarray, int]:
    out = stego.copy()
    flat = out.reshape(-1)
    off = int(slot_to_byte(np.array([slot]))[0])
    flat[off] ^= 1
    return out, off


def build(out_dir: Path) -> dict:
    out_dir.mkdir(parents=True, exist_ok=True)
    pw_a = "correct horse battery staple"
    vectors, negatives = [], []

    # (a) 64x64 short ASCII text, never compressed
    pa = Payload.from_text("Meet at the old mill at dawn.")
    va, sa, ta = make_vector(
        "a-text-ascii",
        "64x64, short ASCII text, compress=never",
        64,
        64,
        [("real", pw_a, pa, encode_payload(pa, "never"), 0)],
        out_dir,
    )
    vectors.append(va)

    # (b) odd size, unicode (Tamil + emoji), compressed
    pb = Payload.from_text((f"{TAMIL} \U0001f5dd\ufe0f\U0001f441 — the ink is dry. ") * 4)
    db = encode_payload(pb, "auto")
    assert db[1] & 1, "vector b must be compressed"
    vb, _, _ = make_vector(
        "b-text-unicode-odd",
        "97x61 (odd sizes), Tamil + emoji text, deflate-raw compressed",
        97,
        61,
        [("real", "நூலகம் library 🔑 key", pb, db, 0)],
        out_dir,
    )
    vectors.append(vb)

    # (c) file payload, compressed
    blob = b"".join(hashlib.sha256(bytes([i])).digest()[:8] for i in range(40)) + b"\x00" * 300
    pc = Payload.from_file("field-notes.bin", "application/octet-stream", blob)
    dc = encode_payload(pc, "auto")
    assert dc[1] & 1
    vc, _, _ = make_vector(
        "c-file-compressed",
        "128x128, file payload (name, mime, binary), compressed",
        128,
        128,
        [("real", "dead drop 42 under the bridge", pc, dc, 0)],
        out_dir,
    )
    vectors.append(vc)

    # (d) deniable: real in lane 1, decoy in lane 2
    preal = Payload.from_text("The real list is in locker 17.")
    pdec = Payload.from_text("Grocery list: eggs, rice, tea.")
    vd, _, _ = make_vector(
        "d-deniable",
        "96x96 deniable: real message lane 1, decoy lane 2 (laneForReal=1)",
        96,
        96,
        [
            ("real", "real-password lantern 9", preal, encode_payload(preal, "never"), 1),
            ("decoy", "decoy-password kettle 3", pdec, encode_payload(pdec, "never"), 2),
        ],
        out_dir,
    )
    vectors.append(vd)

    # (e) exactly at capacity
    cap = capacity_bytes(0, 64, 64)
    text = "".join(chr(0x21 + (i * 7) % 94) for i in range(cap - 6))
    pe = Payload.from_text(text)
    de = encode_payload(pe, "never")
    assert len(de) == cap
    ve, _, _ = make_vector(
        "e-full-capacity",
        f"64x64, payload of exactly capacity_bytes(0) = {cap} bytes, compress=never",
        64,
        64,
        [("real", "full to the brim 1472", pe, de, 0)],
        out_dir,
    )
    vectors.append(ve)

    # (f) wrong password on vector a
    negatives.append(
        {
            "name": "f-wrong-password",
            "description": "vector a's image, wrong password",
            "base": "a-text-ascii",
            "password": "correct horse battery stapler",
            "tamper": None,
            "expected_error": "NO_MESSAGE",
        }
    )
    # (g) one flipped LSB inside HDR_CT
    order_a = ta["lanes"][0]["order"]
    for neg_name, desc, bit_index in (
        ("g-tamper-header", "vector a with one LSB flipped at header bit 5", 5),
        ("h-tamper-body", "vector a with one LSB flipped at body bit 35", 256 + 35),
    ):
        slot = order_a[bit_index]
        img, off = tamper(sa, slot)
        (out_dir / f"{neg_name}.png").write_bytes(encode_png(img))
        try:
            extract(img, pw_a)
            raise AssertionError("tampered vector decoded")
        except StegoError as e:
            assert e.code == "NO_MESSAGE"
        negatives.append(
            {
                "name": neg_name,
                "description": desc,
                "base": "a-text-ascii",
                "password": pw_a,
                "tamper": {"stream_bit": bit_index, "slot": slot, "byte_offset": off, "op": "xor 1"},
                "tampered_rgba_sha256": sha256(img.tobytes()),
                "png": f"{neg_name}.png",
                "expected_error": "NO_MESSAGE",
            }
        )
    # (i) untouched cover
    negatives.append(
        {
            "name": "i-no-message",
            "description": "plain grad-v1 64x64 cover, no message embedded",
            "base": None,
            "cover": "grad-v1",
            "width": 64,
            "height": 64,
            "password": pw_a,
            "tamper": None,
            "expected_error": "NO_MESSAGE",
        }
    )
    # (j) deniable: the real password does not reveal the decoy and vice versa is
    # covered by d; here, a third password must fail.
    negatives.append(
        {
            "name": "j-deniable-third-password",
            "description": "vector d's image, a password that is neither real nor decoy",
            "base": "d-deniable",
            "password": "neither of them",
            "tamper": None,
            "expected_error": "NO_MESSAGE",
        }
    )
    for neg in negatives:
        if neg["tamper"] is None:
            if neg["base"] is None:
                img = grad_v1(neg["width"], neg["height"])
            else:
                img = load_rgba((out_dir / f"{neg['base']}.png").read_bytes())
            try:
                extract(img, neg["password"])
                raise AssertionError(neg["name"])
            except StegoError as e:
                assert e.code == "NO_MESSAGE"

    # sanity: decoding the payloads from their plain bytes round-trips
    for v in vectors:
        for m in v["messages"]:
            assert payload_json(decode_payload(bytes.fromhex(m["payload_plain"]))) == m["payload"]

    return {
        "spec": "docs/FORMAT.md v2",
        "generator": "python/tools/gen_vectors.py",
        "conventions": {
            "hex": "lowercase hex strings for byte strings",
            "slots": "global slot indices, slot s -> RGBA byte offset 4*floor(s/3) + s mod 3",
            "stego_rgba_sha256": "SHA-256 of the raw (H*W*4) RGBA buffer, row-major",
            "bits_written": "128 salt bits + 256 header bits + 8*body_len per message",
            "changed_slots": "number of RGBA bytes whose value differs from the cover",
            "fill": "bits_written / (3*W*H)",
            "psnr": "dB over the R,G,B channels (alpha excluded)",
            "payload_plain": "exact container bytes (§5.5) after optional compression; "
            "encoders compare from these bytes",
        },
        "primitives": primitives(),
        "vectors": vectors,
        "negative": negatives,
    }


def dumps(doc: dict) -> str:
    """Pretty JSON with integer arrays kept on one line."""
    text = json.dumps(doc, indent=2, ensure_ascii=False)
    text = re.sub(
        r"\[\s*(-?\d+(?:,\s*-?\d+)*)\s*\]",
        lambda m: "[" + ", ".join(x.strip() for x in m.group(1).split(",")) + "]",
        text,
    )
    return text + "\n"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=str(REPO / "vectors" / "v2"))
    ap.add_argument("--check", action="store_true", help="fail if vectors.json would change")
    args = ap.parse_args()
    out_dir = Path(args.out)
    doc = build(out_dir)
    text = dumps(doc)
    target = out_dir / "vectors.json"
    if args.check:
        if not target.exists() or target.read_text(encoding="utf-8") != text:
            print("vectors.json is out of date", file=sys.stderr)
            return 1
        print("vectors.json is up to date")
        return 0
    target.write_text(text, encoding="utf-8", newline="\n")
    print(f"wrote {target} ({len(doc['vectors'])} vectors, {len(doc['negative'])} negative)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
