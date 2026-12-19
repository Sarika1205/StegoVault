# StegoVault

**Hide an encrypted message inside an ordinary image, on your own device.**
A website/PWA, a browser extension and a Python CLI, all reading and writing one
specified format.

![Hiding a message in a photo, then revealing it](apps/web/docs-screens/hero.gif)

Live demo: <https://sarika1205.github.io/StegoVault/>

| | |
|---|---|
| ![Hide screen with live readings](apps/web/docs-screens/desktop-hide.jpg) | ![Result: before/after slider and detectability](apps/web/docs-screens/desktop-result.jpg) |
| ![Reveal screen with the decrypted message](apps/web/docs-screens/desktop-reveal.jpg) | ![Mark an image](apps/web/docs-screens/desktop-mark.jpg) |
| ![How it works](apps/web/docs-screens/desktop-how.jpg) | ![On a phone](apps/web/docs-screens/mobile.jpg) |

## The problem

Most "hide text in an image" tools write the message unencrypted, or lightly
obfuscated, into the first pixels of the image. Anyone who knows to look can read it,
detect it, or change it without being noticed. Many also upload your image to a server.

StegoVault encrypts and authenticates the message with a password, scatters it across
the image at positions only the password can find, and does all of this locally.

## Features

- **Three surfaces, one format.** A website that installs as an offline PWA, a Chrome
  and Firefox extension (hide in or reveal from an image on any page), and a Python CLI.
  An image made by one opens in the others.
- **Live meters.** While you type, the app shows how much of the image's capacity the
  message uses, a detection-risk reading based on fill, and password strength.
- **Deniability.** Every image has two lanes. You can put a decoy message under a
  second password; otherwise the second lane is filled with chaff, so giving up one
  password does not show whether a second message exists.
- **Stealth or Robust.** Stealth carries kilobytes, encrypted and authenticated, but does
  not survive recompression. Robust embeds a short 8-byte ID (for example an ownership
  tag) that survives typical JPEG/WebP re-encoding and resizing, but is not secret.
- **Steganalysis panel.** Run chi-square, RS analysis and LSB entropy on any image, and
  see a heatmap of what changed between cover and output.
- No network requests at runtime, no telemetry, strict CSP..

## Architecture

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

Details, data flow and trust boundaries: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Interoperability, shown rather than claimed

- **Specification:** [docs/FORMAT.md](docs/FORMAT.md) (stealth) and
  [docs/WATERMARK.md](docs/WATERMARK.md) (robust) define every byte.
- **Independent encoder:** the Python package was written from the spec, not ported
  from the TypeScript.
- **Vectors:** Python generates [`vectors/v2`](vectors/v2), with intermediate values and
  output hashes for every case.
- **CI runs both:** each push regenerates the vectors with Python, fails if a byte
  changes, and runs the TypeScript core against them. Watermark fixtures are checked in
  both directions, byte for byte.

## Benchmarks

12 MP cover (4000 × 3000), incompressible payloads, mid-range Windows laptop.

| Payload | TypeScript embed + extract (excl. scrypt) | Python embed (total) |
|---|---|---|
| 1 KB / 1 KiB | 56 ms | 0.42 s |
| 100 KB (TS) / 64 KiB (Py) | 591 ms | 0.86 s |
| 1 MB / 1 MiB (about 47% fill) | 2475 ms (1604 embed + 870 extract) | 5.5 s |

scrypt (N = 2^17) adds about 1.4 s per password in the browser, by design. Timings vary
with machine load; reproduce with `python python/tools/bench.py` and
`npm run bench -w @stegovault/core`.

The 12 MP encode + decode budget of 3 s is met for all payloads up to 47% fill
**excluding** the deliberate password-hashing cost; including scrypt, a full
hide + reveal of 1 MB in a 12 MP image takes about 5.3 s.

## Will it survive being sent?

Short version: **send the stego image as a file, not as a photo.** Stealth mode survives
only byte-identical transfers (a "document" or "file" in chat apps, email attachments,
cloud storage). In simulation it did not survive any recompression, resize or
screenshot. The Robust watermark survived every simulated pipeline. Only Google Drive
has been tested on the live service so far.

Full matrix, with what is simulated, what is tested and what is only expected:
[docs/SURVIVAL_MATRIX.md](docs/SURVIVAL_MATRIX.md).

## Security and limitations

Read the [threat model](docs/THREAT_MODEL.md) before relying on this. In short:

- The message is as safe as the password. scrypt makes guessing slow, not impossible.
- Hiding that a message exists is the weakest guarantee. At high fill, steganalysis can
  flag an image; the detection-risk meter tells you.
- Deniability is limited: it helps against someone who gets one password, not against
  someone who can compare the image with its original cover.
- Anyone with the password can write a message; there is no sender authentication.
- The Robust watermark is keyed, not encrypted, and does not survive cropping or rotation.

Design review and findings: [docs/SECURITY_REVIEW.md](docs/SECURITY_REVIEW.md). Project
story: [docs/case-study.md](docs/case-study.md).

## Run it

**Web app** (Node 22+):

```sh
npm ci
npm run build
npm run dev -w @stegovault/web
```

**Extension:** `npm run build -w @stegovault/extension`, then load
`apps/extension/dist-chrome` (or `dist-firefox`) as an unpacked extension. Step by
step for Chrome and Firefox: [apps/extension/INSTALL.md](apps/extension/INSTALL.md).

**CLI** (Python 3.10+):

```sh
pip install -e python
stegovault hide cover.png -o stego.png -m "meet at the old mill at dawn"
stegovault reveal stego.png
```

More in [python/README.md](python/README.md) and [docs/DEVELOPING.md](docs/DEVELOPING.md).

## Licence

MIT. See [LICENSE](LICENSE).
