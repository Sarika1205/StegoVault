# Case study: from a toy LSB script to an authenticated, specified format

Every number here comes from a tool in this repository, run on a mid-range Windows
laptop. Where a number is a single run or a single image, it says so.

## Starting point: v0

v0 was two Python scripts, `hide_text.py` and `show_text.py`, with the message and key
hard-coded. They XOR-ed each character with a repeating key and wrote the bits into the
least significant bits of the pixels, in order, starting from the top-left corner.

It worked as a demo and failed as a security tool:

- **XOR with a repeating key is not encryption.** Known or guessed plaintext reveals the
  key, and nothing detects tampering.
- **Sequential LSB replacement is easy to detect.** All the changes sit in the first
  rows, and replacement (as opposed to ±1 matching) leaves the pairs-of-values signature
  that the chi-square test was designed to find.
- **No specification.** The only definition of the format was the script.

## v2: write the spec first

v2 started with [FORMAT.md](FORMAT.md), a byte-level specification, before any code:

- scrypt (N = 2^17, 128 MiB) → HKDF → AES-256-GCM, so each password guess costs one
  expensive KDF and any modified bit is rejected;
- no magic, length or version in the clear: the header is encrypted too;
- a keyed, prefix-stable Fisher–Yates shuffle picks the pixel positions, and ±1 LSB
  matching (with keyed directions) replaces LSB replacement;
- output is always PNG, with no metadata.

## SR-1: the deniability flaw found in review

The first draft had a deniable mode: a single-message image used lane 0, and a
deniable image used lanes 1 and 2. An internal design review
([SECURITY_REVIEW.md](SECURITY_REVIEW.md), finding SR-1, rated High) pointed out that
the format is public. As soon as a coercer obtains *any* password and decodes, the lane
number tells them the image is deniable, so they know to keep asking. The feature
undermined itself.

Revision 2 changed the bytes on disk, before any image existed in the wild: every image
now has exactly two lanes, both written and both padded to the same length. A
single-message image fills the other lane with *chaff*: random data under a discarded
random key. One password reveals one lane, and the other lane looks the same whether it
holds a decoy-protected second message or chaff. The related finding SR-2 (lane fills
revealing message lengths) was fixed by the same padding.

## Interop through vectors, not through porting

The Python package was written from the spec, not translated from the TypeScript. It
generates `vectors/v2/vectors.json`: each case records the inputs, the intermediate
values (master key, lane keys, the first scatter positions, encrypted header) and a
SHA-256 of the output pixels, so a mismatch points to the exact stage that differs. CI
regenerates the vectors with Python, fails if any byte changes, then runs the TypeScript
core against them. Aligning the two implementations surfaced real disagreements that were fixed in the
core: the trailing-deflate check, MIME validation, lone-surrogate rejection, the lane
skip rule and write order.

## The watermark: a band change after one real photo

Stealth mode does not survive a single JPEG save. The robust mode
([WATERMARK.md](WATERMARK.md)) trades capacity for survival: an 8-byte ID, spread over
DCT coefficients of a fixed 256 × 256 luma grid, protected by a K = 7 convolutional code
with soft Viterbi decoding.

The first band, `2 ≤ u+v ≤ 4` at amplitude 4, reached 100% on the 24 synthetic covers.
On the one real photograph available (a 1200 × 1200 laptop photo from the v0 history) it
cost 38.5 dB PSNR and reached ρ 0.78, below the 0.80 self-check, and it failed on hard
stripes. Real photos have strong low-frequency energy that the embedder had to cancel.
Moving to `4 ≤ u+v ≤ 7` (less cover energy, more slots) at amplitude 3 fixed both:
mean PSNR 41.27 dB on the synthetic set, 39.84 dB and verified on the photo, and every
in-scope transformation recovered on all 24 covers. False positives: 0/400. The
synthetic covers alone would have hidden the problem; one real photo is still not a
corpus.

The trade-offs are documented, not hidden: the tag is keyed, not encrypted; cropping
5% or rotating 1° destroys it.

## Performance

Most of the embed time is the keyed shuffle that picks pixel positions. The
TypeScript core moved to a typed-array sparse map with two-phase dense swaps and an
inlined `rand_below`; Python moved to a vectorised O(K log K) evaluator (sort plus
pointer jumping), checked against the sequential reference. Measured on a 12 MP (4000 × 3000)
cover with incompressible payloads:

| Payload | TS embed, excl. scrypt | Python embed, total |
|---|---|---|
| 1 KB | 53 ms | 0.42 s |
| 64 KiB / 100 KB | 476 ms (100 KB) | 0.86 s (64 KiB) |
| 1 MB | 3555 ms | 5.5 s |

scrypt adds about 1.4 s in the browser and about 0.6–0.7 s in Python. Python numbers
vary with machine load: a later run on the same machine, with other work running,
measured 0.83 s / 1.13 s / 7.46 s.

## What failed, and what remains

- **The 3-second budget is not met at high fill.** Embedding 1 MB into 12 MP (about 47%
  fill) takes about 3.6 s in TypeScript before scrypt. An optimisation is in progress.
- **Stealth does not survive recompression**, by design. The simulated survival matrix
  ([SURVIVAL_MATRIX.md](SURVIVAL_MATRIX.md)) shows it surviving only byte-identical
  transfers. Only Google Drive has been tested on the live service.
- **The watermark is not crop- or rotation-tolerant.** That would need a synchronisation
  template, which is not implemented.
- **Existence secrecy is the weakest property.** At high fill, standard steganalysis can
  flag an image; the app's detection-risk meter says so instead of hiding it.
- **Local test tooling:** `hypothesis` is blocked on the development machine, so
  property tests are seeded random loops instead.
