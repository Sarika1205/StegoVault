# stegovault (Python)

Reference implementation of the StegoVault container format v2
([docs/FORMAT.md](../docs/FORMAT.md), revision 2): scrypt key derivation, AES-256-GCM,
keyed scattered LSB matching, two lanes per image (message + chaff, or message + decoy),
padded payloads. It produces the shared interop vectors in [`vectors/v2`](../vectors/v2)
that the TypeScript core must match bit for bit.

## Install

```sh
python -m venv .venv
.venv/bin/pip install -e "python[dev]"        # from the repo root
# or exact pinned versions:
.venv/bin/pip install -r python/requirements-lock.txt && .venv/bin/pip install -e python
```

Requires Python 3.10+, numpy, Pillow, cryptography.

## CLI

Passwords are never accepted as an argument value (they would leak into shell history
and process lists). They come from, in order: `--password-stdin` (line 1; line 2 is the
decoy password), the `STEGOVAULT_PASSWORD` / `STEGOVAULT_DECOY_PASSWORD` environment
variables, or an interactive prompt.

```sh
# hide text (prompts for the password twice)
stegovault hide cover.jpg -o stego.png -m "meet at the old mill at dawn"

# hide a file; password from stdin
printf '%s\n' "$PASS" | stegovault hide cover.png -o stego.png -f notes.pdf --password-stdin

# deniable: a decoy message under a second password
printf '%s\n%s\n' "$REAL" "$DECOY" | \
  stegovault hide cover.png -o stego.png -m "real plan" --decoy-message "grocery list" --password-stdin

# reveal (text to stdout; files into --out DIR under a sanitised name, never overwriting without --force)
stegovault reveal stego.png
stegovault reveal stego.png --out ./revealed/

# capacity per message, in bytes
stegovault capacity cover.png
stegovault capacity --size 4000x3000
```

Exit codes: 0 success, 1 `StegoError` (printed as `stegovault: CODE: message`), 2 usage or
I/O error. A wrong password, an image without a message and a tampered image all give
the same `NO_MESSAGE`. `hide` refuses trivially weak passwords (`--allow-weak` overrides).
The output is always PNG; send it as a *file*, not as a "photo", or it will be recompressed.

## API

```python
from stegovault import embed, extract, capacity, Payload, StegoError
from stegovault.image import load_rgba, save_png

cover = load_rgba("cover.png")                       # numpy uint8 (H, W, 4), no colour management
res = embed(cover, "violet kettle harbour 42", Payload.from_text("hello"))
save_png(res.image, "stego.png")                      # no ancillary chunks
print(res.changed_slots, res.bits_written, res.psnr, res.fill)

p = extract(load_rgba("stego.png"), "violet kettle harbour 42")
assert p == Payload.from_text("hello")

# deniable mode
res = embed(cover, "real pass 1", Payload.from_text("real"),
            decoy=("decoy pass 2", Payload.from_text("decoy")))

# files
Payload.from_file("notes.pdf", "application/pdf", data)

capacity(4000, 3000)                                  # max container bytes per message
```

`StegoError.code` is one of `NO_MESSAGE`, `TOO_LARGE`, `IMAGE_TOO_LARGE`,
`IMAGE_TOO_SMALL`, `BAD_INPUT`, `WEAK_PASSWORD`, `SAME_PASSWORD`, `UNSUPPORTED_FORMAT`.

`embed` also takes `unsafe_fixed_salt_for_tests`, `unsafe_chaff_master_for_tests`,
`unsafe_chaff_payload_for_tests` and `lane_for_real`. They exist only to reproduce the
test vectors: reusing a salt with the same password breaks AES-GCM nonce uniqueness.
Never expose them to users.

## Layout

| Module | Spec |
|---|---|
| `prng.py` | §4.1–4.2 AES-256-CTR keystream, `rand_below` (sequential and vectorised) |
| `pfy.py` | §4.3 prefix-stable Fisher–Yates: sparse sequential, dense, and a vectorised O(K log K) evaluator (sort + pointer jumping) — all identical |
| `kdf.py` | §4.4 NFC → UTF-8, scrypt, HKDF, key wiping |
| `layout.py` | §3, §5.1–5.3, §7 lanes, public salt slots, embedding order, capacity |
| `format.py` | §5.4 header and AES-GCM framing |
| `payload.py` | §5.5 container, padding, deflate with bomb guard, safe file names |
| `stealth.py` | §5–§8 embed / extract, chaff, deniable mode |
| `image.py` | Pillow I/O: limits checked from the header, no colour management, metadata stripped |
| `cli.py` | `stegovault` command |

## Development

```sh
pytest python                                  # ~180 tests, ~25 s (scrypt dominates)
STEGOVAULT_FUZZ_ITERS=20000 pytest python -k fuzz
ruff check python                              # config: repo-root ruff.toml
python python/tools/gen_vectors.py --check     # vectors up to date?
python python/tools/bench.py                   # markdown benchmark table
```
