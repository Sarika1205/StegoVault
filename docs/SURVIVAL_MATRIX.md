# Survival matrix: what happens when you send a StegoVault image

This page keeps three kinds of evidence apart, and never mixes them:

- **(a) Simulated pipeline.** Numbers from `python/tools/survival.py`, which imitates
  each platform with Pillow. It is a model of *commonly reported* behaviour, not the
  platform itself.
- **(b) Tested on the live platform.** An actual upload and download through the real
  service. Only Google Drive has been tested so far; everything else is **UNTESTED**.
- **(c) Expected behaviour.** What we expect from how the modes work
  ([FORMAT.md](FORMAT.md), [WATERMARK.md](WATERMARK.md)). This is reasoning, not a
  measurement.

**Practical rule:** send stealth images as a *file* or *document*, never as a *photo*.

## (a) Simulated pipelines

Run: `python python/tools/survival.py` (Pillow 13.0, NumPy 2.5, Python 3.15).
6 procedural covers of varied content and size: 3000×2000, 2048×1536, 1920×1080,
1080×1350, 1280×960 and 800×600. For each cover: a stealth message of 100 B and one of
2 KB (random bytes, so not compressible), and separately a robust watermark with an
8-byte ID. A stealth result counts only if the decrypted payload is byte-identical; a
watermark result counts only if it is detected and the ID matches.

| Pipeline (simulated) | Stealth 100 B | Stealth 2 KB | Robust (8-byte ID) |
|---|---|---|---|
| WhatsApp, sent as photo (≤1600 px, JPEG q75, EXIF stripped) | 0/6 | 0/6 | 6/6 |
| WhatsApp, sent as document | 6/6 | 6/6 | 6/6 |
| Telegram, compressed photo (≤1280 px, JPEG q87) | 0/6 | 0/6 | 6/6 |
| Telegram, compressed photo (≤2560 px, JPEG q87) | 0/6 | 0/6 | 6/6 |
| Telegram, sent as file | 6/6 | 6/6 | 6/6 |
| Instagram feed (1080 w, JPEG q75, 4:2:0) | 0/6 | 0/6 | 6/6 |
| Instagram feed (1080 w, JPEG q85, 4:2:0) | 0/6 | 0/6 | 6/6 |
| X/Twitter, PNG kept as PNG (≤4096 px) | 6/6 | 6/6 | 6/6 |
| X/Twitter, converted to JPEG q85 (≤4096 px) | 0/6 | 0/6 | 6/6 |
| Email attachment | 6/6 | 6/6 | 6/6 |
| Google Drive (download original) | 6/6 | 6/6 | 6/6 |
| Screenshot (1.25× rescale, PNG) | 0/6 | 0/6 | 6/6 |

Run time: 223 s. Stealth recovered only where the bytes (or at least the pixels) were
unchanged. The watermark was recovered after every simulated pipeline, including the
1.25× screenshot rescale.

### Pipeline assumptions

These parameters are **commonly reported** in blog posts, forums and developer
write-ups. They are not published by the platforms, they change without notice, and
platforms may choose quality per image. None of them was measured for this page.

| Platform | Modelled as |
|---|---|
| WhatsApp, photo | long side resized to ≤ 1600 px (Lanczos), JPEG quality ≈ 75, 4:2:0 chroma, EXIF stripped |
| WhatsApp, document | byte-identical |
| Telegram, compressed photo | long side ≤ 1280 px (also modelled at 2560 px, reported for newer clients), JPEG quality ≈ 87 |
| Telegram, file | byte-identical |
| Instagram feed | width resized to 1080 px, JPEG quality 75 and 85 (both modelled), 4:2:0 chroma |
| X/Twitter | long side ≤ 4096 px; PNGs under about 900 KB reportedly stay PNG (modelled as a lossless re-encode), otherwise JPEG quality ≈ 85. Both cases are modelled; note that the stego PNGs of these covers are well above 900 KB, so the JPEG case is the realistic one for photos |
| Email attachment | byte-identical (assumes no gateway rewriting) |
| Google Drive | byte-identical download of the original file |
| Screenshot | 1.25× rescale (bicubic), saved as PNG; no cropping or UI chrome, so this is the easy case |

The byte-identical rows are a check that the tool itself round-trips; they say nothing
about whether the platform really is byte-identical. That is what column (b) is for.

## (b) Tested on the live platform

| Platform | Stealth | Robust | Notes |
|---|---|---|---|
| WhatsApp (photo / document) | UNTESTED | UNTESTED | |
| Telegram (compressed / file) | UNTESTED | UNTESTED | |
| Instagram feed | UNTESTED | UNTESTED | |
| X/Twitter | UNTESTED | UNTESTED | |
| Email attachment | UNTESTED | UNTESTED | |
| Screenshot | UNTESTED | UNTESTED | |
| Google Drive (API upload with conversion disabled, then file download), 2026-12-19 | **SURVIVED** | survives (implied by byte-identical transfer) | A 64×64 stealth PNG (12,420 bytes) came back byte-identical (SHA-256 `095a2b50…3961` both ways) and the message revealed correctly. The watermark was not decoded separately. The web UI was not tested: viewing or downloading through Drive's web preview, or sharing as an image, may serve a re-encoded preview; that path is untested. |

## (c) Expected behaviour

| Transfer | Stealth | Robust |
|---|---|---|
| Byte-identical (file / document, email, cloud storage original) | survives | survives |
| Lossless re-encode, same size (PNG kept as PNG) | survives, as long as pixels are unchanged | survives |
| Any JPEG/WebP recompression | **lost**: LSBs are destroyed and the GCM tag fails, so reveal reports `NO_MESSAGE` | survives typical quality (q ≥ 50 measured in WATERMARK.md §8) |
| Proportional resize | **lost** | survives (0.5×–2× measured); mixed at 0.25× |
| Screenshot with scaling only | **lost** | survives (scaling is in scope; 6/6 in simulation) |
| Screenshot with cropping or UI chrome, photo of a screen | **lost** | **lost** (cropping is out of scope, WATERMARK.md §10) |
| Crop, rotate, filters, AI "enhance" | **lost** | **lost** |

Stealth failure is always clean: a damaged image gives `NO_MESSAGE`, never a partly
wrong message.
