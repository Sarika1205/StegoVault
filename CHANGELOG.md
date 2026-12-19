# Changelog

## [2.1.0] - 2026-12-19

### Changed
- New dark "terminal" design for the website and the extension, plus a new geometric logo
  (an image frame with one hidden pixel). Readings now show as a monospace HUD and progress
  as log lines; revealed messages get a decrypt-style animation (off under reduced motion).
- The repository was renamed to StegoVault. The live site is now https://sarika1205.github.io/StegoVault/,
  with a mirror on Vercel.

### Removed
- The Tamil translation and the light theme. The app is English-only and dark-only.

### Added
- Vercel deployment config with security headers (CSP incl. `frame-ancestors 'none'`, HSTS,
  nosniff, no-referrer).

## [2.0.0] - 2026-12-19

A rewrite. v0 was two Python scripts (XOR + sequential LSB); v2 is a specified,
authenticated format with three front ends and an independent second implementation.

### Added
- Monorepo layout: `packages/core`, `apps/web`, `apps/extension`, `python/`, `docs/`, `vectors/`.
- Format v2 specification (docs/FORMAT.md, revision 2) and cross-language API contract
  (docs/API.md).
- `@stegovault/core` (TypeScript): scrypt + HKDF key derivation, AES-256-GCM framing,
  keyed scattered LSB matching via a prefix-stable Fisher–Yates shuffle, padded payload
  container with optional deflate, text and file payloads, PNG writer without metadata.
- Python reference implementation and `stegovault` CLI (`hide`, `reveal`, `capacity`),
  written from the spec; generates the shared vectors in `vectors/v2`.
- Deniable mode: two lanes per image, message + decoy under two passwords.
- Robust watermark mode (docs/WATERMARK.md): 1–8 byte keyed ID in mid-frequency DCT
  coefficients, convolutional code with soft Viterbi, closed-loop embedding; TS and
  Python byte-identical.
- Steganalysis panel: chi-square, RS analysis, LSB entropy and a difference heatmap
  (TS + Python).
- Web app / PWA: hide, reveal, how-it-works and walkthrough; live capacity, detection-risk
  and password-strength meters; English and Tamil; offline service worker; share target.
- Browser extension (Chrome and Firefox, MV3): hide or reveal from an image on a page,
  files and an optional decoy; store listing, privacy answers and install guide.
- Tests: Vitest and pytest suites, seeded fuzz loops, interop vectors, Playwright e2e for
  web and extension (CSP, keyboard, axe, offline).
- CI: lint, typecheck, unit tests, Python 3.x matrix, vector reproducibility and TS
  interop, e2e, dependency audit (`npm audit`, `pip-audit`), time-boxed fuzz; Pages and
  release workflows.
- Benchmarks (`python/tools/bench.py`, `npm run bench -w @stegovault/core`), watermark
  robustness matrix (`python/tools/watermark_robustness.py`) and simulated platform
  survival matrix (`python/tools/survival.py`, docs/SURVIVAL_MATRIX.md).
- Docs: THREAT_MODEL.md, SECURITY_REVIEW.md, ARCHITECTURE.md, case study.

### Changed
- Messages are encrypted and authenticated (AES-256-GCM) instead of XOR-obfuscated.
- Bits are scattered over keyed pixel positions with ±1 LSB matching instead of written
  sequentially with LSB replacement.
- Output is always PNG with no ancillary chunks.
- FORMAT.md §9 now points to WATERMARK.md; §10 is reserved.

### Security
- SR-1 fixed in revision 2: every image uses two lanes (message + chaff, or message +
  decoy), so surrendering one password no longer reveals that an image is deniable.
- SR-2 fixed: both lanes are always written and padded to the same length, so lane fills
  do not reveal which lane is real or the exact message length.
- Test-only fixed-salt inputs are named `unsafe…ForTests` and are unreachable from any UI,
  CLI flag, URL or message (SR-3). Passwords are compared after NFC (SR-4).
- File names and MIME types from images are treated as untrusted and sanitised (SR-5);
  pixel limits are checked from the image header before decoding and PFY
  state stays sparse, bounding decoder memory (SR-6).
- Wrong password, no message and tampering all return the same `NO_MESSAGE`.
- Passwords are never accepted as CLI argument values; weak passwords are refused.
- Strict CSP; no remote origins, telemetry, `eval` or `new Function`.

### Removed
- v0 scripts `hide_text.py` / `show_text.py` (XOR + sequential LSB). They remain in git
  history.
