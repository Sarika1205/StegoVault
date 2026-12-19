# Robust watermark ("Robust" mode) — specification and measurements

Status: **normative** for `packages/core/src/watermark` and `python/stegovault/watermark.py`.
Both implementations follow this document and produce **byte-identical** marked images
(see §9). An appendix documents the steganalysis detectors (`analyze`, `diffHeatmap`).

## 1. What it is, and what it is not

The Robust mode hides a **short tag (1–8 bytes)**, such as an ownership ID or a
leak-tracing code, so that it can still be read after the image has been recompressed
as JPEG or WebP, or resized. It is the opposite trade-off to Stealth mode
(docs/FORMAT.md). Stealth carries kilobytes, is encrypted and authenticated, and does not
survive a single lossy save. Robust carries 8 bytes and survives typical re-encoding.

- **Not confidential.** The tag is *keyed*, not encrypted. The key is turned into the
  embedding layout with SHA-256 (no slow KDF), because this is not a secrecy feature.
  Without the key, nobody can find the tag or check that it is there. With the key,
  anyone can read it and, with effort, weaken it.
- **Not invisible to analysis.** The mark is a faint, noise-like luminance texture at
  about 40 dB PSNR. It is meant to go unnoticed by eye. It is not meant to beat
  forensic analysis.
- **Not proof of authorship.** Anyone who knows the key can embed any ID. Treat a
  detection as evidence, not as a signature.

## 2. Parameters

| Name | Value | Meaning |
|---|---|---|
| `GRID` | 256 | canonical analysis grid is `GRID × GRID` (aspect ratio deliberately ignored) |
| `BLOCK` | 8 | DCT block size on the grid; 32 × 32 = 1024 blocks |
| `COEFFS` | all `(u, v)` with `4 ≤ u+v ≤ 7`, ordered by `s = u+v` ascending, then `u` ascending | 26 per block |
| `N_SLOTS` | 1024 · 26 = 26 624 | carrier coefficients |
| `INFO_BITS` | 88 | `len ‖ id(8, zero-padded) ‖ CRC-16` |
| code | rate 1/3, K = 7, generators `133, 171, 165` (octal), 6 zero tail bits | 282 coded bits |
| `BASE_AMPLITUDE` | 3.0 | target correlation per coded bit at strength 1 |
| `BUDGET_FACTOR` | 3.0 | maximum total correction per coded bit, × target |
| `EMBED_ITERATIONS` | 3 | closed-loop refinement passes |
| `RHO_FOUND` | 0.70 | detection threshold on ρ (§7) |
| `RHO_VERIFIED` | 0.80 | embed self-check threshold |
| limits | each side ≥ 64 px, ≤ 50 MP | else `IMAGE_TOO_SMALL` / `IMAGE_TOO_LARGE` |
| strength | (0, 8], default 1.0 | scales the target amplitude |

## 3. Keyed streams

```
raw    = UTF-8(NFC(key))                     # key: non-empty string
seed   = SHA-256("StegoVault watermark v1" ‖ 0x00 ‖ raw)
k_perm = SHA-256(seed ‖ "perm")
k_chip = SHA-256(seed ‖ "chip")
```

`PRNG(k)` is the AES-256-CTR keystream under `k` with an all-zero initial counter block
(FORMAT.md §4.1). `order = PFY(k_perm, N_SLOTS)` is the full Fisher–Yates shuffle of
FORMAT.md §4.3, using `rand_below` over `u32be` words of `PRNG(k_perm)`.

Layout: for `m = 0 … N_SLOTS−1`, slot `order[m]` carries coded bit `m mod 282`. Its chip
is `+1` if bit `m` (MSB-first) of `PRNG(k_chip)` is 1, else `−1`. Each coded bit therefore
spreads over 94 or 95 coefficients scattered across the whole image.

## 4. Message and error correction

```
body = byte(len(id)) ‖ id ‖ 0x00 × (8 − len(id))        # 9 bytes, 1 ≤ len ≤ 8
msg  = body ‖ u16be(CRC-16/CCITT-FALSE(body))           # poly 0x1021, init 0xFFFF, no reflect, no xorout
bits = the 88 bits of msg, MSB-first
```

Convolutional encoder, starting in state 0. For each input bit `b` (the 88 bits, then six
zeros): `reg = (b << 6) | state`; emit `parity(reg & g)` for `g = 0o133, 0o171, 0o165` in
that order; then `state = reg >> 1`. This gives 282 coded bits `c_i`. They map to signs
`x_i = 2c_i − 1`.

Decoding is soft-decision Viterbi over the 64-state trellis. It starts and ends in state
0, and maximises `Σ soft_i · x_i`. For each step it visits states in ascending order and
inputs 0 then 1, and replaces a survivor only when the new path is strictly better
(deterministic tie-breaking). Framing is valid when `1 ≤ len ≤ 8`, the padding bytes are
zero, and the CRC matches.

**Why this code.** The payload is tiny (88 bits) and the channel output is a real-valued
correlation per bit. Soft-decision Viterbi uses those values directly. A K = 7 rate-1/3
code gains about 2 dB over hard decisions and corrects bursts that a hard-decision
Reed–Solomon or BCH decoder would see as symbol errors. It also needs no
finite-field arithmetic, which keeps the two implementations small and identical.
Reed–Solomon over GF(256) on 11 bytes would need hard bit decisions. At the error rates
seen after JPEG q50 plus a 0.5× resize, it would fail where Viterbi does not.
The CRC-16 and framing checks reject wrong decodes. The ρ threshold (§7) makes false
positives negligible on top of that.

## 5. Signal path

1. **Luma.** `Y = 0.299·R + 0.587·G + 0.114·B` in float64, per pixel (alpha ignored).
2. **Area downsampling to the grid**, separately on each axis. Grid cell `i` on an axis of
   length `n` averages the source interval `[i·n/G, (i+1)·n/G)`. Pixel `x` has weight
   `(min(hi, x+1) − max(lo, x)) / (n/G)`. The grid is `A_y · Y · A_xᵀ`, with rows reduced
   first. Mapping *any* image onto a fixed 256 × 256 grid makes the layout independent of
   resolution. A proportional resize lands on the same grid, apart from rounding of the
   new dimensions (≤ 0.5 px).
3. **Slots.** Block `b = by·32 + bx` covers grid rows `8by…8by+7` and columns `8bx…8bx+7`.
   Slot `s = b·26 + k` is the projection of that block onto the orthonormal DCT-II basis
   image of `COEFFS[k]`:
   `B_uv(y, x) = c(u) c(v) cos((2y+1)uπ/16) cos((2x+1)vπ/16)`, with `c(0) = √(1/8)` and
   `c(·) = √(2/8)` otherwise.
4. **Perceptual weight per block**, from the cover grid: `w_b = clamp((σ_b + 2)/12, 0.5, 2)`,
   where `σ_b` is the population standard deviation of the 64 grid values. Textured blocks
   take more energy, flat blocks less.
5. **Bilinear upsampling to full resolution**, pixel-centre aligned and separable: for output
   index `x`, `g = (x + 0.5)·G/n − 0.5`. If `g ≤ 0`, use cell 0. If `g ≥ G−1`, use cell G−1.
   Otherwise interpolate between `⌊g⌋` and `⌊g⌋+1`. The full-resolution delta is
   `U_y · P · U_xᵀ`, with rows first.
6. **Apply.** Add the same delta to R, G and B, which changes luma only. Then
   `out = clamp(⌊v + 0.5⌋, 0, 255)`. Alpha is copied unchanged.

## 6. Embedding (improved spread spectrum, closed loop)

```
corr_i(img) = Σ_{s ∈ S_i} chip_s · slot_s(img) / |S_i|        # S_i: slots of coded bit i
target = BASE_AMPLITUDE · strength ; budget = BUDGET_FACTOR · target
delta[s] = 0 ; spent_i = 0 ; W_i = Σ_{s ∈ S_i} w_{b(s)}
repeat EMBED_ITERATIONS times:
    corr  = corr_i(current marked image)          # first pass: the cover
    short = target − x_i · corr_i                 # how far bit i is from the target
    add   = min(max(short, 0), budget − spent_i) ; spent_i += add
    t_i   = add · x_i · |S_i| / W_i
    delta[s] += t_i · w_{b(s)} · chip_s           # for every slot s of bit i
    marked = apply(cover, upsample(Σ_s delta[s] · basis_s))
```

The first pass cancels the cover's own projection onto each bit's chip sequence. This is
Malvar–Florêncio "improved spread spectrum", and it is why detection does not suffer from
interference from the host image. The later passes make up for what the
upsample → downsample round trip and the 8-bit rounding and clamping lose. Bits that
already exceed the target cost nothing. Each bit's correction is capped at
`3 × target`. Where the cover strongly opposes a bit, as with high-contrast periodic
patterns, the cap keeps distortion bounded, and the convolutional code absorbs those
bits.

**Self-check.** After embedding, the detector (§7) runs on the result.
`verified = found ∧ id matches ∧ ρ ≥ 0.80`. An unverified embed means the cover could not
hold the mark with enough margin. Apps should say so instead of claiming protection.
TS returns `{ image, psnr, verified }`, a superset of docs/API.md. Python returns
`EmbedResult(image, psnr, verified)`.

PSNR is measured over R, G, B against the cover: `10·log10(255² / MSE)`.

## 7. Detection

1. Compute `corr_i` (§6) on the suspect image's grid. These are the soft values.
2. Run Viterbi (§4) to get 88 bits, then re-encode them to signs `x̂_i`.
3. `ρ = Σ x̂_i·corr_i / (‖corr‖₂ · √282)`, the normalised correlation between the soft
   values and the decoded codeword. An intact mark gives ρ ≈ 1. Unmarked images and wrong
   keys give ρ ≈ 0.56 ± 0.012. That value is not 0, because Viterbi always picks the
   best-fitting codeword.
4. `found = framing/CRC valid ∧ ρ ≥ 0.70`. `id` is only returned when found.
5. `confidence = clamp((ρ − 0.60)/0.30, 0, 1)`. When framing or CRC fail, it is capped at
   0.1.

## 8. Measured results

Run `python python/tools/watermark_robustness.py` (Pillow 13.0, NumPy 2.5, default
strength 1.0). It uses 24 procedural covers: gradient, shapes, multi-octave noise, heavy
texture, low-key, high-key, hard-edged stripes and mixed, at 640×480, 1280×960 and
1920×1080. Resizing uses Pillow LANCZOS.

**PSNR:** mean 41.27 dB, min 40.22 dB, max 41.70 dB. **Self-check:** 24/24 verified.

| Transformation | In design scope | ID recovered | mean ρ | min ρ |
|---|---|---|---|---|
| none (PNG) | yes | 24/24 (100%) | 0.999 | 0.992 |
| JPEG q95 | yes | 24/24 (100%) | 0.999 | 0.992 |
| JPEG q85 | yes | 24/24 (100%) | 0.999 | 0.990 |
| JPEG q75 | yes | 24/24 (100%) | 0.999 | 0.988 |
| JPEG q60 | yes | 24/24 (100%) | 0.998 | 0.984 |
| JPEG q50 | yes | 24/24 (100%) | 0.997 | 0.980 |
| resize 0.5× | yes | 24/24 (100%) | 0.998 | 0.971 |
| resize 0.75× | yes | 24/24 (100%) | 0.999 | 0.988 |
| resize 1.5× | yes | 24/24 (100%) | 0.999 | 0.992 |
| resize 2.0× | yes | 24/24 (100%) | 0.999 | 0.992 |
| resize 0.5× + JPEG q75 | yes | 24/24 (100%) | 0.990 | 0.904 |
| resize 0.75× + JPEG q85 | yes | 24/24 (100%) | 0.998 | 0.984 |
| resize 1.5× + JPEG q75 | yes | 24/24 (100%) | 0.999 | 0.991 |
| resize 2.0× + JPEG q60 | yes | 24/24 (100%) | 0.999 | 0.991 |
| WebP lossy q80 | yes | 24/24 (100%) | 0.989 | 0.890 |
| Gaussian blur r = 1 | yes | 24/24 (100%) | 0.998 | 0.969 |
| brightness +10% | yes | 24/24 (100%) | 0.999 | 0.992 |
| JPEG q30 | no | 24/24 (100%) | 0.992 | 0.947 |
| resize 0.25× + JPEG q75 | no | 16/24 (67%) | 0.842 | 0.542 |
| crop 5% border | no | 0/24 (0%) | 0.557 | 0.533 |
| rotate 1° | no | 0/24 (0%) | 0.549 | 0.514 |

**False positives:** 200 unmarked covers, each with a random key, gave **0/200**
detections. 200 marked covers read with a wrong key gave **0/200**. Across all 400
non-matching inputs, ρ had mean 0.560, std 0.012 and max 0.597. The threshold of 0.70
sits more than 8 standard deviations above the mean, and a false detection would *also*
need the CRC-16 and framing checks to pass by chance (about 2⁻²⁰).

**One real photograph.** This is the 1200×1200 `input.jpg` from the v0 repository
history (a laptop on a desk, with sharp edges and a colourful screen): PSNR 39.84 dB,
verified. The tag survived every in-scope row above with ρ ≥ 0.975. It also survived
JPEG q30 (ρ 0.982) and 0.25× + JPEG q75 (ρ 0.911). It failed on the 5% crop and the 1°
rotation. That is a single image, not a corpus, so treat it as a sanity check only.

**Design history (measured, kept for honesty).** The first band tried was `2 ≤ u+v ≤ 4`
at amplitude 4. It reached 100% on the synthetic covers, but real photos and hard
stripes have strong low-frequency energy that the embedder had to cancel. On the
photograph that cost 38.5 dB and gave ρ 0.78 (not verified). On stripes it failed
outright. Moving to `4 ≤ u+v ≤ 7` (less cover energy, more slots) at amplitude 3 fixed
both and raised PSNR.

**Speed.** On a 12 MP image (4000×3000), single thread, Node 22 on a mid-range Windows
laptop: TS embed ≈ 1.9 s, detect ≈ 0.12 s. Python/NumPy embeds a 1080p image in ≈ 1 s.

## 9. Cross-language interoperability

Fixtures in `packages/core/test/watermark/fixtures/`:

- `cover.png`, `py_marked.png`, `py_marked_q75.jpg` and `expected.json` are written by
  `watermark_robustness.py --fixtures`. Vitest checks that TS detects the PNG and the
  Pillow JPEG. It also checks that **TS embedding of `cover.png` reproduces
  `py_marked.png` exactly** (0 differing bytes, PSNR equal to 1e-9). The key contains a
  decomposed "é", which tests NFC handling.
- `ts_marked.png` is written by the TS test with `WRITE_FIXTURES=1`. Pytest detects it,
  including after 0.75× + JPEG q75, and checks that Python reproduces it byte-for-byte.

Both sides use float64 and the same operation order. Summation order differs (NumPy BLAS
versus JS loops), so intermediate values may differ by about 1e-13. In principle a value
landing within 1e-13 of a .5 rounding boundary could round differently. That would
change one pixel by 1 and would not affect detection. It has not happened on any
fixture.

## 10. What does NOT survive (out of scope)

- **Cropping**, including small border crops (5% fails), and **padding/letterboxing**.
  These shift the grid alignment. A crop-tolerant version would need a synchronisation
  template or exhaustive search, which is not implemented.
- **Rotation, perspective, flips, aspect-ratio changes** (non-uniform scaling).
- **Strong downscaling** below about 0.3× of a small image (the grid becomes larger than
  the image). Results are mixed at 0.25×.
- **Screenshots** that add scaling *and* cropping or UI chrome, and **photos of a screen**.
- **Heavy filters**: strong blur, sharpening, stylisation, aggressive denoising, posterising.
- **AI regeneration or upscaling** (img2img, diffusion "enhance"), and deliberate removal
  by someone who knows the key or the algorithm (estimate the pattern, subtract it).
- **Collusion**: averaging several copies marked with different IDs weakens all of them.
- Colour-space tricks that change luma non-linearly (strong curves, gamma) are untested.
  Brightness +10% does survive.

## Appendix A — Steganalysis (`analyze`, `diffHeatmap`)

Implemented in `packages/core/src/analysis` and `python/stegovault/analysis.py`. The two
agree to better than 1e-9 on shared fixtures (`packages/core/test/analysis/fixtures`).

- **Chi-square (Westfeld & Pfitzmann 1999).** A 256-bin histogram of all R, G, B samples,
  pooled. For each pair `(2k, 2k+1)` with expected count `e = (h₂ₖ + h₂ₖ₊₁)/2 ≥ 5`, add
  `(h₂ₖ − e)²/e`. Degrees of freedom are the number of pairs used minus 1, and
  `p = Q(dof/2, χ²/2)` (regularised upper incomplete gamma, Lanczos log-gamma).
  `suspicious = p > 0.95`, meaning the pairs look equalised, as LSB replacement leaves
  them.
- **RS analysis (Fridrich, Goljan & Du 2001).** Per channel, non-overlapping horizontal
  1×4 groups with discrimination `f = Σ|xᵢ₊₁ − xᵢ|` and mask `[0, 1, 1, 0]`. `F₁` flips
  the LSB and `F₋₁` is the shifted flip `((x+1) ⊕ 1) − 1`. It counts R/S groups under
  `M` and `−M` for the image and for the image with every LSB flipped. It then solves
  `2(d₁+d₀)z² + (d₋₀ − d₋₁ − d₁ − 3d₀)z + d₀ − d₋₀ = 0`, takes the root with the smaller
  magnitude, and sets `p = z/(z − ½)`, clamped to [0, 1]. The result is the mean of R, G
  and B. `suspicious = rate > 0.05`. **Subsampling:** at most 1 000 000 pixels are
  examined, using every `s`-th row with `s = ⌈H / ⌊10⁶/W⌋⌉`. A 12 MP image therefore uses
  every 4th row.
- **LSB entropy.** Shannon entropy of the 16 possible 2×2 LSB patterns (non-overlapping
  blocks, each channel separately), divided by 4, in bits per LSB, range [0, 1]. Smooth or
  synthetic images score low. Noisy photos are already near 1, so this number is only
  informative on clean, smooth images.
- **diffHeatmap(a, b, amplify = 64, accent = rgb(214, 64, 36)).** Unchanged pixels become
  `round(0.35 · luma(a))` grey. A changed pixel, where `d` is the maximum channel
  difference and `d > 0`, blends towards the accent with
  `t = min(1, 0.35 + d·amplify/255)`. A ±1 change is therefore always clearly visible.
  The output is opaque. TS takes `accent` as an optional fourth argument, an extension of
  docs/API.md.

**Speed (TS, 12 MP):** `analyze` ≈ 0.2–0.35 s.

**Measured detection** (`python/tests/test_analysis.py` cover generator: 20 synthetic
640×480 covers made of gradients, sinusoids and σ = 2.5 noise. "x%" means x% of R, G, B
samples were used, and about half of those change):

| Cover | χ² p (median) | flagged by χ² | RS rate (mean) | flagged by RS |
|---|---|---|---|---|
| clean | 3.2e-39 | 0/20 | 0.007 | 0/20 |
| LSB replacement 5% | 1.3e-33 | 0/20 | 0.051 | 10/20 |
| LSB replacement 10% | 1.8e-28 | 0/20 | 0.102 | 20/20 |
| LSB replacement 25% | 1e-16 | 0/20 | 0.254 | 20/20 |
| LSB replacement 50% | 4.5e-4 | 0/20 | 0.505 | 20/20 |
| LSB replacement 100% | 1 | 19/20 | 0.885 | 20/20 |
| LSB matching ±1, 10% | 2.2e-38 | 0/20 | 0.007 | 0/20 |
| LSB matching ±1, 25% | 7.7e-40 | 0/20 | 0.008 | 0/20 |
| LSB matching ±1, 50% | 1.3e-37 | 0/20 | 0.008 | 0/20 |
| LSB matching ±1, 100% | 2.3e-38 | 0/20 | 0.007 | 0/20 |

RS reads the replacement rate accurately. Whole-image chi-square only fires near full
capacity. Neither classic test sees ±1 LSB matching at any fill. **This does not make
LSB matching undetectable.** Modern detectors (SPAM/SRM features, CNN steganalysers)
find it reliably at high fill, which is why the app's advice is to keep fill low. See
docs/THREAT_MODEL.md.
