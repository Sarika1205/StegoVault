# StegoVault

[![CI](https://github.com/Sarika1205/StegoVault/actions/workflows/ci.yml/badge.svg)](https://github.com/Sarika1205/StegoVault/actions/workflows/ci.yml)
[![Pages](https://github.com/Sarika1205/StegoVault/actions/workflows/pages.yml/badge.svg)](https://github.com/Sarika1205/StegoVault/actions/workflows/pages.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)

**Hide an encrypted, authenticated message inside an ordinary image, entirely on your
own device.**

StegoVault is a web app (installable, offline PWA), a Chrome/Firefox extension and a
Python CLI that all read and write one byte-level specified format. The message is
encrypted with a key derived from a password (scrypt, HKDF-SHA256, AES-256-GCM) and
scattered across the image's least-significant bits at positions only that password can
find. A TypeScript implementation and an independently written Python implementation are
cross-checked against shared test vectors on every CI run.

**Live demo:** <https://sarika1205.github.io/StegoVault/>

![Hiding a message in a photo, then revealing it](apps/web/docs-screens/hero.gif)

| | |
|---|---|
| ![Hide screen with live readings](apps/web/docs-screens/desktop-hide.jpg) | ![Result: before/after slider and detectability](apps/web/docs-screens/desktop-result.jpg) |
| ![Reveal screen with the decrypted message](apps/web/docs-screens/desktop-reveal.jpg) | ![Mark an image](apps/web/docs-screens/desktop-mark.jpg) |

## Contents

- [Why](#why)
- [Features](#features)
- [How it works](#how-it-works)
- [Security model and limits](#security-model-and-limits)
- [Tech stack](#tech-stack)
- [Repository layout](#repository-layout)
- [Getting started](#getting-started)
- [Testing](#testing)
- [Continuous integration and deployment](#continuous-integration-and-deployment)
- [Benchmarks](#benchmarks)
- [Documentation](#documentation)
- [License](#license)

## Why

Most "hide text in an image" tools write the message unencrypted, or lightly obfuscated,
into the first pixels of the image. Anyone who knows to look can read it, detect it, or
alter it without being noticed, and many tools upload your image to a server.

StegoVault encrypts and authenticates the message, scatters it across the image with a
password-keyed permutation, and never sends anything over the network.

## Features

- **Three front ends, one format.** A website that installs as an offline PWA, a
  Chrome/Firefox extension (hide in or reveal from any image on a page via the context
  menu), and a Python CLI. An image produced by one opens in the others.
- **Authenticated encryption.** Wrong passwords and tampered images fail with a single
  generic error; there is never partial or corrupted output.
- **Text or files.** Hide a text message or an arbitrary file (name and type are kept),
  with optional deflate compression.
- **Plausible deniability.** Every image carries two lanes. You can put a decoy message
  under a second password; otherwise the second lane is filled with random chaff, so
  revealing one password does not show whether a second message exists.
- **Live readings.** As you type, the app shows capacity used, an estimated PSNR, a
  detection-risk level based on fill, and password strength (common passwords are
  blocked).
- **Robust watermark mode.** Embeds a short 1-8 byte ID (for example an ownership tag)
  that survives typical JPEG/WebP re-encoding and resizing. It is keyed, not secret.
- **Steganalysis panel.** Chi-square, RS analysis and LSB entropy on any image, plus a
  heatmap of exactly which pixels changed between cover and output.
- **Private by construction.** No runtime network requests, no telemetry, a strict
  Content Security Policy, and all heavy work in a Web Worker.

## How it works

The normative specification is [docs/FORMAT.md](docs/FORMAT.md); this is a summary of
what both implementations do.

### Key derivation

```
salt    = 16 random bytes from a CSPRNG (fresh for every image)
master  = scrypt(NFC(password), salt, N = 2^17, r = 8, p = 1, dkLen = 32)
k_*     = HKDF-SHA256(master, info = per-purpose label)   # encryption, permutation, direction keys
```

A single scrypt evaluation per password guess is the only way in: there is no cheaper
brute-force oracle, and no KDF parameters, magic number or length field are stored in
the clear.

### Encryption

A 32-byte header (magic, version, lane, mode, lengths) and the padded payload are sealed
separately with **AES-256-GCM**. The salt and the header are bound in as associated data,
so any change to salt, header or body is detected. Payloads are padded so both lanes have
the same length.

### Embedding

- Only the R, G and B channels carry data; alpha is never modified.
- The 16-byte salt is written to 128 public slots chosen from the image dimensions
  (anyone can read the salt; that is what a salt is for).
- Pixels are split into two **lanes** (even and odd pixel indices). Each lane's bit order
  is a **keyed Fisher-Yates shuffle** driven by an AES-256-CTR keystream, so message bits
  are scattered uniformly and their positions are unknown without the password.
- Bits are written with **LSB matching** (+/-1 with a keyed random direction) rather than
  LSB replacement, which removes the pairs-of-values artefact that chi-square and RS
  steganalysis look for.
- The output is a PNG with all ancillary chunks (EXIF, text, ICC) stripped.

Capacity per lane is `floor((slots - 128) / 8) - 48` bytes, roughly 3/16 of a byte per
pixel.

## Security model and limits

Read the full [threat model](docs/THREAT_MODEL.md) before relying on this. In short:

- **The message is only as strong as the password.** scrypt makes guessing slow, not
  impossible.
- **Stealth mode does not survive lossy processing.** Any JPEG/WebP recompression,
  resize, crop or screenshot destroys the hidden data. Send the stego image as a file
  (document attachment, cloud storage), not as a "photo". See the
  [survival matrix](docs/SURVIVAL_MATRIX.md).
- **Hiding that a message exists is the weakest guarantee.** At high fill, statistical
  steganalysis can flag an image; the detection-risk reading reports this.
- **Deniability is limited.** It helps against someone who obtains one password, not
  against someone who can compare the image with its original cover.
- **No sender authentication.** Anyone who knows the password can write a valid message.
- **The robust watermark is keyed, not encrypted,** and does not survive cropping or
  rotation.

Design review and findings: [docs/SECURITY_REVIEW.md](docs/SECURITY_REVIEW.md).
Vulnerability reporting: [SECURITY.md](SECURITY.md).

## Tech stack

| Area | Technology |
|---|---|
| Core library | TypeScript, Web Crypto (AES-GCM, AES-CTR), [`@noble/hashes`](https://github.com/paulmillr/noble-hashes) (scrypt, HKDF, SHA-256), `fast-png`, `fflate` |
| Web app | Preact, Vite, Web Worker, Service Worker (offline PWA) |
| Extension | Manifest V3 for Chrome and Firefox, Rolldown build, Web Worker |
| Python | Python 3.10+, `cryptography`, NumPy, Pillow, argparse CLI |
| Testing | Vitest, Playwright with axe accessibility checks, pytest, seeded fuzzing |
| Tooling | npm workspaces, ESLint, Prettier, Ruff, GitHub Actions, Dependabot |

## Repository layout

```
packages/core     TypeScript core: format v2, crypto, PNG codec, steganalysis, watermark
apps/web          Static website / PWA (Vite + Preact), deployed to GitHub Pages
apps/extension    Chrome and Firefox (MV3) extension
python/           Independent Python implementation and the `stegovault` CLI
vectors/v2        Interop test vectors, generated by python/tools/gen_vectors.py
docs/             Format spec, API contract, architecture, threat model, reviews
```

```mermaid
flowchart LR
    F["FORMAT.md + WATERMARK.md"] --> CORE["packages/core (TS)"]
    F --> PY["python/stegovault (reference)"]
    PY -- writes --> V[("vectors/v2")]
    V -- checked by --> CORE
    CORE --> WEB["web app worker"]
    CORE --> EXT["extension worker"]
    PY --> CLI["stegovault CLI"]
```

Data flow and trust boundaries: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Getting started

### Web app

Requires Node.js 22 (see `.nvmrc`).

```sh
npm ci
npm run build                        # builds the web app and the extension
npm run dev -w @stegovault/web       # development server
npm run preview -w @stegovault/web   # serve the production build on port 4173
```

### Browser extension

```sh
npm run build -w @stegovault/extension
```

Then load `apps/extension/dist-chrome` (or `dist-firefox`) as an unpacked extension.
Step-by-step instructions: [apps/extension/INSTALL.md](apps/extension/INSTALL.md).

### Python CLI

Requires Python 3.10+.

```sh
pip install -e python
stegovault hide cover.png -o stego.png -m "meet at the old mill at dawn"
stegovault reveal stego.png
stegovault capacity cover.png
stegovault analyze stego.png --json
```

The password is prompted for interactively (or read with `--password-stdin`). More in
[python/README.md](python/README.md).

## Testing

```sh
npm test                 # Vitest unit tests for core, web app and extension
npm run test:interop     # TypeScript core against the Python-generated vectors
npm run e2e              # Playwright end-to-end (first: npx playwright install chromium)
npm run lint && npm run typecheck

pip install -e "python[dev]"
pytest python            # Python unit, CLI and fuzz tests
ruff check python
```

**Interoperability is tested, not claimed.** The Python package was written from the
specification rather than ported from the TypeScript. It generates the vectors in
[`vectors/v2`](vectors/v2) (inputs, intermediate values and output hashes, including
tamper cases); CI regenerates them, fails if a single byte changes, and runs the
TypeScript core against them. Watermark fixtures are checked in both directions.

Platform notes (including Windows Smart App Control): [docs/DEVELOPING.md](docs/DEVELOPING.md).

## Continuous integration and deployment

[`.github/workflows/ci.yml`](.github/workflows/ci.yml) runs on every push and pull request:

| Job | What it checks |
|---|---|
| Node | ESLint + Prettier, `tsc` typecheck, Vitest, production build |
| Python 3.11 / 3.12 / 3.13 | Ruff, pytest |
| Interop | Python regenerates the vectors byte for byte; TypeScript core passes against them |
| End-to-end | Playwright against the built web app and the unpacked Chrome extension |
| Dependency audit | `npm audit` (runtime) and `pip-audit` on the locked requirements; also weekly |
| Fuzz | Time-boxed fuzzing (20,000 iterations) of the header, payload and image parsers |

Actions are pinned to commit SHAs. Pushing to `main` deploys the website to GitHub Pages
([`pages.yml`](.github/workflows/pages.yml)) with a reproducible build and published file
hashes. Version tags build release artifacts: deterministic extension zips, a Python
sdist and wheel, and checksums ([`release.yml`](.github/workflows/release.yml)).

## Benchmarks

12 MP cover (4000 x 3000), incompressible payloads, mid-range Windows laptop.

| Payload | TypeScript embed + extract (excl. scrypt) | Python embed (total) |
|---|---|---|
| 1 KB / 1 KiB | 56 ms | 0.42 s |
| 100 KB (TS) / 64 KiB (Py) | 591 ms | 0.86 s |
| 1 MB / 1 MiB (about 47% fill) | 2475 ms (1604 embed + 870 extract) | 5.5 s |

scrypt (N = 2^17) deliberately adds about 1.4 s per password in the browser. Reproduce
with `npm run bench -w @stegovault/core` and `python python/tools/bench.py`.

## Documentation

| Document | Contents |
|---|---|
| [docs/FORMAT.md](docs/FORMAT.md) | Normative byte-level specification of format v2 |
| [docs/WATERMARK.md](docs/WATERMARK.md) | Robust watermark specification |
| [docs/API.md](docs/API.md) | Cross-package API contract |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Components, data flow, trust boundaries |
| [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md) | Adversaries, guarantees, non-goals |
| [docs/SECURITY_REVIEW.md](docs/SECURITY_REVIEW.md) | Design review findings and fixes |
| [docs/SURVIVAL_MATRIX.md](docs/SURVIVAL_MATRIX.md) | What survives which sharing pipeline |
| [docs/case-study.md](docs/case-study.md) | Project write-up: from the v0 scripts to v2 |
| [CONTRIBUTING.md](CONTRIBUTING.md), [CHANGELOG.md](CHANGELOG.md) | Contributing guide and release history |

## License

[MIT](LICENSE)
