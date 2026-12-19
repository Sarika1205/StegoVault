"""Generate the shared interop test vectors: vectors/v2/vectors.json + PNGs.

Usage (from the repo root, with the package installed or PYTHONPATH=python):

    python python/tools/gen_vectors.py            # rewrite vectors/v2
    python python/tools/gen_vectors.py --check    # fail if vectors.json would change

Everything is deterministic: salts, chaff masters and chaff payloads are fixed
(derived from the vector name), covers are the "grad-v1" formula.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
import tempfile
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
if str(REPO / "python") not in sys.path:  # run from a checkout without installing
    sys.path.insert(0, str(REPO / "python"))

import numpy as np  # noqa: E402

from stegovault import kdf  # noqa: E402
from stegovault.errors import StegoError  # noqa: E402
from stegovault.image import encode_png, load_rgba  # noqa: E402
from stegovault.layout import capacity_bytes, public_keys, public_slots, slot_to_byte  # noqa: E402
from stegovault.payload import Payload, decode_payload, encode_payload  # noqa: E402
from stegovault.pfy import LazyPFY, pfy_dense  # noqa: E402
from stegovault.prng import PRNG, keystream  # noqa: E402
from stegovault.stealth import (  # noqa: E402
    embed_raw,
    extract,
    extract_raw,
    extract_with_master,
    plan_lanes,
)

TAMIL = "மறைக்கப்பட்ட செய்தி"
SPEC = "docs/FORMAT.md v2 revision 2"


def grad_v1(w: int, h: int) -> np.ndarray:
    """FORMAT.md §11 cover "grad-v1"."""
    y, x = np.mgrid[0:h, 0:w].astype(np.int64)
    img = np.empty((h, w, 4), dtype=np.uint8)
    for c in range(3):
        img[..., c] = ((x * 7 + y * 13 + c * 31 + ((x * y) % 17) * 5) % 256).astype(np.uint8)
    img[..., 3] = 255
    return img


def det_bytes(label: str, n: int) -> bytes:
    """Deterministic stand-in for CSPRNG bytes: SHA-256(label || u32be(i)) blocks."""
    out = b"".join(
        hashlib.sha256(f"stegovault-vector/{label}".encode() + i.to_bytes(4, "big")).digest()
        for i in range((n + 31) // 32)
    )
    return out[:n]


def check(cond: object, what: object = "self-check failed") -> None:
    """Generator self-checks (not ``assert``: they must survive ``python -O``)."""
    if not cond:
        raise RuntimeError(f"gen_vectors: {what}")


def sha256(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def payload_json(p: Payload) -> dict:
    if p.kind == "text":
        return {"kind": "text", "text": p.text}
    return {"kind": "file", "name": p.name, "mime": p.mime, "data": p.data.hex()}


def pad_rule(u: int, cap: int) -> int:
    return min(max(256, -(-u // 256) * 256), cap)


# --------------------------------------------------------------------------- primitives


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
        lanes = {}
        for lane in (1, 2):
            k = kdf.lane_keys(master, lane)
            lanes[str(lane)] = {
                "k_enc": bytes(k.enc).hex(),
                "k_perm": bytes(k.perm).hex(),
                "k_pm": bytes(k.pm).hex(),
            }
        kdf_cases.append(
            {
                "label": label,
                "password": pw,
                "password_utf8_raw": pw.encode("utf-8").hex(),
                "password_utf8_nfc": bytes(kdf.password_bytes(pw)).hex(),
                "salt": salt.hex(),
                "master": bytes(master).hex(),
                "lanes": lanes,
            }
        )
    k_pub, k_pub_pm = public_keys(64, 64)
    pad_inputs = ((0, 704), (6, 704), (256, 704), (257, 704), (700, 704), (704, 704), (513, 4000))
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
                {"N": 3 * 2**24, "first50": LazyPFY(key, 3 * 2**24).take(50)},
            ],
        },
        "kdf": kdf_cases,
        "padding": {
            "rule": "pad(u) = max(256, ceil(u/256)*256), capped at capacity_bytes(2)",
            "cases": [{"u": u, "cap": c, "padded": pad_rule(u, c)} for u, c in pad_inputs],
        },
        "public": {
            "width": 64,
            "height": 64,
            "k_pub": k_pub.hex(),
            "k_pub_pm": k_pub_pm.hex(),
            "s_pub_first16": public_slots(64, 64)[:16].tolist(),
        },
    }


# --------------------------------------------------------------------------- vectors


def _lane_json(tr: dict) -> dict:
    return {
        "master": tr["master"],
        "k_enc": tr["k_enc"],
        "k_perm": tr["k_perm"],
        "k_pm": tr["k_pm"],
        "order_first32": tr["order"][:32],
        "header_plain": tr["header_plain"],
        "hdr_ct": tr["hdr_ct"],
        "body_ct_sha256": sha256(bytes.fromhex(tr["body_ct"])),
        "stream_bits": len(tr["order"]),
    }


def make_vector(
    name: str,
    desc: str,
    w: int,
    h: int,
    password: str,
    payload: Payload,
    compress: str,
    lane_for_real: int,
    out_dir: Path,
    decoy: tuple[str, Payload] | None = None,
) -> tuple[dict, np.ndarray, dict]:
    cover = grad_v1(w, h)
    salt = det_bytes(f"salt/{name}", 16)
    cap = capacity_bytes(2, w, h)
    chaff_master = chaff_payload = None
    if decoy is None:
        padded = pad_rule(len(encode_payload(payload, compress)), cap)
        chaff_master = det_bytes(f"chaff-master/{name}", 32)
        chaff_payload = det_bytes(f"chaff-payload/{name}", padded)
    lanes = plan_lanes(
        w,
        h,
        password,
        payload,
        decoy,
        compress,
        unsafe_chaff_master_for_tests=chaff_master,
        unsafe_chaff_payload_for_tests=chaff_payload,
        lane_for_real=lane_for_real,
    )
    trace: dict = {}
    res = embed_raw(cover, lanes, salt, trace)
    stego = res.image
    png = encode_png(stego)
    (out_dir / f"{name}.png").write_bytes(png)
    check(np.array_equal(load_rgba(png), stego))

    by_lane = {tr["lane"]: tr for tr in trace["lanes"]}
    msgs = []
    chaff = None
    for spec in lanes:
        tr = by_lane[spec.lane]
        if spec.role == "chaff":
            # Only the discarded chaff key opens the chaff lane.
            check(extract_with_master(stego, chaff_master) == spec.payload)
            chaff = {
                "lane": spec.lane,
                "master": chaff_master.hex(),
                "payload": spec.payload.hex(),
                "intermediates": _lane_json(tr),
            }
            continue
        pw, p = (password, payload) if spec.role == "real" else decoy
        check(extract(stego, pw) == p, (name, spec.role))
        check(extract_raw(stego, pw) == spec.payload)
        msgs.append(
            {
                "role": spec.role,
                "password": pw,
                "lane": spec.lane,
                "compress": compress,
                "payload": payload_json(p),
                "payload_plain": spec.payload.hex(),
                "payload_unpadded_len": len(encode_payload(p, compress)),
                "payload_padded_len": len(spec.payload),
                "compressed": bool(spec.payload[1] & 1),
                "intermediates": _lane_json(tr),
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
        "lane_for_real": lane_for_real,
        "capacity": cap,
        "k_pub": k_pub.hex(),
        "k_pub_pm": k_pub_pm.hex(),
        "s_pub_first16": trace["s_pub"][:16],
        "messages": msgs,
        "chaff": chaff,
        "expected": {
            "stego_rgba_sha256": sha256(stego.tobytes()),
            "changed_slots": res.changed_slots,
            "bits_written": res.bits_written,
            "fill": round(res.fill, 9),
            "psnr": round(res.psnr, 6),
            "png": f"{name}.png",
        },
    }
    return vec, stego, by_lane


def tamper(stego: np.ndarray, slot: int) -> tuple[np.ndarray, int]:
    out = stego.copy()
    off = int(slot_to_byte(np.array([slot]))[0])
    out.reshape(-1)[off] ^= 1
    return out, off


def _expect_no_message(img: np.ndarray, pw: str, label: str) -> None:
    try:
        extract(img, pw)
    except StegoError as e:
        check(e.code == "NO_MESSAGE", label)
        return
    raise RuntimeError(f"gen_vectors: {label}: decoded unexpectedly")


def build(out_dir: Path) -> dict:
    out_dir.mkdir(parents=True, exist_ok=True)
    pw_a = "correct horse battery staple"
    vectors, negatives = [], []

    pa = Payload.from_text("Meet at the old mill at dawn.")
    va, sa, lanes_a = make_vector(
        "a-text-ascii",
        "64x64, short ASCII text, compress=never, real in lane 1, chaff in lane 2",
        64, 64, pw_a, pa, "never", 1, out_dir,
    )  # fmt: skip
    vectors.append(va)

    pb = Payload.from_text((f"{TAMIL} \U0001f5dd\ufe0f\U0001f441 — the ink is dry. ") * 4)
    check(encode_payload(pb, "auto")[1] & 1, "vector b must be compressed")
    vb, _, _ = make_vector(
        "b-text-unicode-odd",
        "97x61 (odd sizes), Tamil + emoji text, deflate-raw compressed, real in lane 2",
        97, 61, "நூலகம் library 🔑 key", pb, "auto", 2, out_dir,
    )  # fmt: skip
    vectors.append(vb)

    blob = b"".join(hashlib.sha256(bytes([i])).digest()[:8] for i in range(40)) + b"\x00" * 300
    pc = Payload.from_file("field-notes.bin", "application/octet-stream", blob)
    check(encode_payload(pc, "auto")[1] & 1)
    vc, _, _ = make_vector(
        "c-file-compressed",
        "128x128, file payload (name, mime, binary), compressed, real in lane 1",
        128, 128, "dead drop 42 under the bridge", pc, "auto", 1, out_dir,
    )  # fmt: skip
    vectors.append(vc)

    preal = Payload.from_text("The real list is in locker 17.")
    pdec = Payload.from_text("Grocery list: eggs, rice, tea. " * 12)  # longer: pads to 512
    vd, _, _ = make_vector(
        "d-deniable",
        "96x96 deniable: real lane 1, decoy lane 2; both padded to the same length",
        96, 96, "real-password lantern 9", preal, "never", 1, out_dir,
        decoy=("decoy-password kettle 3", pdec),
    )  # fmt: skip
    vectors.append(vd)

    cap = capacity_bytes(2, 64, 64)
    text = "".join(chr(0x21 + (i * 7) % 94) for i in range(cap - 10))
    pe = Payload.from_text(text)
    check(len(encode_payload(pe, "never")) == cap)
    ve, _, _ = make_vector(
        "e-full-capacity",
        f"64x64, unpadded payload of exactly capacity = {cap} bytes, real in lane 2",
        64, 64, "full to the brim 704", pe, "never", 2, out_dir,
    )  # fmt: skip
    vectors.append(ve)

    # ---- negatives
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
    order_a = lanes_a[1]["order"]  # vector a's real message is in lane 1
    for neg_name, desc, bit_index in (
        ("g-tamper-header", "vector a, one LSB flipped at real-lane stream bit 5 (HDR_CT)", 5),
        ("h-tamper-body", "vector a, one LSB flipped at real-lane stream bit 291 (BODY_CT)", 291),
    ):
        slot = order_a[bit_index]
        img, off = tamper(sa, slot)
        (out_dir / f"{neg_name}.png").write_bytes(encode_png(img))
        _expect_no_message(img, pw_a, neg_name)
        negatives.append(
            {
                "name": neg_name,
                "description": desc,
                "base": "a-text-ascii",
                "password": pw_a,
                "tamper": {
                    "lane": 1,
                    "stream_bit": bit_index,
                    "slot": slot,
                    "byte_offset": off,
                    "op": "xor 1",
                },
                "tampered_rgba_sha256": sha256(img.tobytes()),
                "png": f"{neg_name}.png",
                "expected_error": "NO_MESSAGE",
            }
        )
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
            _expect_no_message(img, neg["password"], neg["name"])

    for v in vectors:
        for m in v["messages"]:
            check(payload_json(decode_payload(bytes.fromhex(m["payload_plain"]))) == m["payload"])

    return {
        "spec": SPEC,
        "generator": "python/tools/gen_vectors.py",
        "conventions": {
            "hex": "lowercase hex strings for byte strings",
            "slots": "global slot indices, slot s -> RGBA byte offset 4*floor(s/3) + s mod 3",
            "lanes": "every image writes lanes 1 and 2; lane 0 is reserved and never tried",
            "stego_rgba_sha256": "SHA-256 of the raw (H*W*4) RGBA buffer, row-major",
            "bits_written": "128 salt bits + (256 + 8*body_len) for each of the two lanes",
            "changed_slots": "number of RGBA bytes whose value differs from the cover",
            "fill": "bits_written / (3*W*H)",
            "psnr": "dB over the R,G,B channels (alpha excluded)",
            "payload_plain": "exact padded container bytes (§5.5) after optional compression; "
            "encoders embed these bytes",
            "chaff": "single-message vectors: the chaff lane's master (stands in for 32 CSPRNG "
            "bytes) and payload (stands in for CSPRNG bytes); null for deniable vectors",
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
    ap.add_argument("--check", action="store_true", help="fail if the vectors would change")
    args = ap.parse_args()
    out_dir = Path(args.out)
    if args.check:
        with tempfile.TemporaryDirectory() as tmp:
            doc = build(Path(tmp))
            stale = (out_dir / "vectors.json").read_text(encoding="utf-8") != dumps(doc)
            for png in Path(tmp).glob("*.png"):
                ref = out_dir / png.name
                stale |= not ref.exists() or ref.read_bytes() != png.read_bytes()
        print("vectors are out of date" if stale else "vectors are up to date")
        return 1 if stale else 0
    doc = build(out_dir)
    target = out_dir / "vectors.json"
    target.write_text(dumps(doc), encoding="utf-8", newline="\n")
    print(f"wrote {target} ({len(doc['vectors'])} vectors, {len(doc['negative'])} negative)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
