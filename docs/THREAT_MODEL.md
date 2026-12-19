# StegoVault threat model

This document says what StegoVault protects, against whom, and — just as
important — what it does not. It covers format v2 ([FORMAT.md](FORMAT.md)) and the
three surfaces that implement it: the website / PWA, the Chrome and Firefox
extension, and the Python CLI. The design review of the format itself, with open
findings, is in [SECURITY_REVIEW.md](SECURITY_REVIEW.md).

If you only read one section, read [§7 Use it safely](#7-use-it-safely).

## 1. What StegoVault is, in one paragraph

StegoVault encrypts a short message or file with a password (scrypt → HKDF →
AES-256-GCM) and hides the ciphertext in the least significant bits of a lossless
image, at positions and with ±1 directions chosen by keys derived from the password.
Everything runs on your device; nothing is uploaded. Without the password, the image
contains no readable structure. With it, the message is recovered and its integrity
is checked. An optional deniable mode stores two messages under two passwords. A
separate robust watermark mode embeds a short ID that survives recompression but
provides no secrecy.

## 2. Assets

| Asset | What "protected" means | Primary mechanism |
|---|---|---|
| **A1 Message confidentiality** | Nobody without the password can read the message. | AES-256-GCM under a key from scrypt(password, salt). |
| **A2 Existence secrecy** | Nobody can tell that an image carries a message. | Encrypted header (no magic/length in clear), keyed scattering, LSB matching, low fill. **Weakest property** — see §5.1. |
| **A3 Integrity** | Modified or truncated data is rejected, never shown half-decrypted. | GCM tags on header and body; header bound to the body as AAD. |
| **A4 Deniability** | Under coercion, giving up one password does not reveal or prove the other message. | Two lanes in disjoint pixel sets under independent keys. **Limited** — see §5.4. |
| **A5 The password** | The password is not leaked by the tool and is expensive to guess offline. | No storage, no network; scrypt N=2^17 (128 MiB) per guess. |
| **A6 Your device and browser** | Opening an untrusted image cannot run code or exhaust memory. | Size limits, bomb guards, strict CSP, no `eval`, file payloads offered only as downloads. |

## 3. Adversaries and trust boundaries

### 3.1 Adversaries

| # | Adversary | Capabilities we assume | Goal |
|---|---|---|---|
| E1 | **Casual viewer** | Sees the image. No tools. | Notice anything odd. |
| E2 | **Platform pipeline** | Messengers and social networks resize, recompress to JPEG, strip metadata, convert formats. Not malicious. | (Unintentionally) destroy the message. |
| E3 | **Passive network observer** | ISP, Wi-Fi operator, state-level collection. Sees traffic metadata and, for unencrypted channels, content. | Learn that you use StegoVault or that you exchange images. |
| E4 | **Forensic analyst** | Has the stego image, knows StegoVault and FORMAT.md, runs modern steganalysis: rich-model (SRM) features with ensemble classifiers, deep-learning detectors (e.g. SRNet-class CNNs), quantitative fill estimators, JPEG-compatibility tests. May have many images from the same camera. Unlimited offline compute within budget. | Prove a message exists; recover it by guessing the password. |
| E5 | **Coercer** | Has you and your device, can demand passwords, knows how StegoVault works. | Get every message; detect lying. |
| E6 | **Malicious web content / extension / browser** | A website you visit; another installed extension; a compromised or hostile browser build. | Read your password or message; tamper with the tool. |
| E7 | **Compromised device / OS** | Malware with your user's privileges or root; keyloggers; memory and swap access. | Everything. |
| E8 | **Supply-chain attacker** | Compromises the GitHub account, a CI action, an npm/PyPI dependency, or the Pages deployment. | Ship a backdoored build. |
| E9 | **Malicious sender** | Knows the password of an image they send you (they made it). | Crash your tab, trick you into running a file, mislead you about the sender. |

### 3.2 Trust boundaries

```
 ┌──────────────────────── your device ─────────────────────────────────────────┐
 │  OS / other apps / clipboard / swap          (trusted; if not, see E7)       │
 │ ┌───────────────────────── browser ─────────────────────────────────────────┐│
 │ │  other extensions with host access ──► can read the WEBSITE's DOM (E6)    ││
 │ │ ┌──── website origin (github.io) ─────┐   ┌── extension origin ──────────┐││
 │ │ │ UI page (DOM: password, message)    │   │ popup / reveal page / bg     │││
 │ │ │   │ postMessage                     │   │   │ (not readable by pages   │││
 │ │ │   ▼                                 │   │   ▼  or other extensions)    │││
 │ │ │ Web Worker: core, scrypt, GCM       │   │ Worker / offscreen: core     │││
 │ │ │ Service worker + Cache Storage ◄────┼─B2│                              │││
 │ │ └─────────────▲───────────────────────┘   └───────▲──────────────────────┘││
 │ │               │B1 first load / updates            │B3 image bytes from    ││
 │ └───────────────┼───────────────────────────────────┼─  the page (untrusted)┘│
 │  Python CLI (stegovault)  ◄── B4 pip install         │                       │
 └─────────────────┼──────────────────────────────────── ┼───────────────────────┘
                   │                                     │
     GitHub Pages / GitHub Releases / npm / PyPI     arbitrary websites
     (B1, B4: supply chain, E8)                      (B3: E6, E9)
```

- **B1 Hosting → browser.** The website's code comes from GitHub Pages over HTTPS. You
  trust that what is served equals the reviewed source. See §5.7.
- **B2 Service worker cache.** After the first visit the app runs from Cache Storage,
  offline. The cache is only as trustworthy as the deployment it was filled from. See
  §5.8.
- **B3 Web page → extension.** Image bytes from a right-clicked image are untrusted
  input. The page never sees the password or the result; both live only in extension
  pages. See §5.9.
- **B4 Package registries → CLI.** The CLI trusts PyPI/its pinned dependencies
  (`cryptography`, `numpy`, `Pillow`).
- **UI ↔ worker.** The page and its worker are the same origin and trust each other;
  the worker exists for responsiveness, not isolation.
- **Image → decoder.** Every image is untrusted, including ones you made, because
  platforms and senders can change them.

## 4. STRIDE summary

| Category | Threat | Protected? | Notes / section |
|---|---|---|---|
| **S**poofing | A message "from Alice" was made by someone else who knows the password. | **No.** The password is a shared secret; any holder can create valid images. There is no signature. | SECURITY_REVIEW SR-7. Agree on passwords per pair of people; verify important messages out of band. |
| | A look-alike website or store extension steals passwords. | Partly. Only the URLs in README and releases are official; the extension is not on any store. | §5.7, §7 |
| **T**ampering | Image changed in transit (bit flips, crops, recompression). | **Yes, detected.** Decoding fails with one generic error; no partial plaintext. | A3 |
| | Website / extension code replaced (compromised deploy, cache poisoning). | Partly. Detectable with release hashes, reproducible builds, the CLI; not prevented for a user who never checks. | §5.7, §5.8 |
| **R**epudiation | Sender later denies having made an image. | Not a goal. Lack of signatures means anyone with the password could have made it. | — |
| **I**nformation disclosure | Reading the message without the password. | **Yes**, if the password is strong (§5.3). | A1 |
| | Detecting that a message exists. | **Only against weak adversaries** (E1, classical tests). Not against E4 with modern detectors at moderate fill. | §5.1 |
| | Revealing the second message of a deniable image. | Content: yes. Existence: **no** under the current format (open finding SR-1). | §5.4 |
| | Metadata leaks (EXIF, file names, download history, clipboard, spell-check). | Partly: output PNG carries no metadata; everything outside the file is up to you. | §5.5, §5.11 |
| | Password guessing offline. | Rate-limited only by scrypt cost: ~1 000–4 000 guesses/s per high-end GPU (order of magnitude). | §5.3 |
| **D**enial of service | Huge image / decompression bomb / crafted payload exhausts memory. | Yes, by limits (50 MP, header-first size check, 64 MiB inflate cap with exact length). | §5.12 |
| | Platform recompression destroys the message. | **No** for stealth mode (by nature). Robust mode survives some pipelines for tiny IDs. | §5.15, SURVIVAL_MATRIX.md |
| **E**levation of privilege | Payload file or MIME type runs script in the app origin or on your system. | Yes, if implementations follow SR-5: payload files are only offered as downloads, never rendered. Opening a downloaded file is your decision. | §5.17 |
| | Extension abused by a web page. | Minimal surface: `contextMenus` + `activeTab`; host access requested per site on demand; no content scripts that render secrets. | §5.9 |

## 5. Threats in detail

Each subsection states what StegoVault **does** and what it **does not** do.

### 5.1 Modern steganalysis (E4) — existence secrecy

**Does.** Writes no plaintext structure; scatters bits with a keyed permutation; uses
LSB *matching* (±1) instead of LSB replacement, which defeats the classical
pairs-of-values detectors that the in-app detectability panel runs (chi-square,
RS analysis). Keeps alpha untouched. Shows the fill rate and a risk meter while you
type.

**Does not.** Use content-adaptive embedding (HUGO, WOW, S-UNIWARD-style costs) or
syndrome coding to minimise changes. Non-adaptive ±1 embedding is well studied, and
modern detectors are good at it: in published benchmarks (BOSSbase-style 512×512
grey-scale images, rich-model features with ensemble classifiers, and CNN detectors)
non-adaptive ±1 embedding is detected almost perfectly around 0.4 bits per sample,
reliably at 0.1, and better than chance at a few hundredths. Real-world detection on
a single image from an unknown camera is harder than in benchmarks, but do not plan
on that. **The in-app chi-square / RS panel passing tells you nothing about modern
detectors** — those tests are there to show what LSB matching fixes, not to certify
safety.

**Fill-rate guidance.** Fill = bits written ÷ carrier samples in the lane (bits per
colour sample). The number of changed values is about half the bits written.

| Fill | Against E1/E2/classical tests | Against E4 (modern detectors) |
|---|---|---|
| < 0.1 % | Invisible | Low, not zero; few changes per image. Best you can do. |
| 0.1 % – 1 % | Invisible | Plausibly detectable by a targeted analyst with training data from your camera. |
| 1 % – 10 % | Invisible | Likely detectable. |
| > 10 % | Usually invisible; heatmap shows dense changes | Assume detected. |

Examples (12 MP photo, 36 M carrier samples): a 1 KB text message is ≈ 0.02 % fill;
a 200 KB file is ≈ 4.5 %. Deniable mode halves the samples per lane, doubling each
lane's fill. Bigger images do not help proportionally: secure capacity grows roughly
with the *square root* of the number of samples, not linearly.

**Cover choice matters more than settings.**
- Use a **camera photo with natural noise**, not a screenshot, drawing, logo, or an
  image with large flat or saturated (pure black/white) areas. In flat regions, ±1
  noise is obvious.
- **Avoid covers that were JPEGs** (almost every phone photo). Converting a JPEG to PNG
  and embedding leaves pixel values that no longer fit any JPEG quantisation — the
  "JPEG compatibility" test detects even a few changes. If your only source is a
  JPEG, downscale it (e.g. to 50 % or less, by a non-integer-friendly factor) before
  embedding to erase the 8×8 block structure. The app should warn when the input
  was a JPEG.
- Never use an image that exists elsewhere (§5.2).
- A large lossless PNG is itself unusual on platforms where photos are shared as JPEG;
  the choice of file format can raise suspicion before any analysis.

### 5.2 Cover reuse (E4)

**Does not protect against it at all.** If the adversary has the original cover —
because you published it, it came from the web, or you sent it earlier — subtracting
it from the stego image reveals every changed value instantly; no steganalysis needed.
Reusing one cover for two messages is equally fatal: the two stego images differ in
exactly the changed positions, and the 128 salt positions (which depend only on image
size) differ in both, fingerprinting StegoVault (SECURITY_REVIEW N-1).

Use each cover **once**, from a photo you took and never shared. Delete the original
afterwards if its existence would matter.

### 5.3 Weak passwords (E4) — offline brute force

The salt is public by design (§5.6), so an analyst with the image can test password
guesses offline, without rate limits. Each guess costs one scrypt with N = 2^17, r = 8,
p = 1 (128 MiB of memory), then a cheap HKDF + GCM check. There is no cheaper test.

**Cost per guess.** For you: roughly a second in a browser on a mid-range laptop
(longer on phones; measured numbers are in case-study.md). For an attacker: scrypt is
memory-bound; each guess writes and then randomly reads 128 MiB. A GPU with ~1 TB/s
of memory bandwidth tops out around **4 000 guesses/s**; practical figures are lower.
We use **10³–10⁴ guesses/s per high-end GPU** as an order-of-magnitude range, and
about **US $1–2 per GPU-hour** for rented hardware.

| Password | Guesses (worst case) | One GPU @ 10³/s | 1 000 GPUs @ 10⁴/s |
|---|---|---|---|
| Top-1-million list entry | 10⁶ | ~17 minutes | instant |
| Word + digits + symbol (typical "strong" human password) | ~10⁹–10¹¹ | 12 days – 3 years | minutes – 3 hours |
| 3 random diceware words | 4.7 × 10¹¹ (2^38.8) | ~15 years | ~13 hours |
| 4 random diceware words | 3.7 × 10¹⁵ (2^51.7) | ~116 000 years | ~12 years |
| 5 random diceware words | 2.8 × 10¹⁹ (2^64.6) | out of reach | ~90 000 years |
| 6 random diceware words | 2.2 × 10²³ (2^77.5) | out of reach | out of reach |
| 16 random characters (a–z, A–Z, 0–9) | 4.8 × 10²⁸ | out of reach | out of reach |

Averages are half these figures. Against a well-funded analyst, use at least **5 random
words** or **14+ random characters** generated by a password manager or dice — not
invented by you.

**The strength gate.** Before embedding, the app estimates how guessable the password
is (zxcvbn-style: dictionaries, common passwords, keyboard patterns, dates, repeats)
and **blocks** the weakest band outright, warning on the next. It is a floor, not a
guarantee: it cannot know that your "random" phrase is a song lyric, and it
overestimates passwords built from patterns it does not know. The CLI applies the same
policy.

### 5.4 Coercion and deniability (E5)

**Does.** In deniable mode, two messages are written into disjoint pixel sets (even
and odd pixels) under keys derived from two different passwords. Each password
decrypts only its own lane; without the other password, the other lane is
indistinguishable from random noise. Which message goes in which lane is random.

**Does not — read this before relying on it.**

1. **Open finding SR-1: deniable images are recognisable as deniable.** Under format v2
   as currently specified, a single-message image uses lane 0 and a deniable image uses
   lanes 1 and 2. A coercer who obtains one password and knows the format sees that
   the message came from lane 1 or 2, which tells them a second message almost
   certainly exists. Until SR-1 is fixed (every image written as two lanes, with
   random chaff in single-message mode), **deniable mode does not provide deniability
   against anyone who knows how StegoVault works.** This section will be updated
   when the format changes.
2. **Statistics of both lanes.** A steganalyst can estimate the embedding rate of even
   and odd pixels separately. If your decoy is 40 bytes and the other lane looks
   20 KB full, the story does not hold (SR-2). Make the decoy about as long as the
   real message.
3. **Twice the changes.** An image with a decoy has roughly twice as many modified
   values as one with a single message, so it is easier to detect at all (§5.1).
4. **Your device tells the story.** The coercer can look at your browser history, the
   installed PWA or extension, the CLI and your shell history, download history
   (file names, times), drafts, clipboard history, and the original cover photo in
   your gallery. StegoVault cannot hide that you have it.
5. **A plausible decoy.** The decoy must be something you would genuinely want to hide,
   and its password must not be trivially related to the real one (the coercer will
   try variations).
6. **Coercion is a human problem.** Deniability is only useful if the coercer cannot
   simply keep demanding "the other password". If they will assume a second message
   exists regardless, no format can help.

### 5.5 Metadata

**Does.** Writes the output as a plain PNG with no ancillary chunks: no EXIF, GPS,
camera model, timestamps, ICC profile or text chunks. EXIF from your original photo
is **not** copied.

**Does not.**
- Control the **file name**. Use a neutral one (`IMG_2041.png`), not
  `secret-stegovault.png`. The download name the app suggests should be neutral.
- Hide which **software** wrote the PNG. Compression level, filter choices, chunk
  layout and RGB vs RGBA can fingerprint the encoder (our PNG writer, Pillow). Camera
  photos are almost never PNG.
- Remove the **absence** of metadata: a photo with no EXIF at all is mildly unusual.
- Touch file-system metadata, download history, or cloud-sync history.

### 5.6 The public salt and fixed nonces

The 16-byte salt is stored in 128 pixel positions that anyone can compute from the
image size. That is intentional: a salt prevents precomputation and makes every
encode use fresh keys; it does not need to be secret. Because the salt bits are
random, they look like ordinary noise (SECURITY_REVIEW §1.6).

AES-GCM uses two fixed nonces (`…01` header, `…02` body). That is safe only because the
key is unique per (password, salt, lane), and the salt is freshly random for every
encode. Reusing a salt with the same password for a different message would be
catastrophic (nonce reuse in GCM); the apps never expose a way to choose the salt
(SR-3).

### 5.7 Hosting supply chain (E8)

The website is static files on GitHub Pages. Whoever can push to the `main` branch,
tamper with the Pages deployment, compromise a CI action or a build dependency, or
control the GitHub account can ship JavaScript that sends your password somewhere.
There is no server-side component we can monitor, and a browser loads whatever the
host serves.

**Mitigations in place.**
- Open source; every deployed build comes from CI on a tagged commit.
- CI actions pinned to full commit SHAs; npm and pip dependencies pinned by lockfiles;
  `npm audit` and `pip-audit` on every push; Dependabot for updates.
- Strict Content Security Policy (no inline script, no `eval`, no remote origins;
  `connect-src 'self'`), so a compromised *dependency* cannot quietly fetch remote code
  or post data off-site without the build itself being changed.
- Release artifacts (web bundle, extension zips, Python wheel/sdist) with
  `SHA256SUMS.txt` and GitHub build-provenance attestations
  (`gh attestation verify <file> --repo <owner>/<repo>`).
- Builds aim to be reproducible (fixed `SOURCE_DATE_EPOCH`, sorted archives, lockfiles),
  so anyone can rebuild a tag and compare hashes.
- **The CLI is an independent implementation.** Decoding an image made by the website
  with the Python CLI confirms it is a genuine format-v2 encryption under your
  password. Because encoding is deterministic given the salt (FORMAT.md §1.3), a
  re-encode-and-compare check of the message lane is possible in principle; a
  `verify` command is proposed, not yet shipped.
- **The unpacked extension is the most pinnable surface.** Loaded from a release zip
  whose hash you checked, it never updates itself.

**Limits.** None of this *prevents* a malicious deploy; it makes one detectable by
people who check. GitHub Pages cannot send HTTP security headers, so the CSP is
delivered as a `<meta>` tag, which cannot express `frame-ancestors` (the page could be
framed; the app should refuse to run inside a frame). For high-stakes use, run a
release you verified locally (the extension, or the CLI) rather than the live website.

### 5.8 Service worker cache (B2)

The PWA caches its files so it works offline. This helps a little against a later
malicious deploy (an already-installed app keeps running the cached version while
offline), but **it is not pinning**: browsers re-check the service worker script on
navigation (at least every 24 hours) and the app will update itself from whatever is
deployed. A malicious version, once cached, also persists offline.

Cache Storage is per-origin and cannot be written by other sites. It can be poisoned
only by code running in the app's own origin — which is why XSS in the app (§5.17,
SR-5) would be serious: injected script could register a service worker that persists
after the page closes. Clearing site data removes it.

### 5.9 Malicious websites, extensions and browsers (E6)

- **Web pages** cannot read StegoVault's extension pages, and the extension never
  renders a password field or a revealed message inside a web page: right-click
  actions open an extension-owned page. The page only supplies image bytes, which are
  untrusted input (it can serve different bytes to the extension than it shows you, or
  a huge file; limits in §5.12 apply).
- **Extension permissions:** `contextMenus` and `activeTab` only, no content scripts that
  persist, no remote code (MV3 forbids it; our CSP forbids it). Cross-origin image
  fetches need host permission, which is requested per site, on demand, as an
  optional permission you can revoke.
- **Other extensions** with "read and change all your data on all websites" can read
  and alter the StegoVault **website** — every keystroke, the password, the revealed
  message. They cannot read other extensions' pages. If you have extensions you do not
  fully trust, use StegoVault's extension or the CLI, or a separate browser profile
  with no other extensions.
- **The browser itself** is trusted. A malicious or compromised browser defeats
  everything.
- **Spell-check and grammar services** may send what you type to a server (Chrome's
  "enhanced spell check", grammar extensions). The message field disables spell-check
  and autocorrect, but extensions may ignore that.
- **Clickjacking.** Because the site can be framed (§5.7), a malicious page could try to
  overlay it. The app refuses to run when framed.

### 5.10 Compromised device or OS (E7) and memory remanence

**Does not protect.** Malware on your device can log keystrokes, read the screen and
the clipboard, read process memory, and replace the browser or the CLI. Nothing
running on that device can defend against it.

**Memory remanence.** The core zeroes key material it controls after use: the scrypt
output, derived keys, and decrypted payload buffers held in typed arrays
(`Uint8Array.fill(0)`; `bytearray` in Python). AES keys are imported into WebCrypto as
non-extractable. But **JavaScript cannot reliably wipe strings**: the password you typed
and the revealed text exist as immutable strings and DOM text until the garbage
collector reuses the memory, and the browser may have copied them (input history,
accessibility tree, crash reports). Python `str` and `bytes` are equally immutable.
Memory can reach the swap file, a hibernation file, or a crash dump. Close the tab
after use; on sensitive machines use full-disk encryption and disable crash-report
uploads.

### 5.11 Clipboard and other side doors

- **Clipboard.** Pasting an image or copying a revealed message puts it on the system
  clipboard, which other apps can read, clipboard managers record, and some OSes sync
  across devices (Windows clipboard history and cloud sync, Apple Universal
  Clipboard). Clear the clipboard after use; prefer drag-and-drop and reading the
  message on screen.
- **Mobile keyboards** learn and may sync words typed into normal text fields (the
  password field is usually excluded; the message field is not). Use the keyboard's
  incognito mode.
- **Web Share Target** (sharing an image *into* the PWA) passes the image through the
  OS share sheet; the receiving app is StegoVault only.
- **Screenshots and screen recording** by the OS or other apps capture the revealed
  message.

### 5.12 Denial of service: huge images, decompression bombs (E9)

**Does.**
- Rejects images smaller than 16×16 or larger than 50 MP (FORMAT.md §3) **from the
  container header**, before decoding pixels, so a tiny PNG that claims 100 000 ×
  100 000 pixels is refused without inflating it. Browser builds may use a lower limit.
- Caps payload decompression at the declared length (≤ 64 MiB) and rejects any
  mismatch (FORMAT.md §5.5).
- Validates `body_len` against capacity before reading the body.
- Runs all heavy work in a Web Worker so a slow decode does not freeze the page.

**Does not.** Prevent someone who knows the password from crafting a maximum-size
image that uses several hundred MB during decode (SR-6) — it fails safely, but your
tab may be killed on a low-memory phone.

### 5.13 The robust watermark is not confidentiality

Robust mode embeds a short ID (≤ 8 bytes) with DCT-domain spread spectrum and error
correction so it survives JPEG recompression and resizing. It is a **tag, not a
secret**:
- Anyone with the watermark key can read the ID, **remove** it (subtract the known
  pattern), or **forge** it onto another image.
- The pattern is designed to survive, so it is far more detectable than stealth mode.
- A watermark key chosen from a small set can be brute-forced.
- It identifies *a copy*; it does not prove authorship in any legal sense.
- Applying the watermark after a stealth message destroys the stealth message; apply
  the watermark first (SECURITY_REVIEW N-6).

### 5.14 Side channels

- **GCM tag comparison** is done by WebCrypto (browser) and `cryptography` (Python),
  which compare in constant time. StegoVault has no MAC or password comparison of its
  own on secret data; the header checks (magic, version, lane) happen only *after*
  authentication succeeded.
- **One error for everything.** Wrong password, no message, corrupted image and bad
  payload all produce the same message. A damaged body with the correct password fails
  slightly later than a wrong password (N-4); only the person running the decoder can
  observe this, and they already have the password.
- **scrypt** makes password-dependent memory accesses; a co-resident attacker with
  cache-timing access could in principle speed up guessing (N-5). That attacker is
  already E7.
- **Rejection sampling** in the permutation takes a key-dependent number of steps;
  this reveals nothing useful (SECURITY_REVIEW §1.7).

### 5.15 Platform pipelines (E2)

Stealth mode requires the exact pixel values. **Anything lossy destroys it**: JPEG
recompression, resizing, screenshots, filters, colour-profile conversion, and most
"send as photo" paths in messengers. Integrity checking means you get a clean "no
message" error, never garbage. Send stego images as **files / documents**, not as
photos. What actually survives each platform, as measured, is in
[SURVIVAL_MATRIX.md](SURVIVAL_MATRIX.md); we only claim what we tested.

### 5.16 Passive network observer (E3)

The app makes no network requests after loading (enforced by CSP `connect-src
'self'`; no analytics or telemetry). An observer can still see that you visited the
StegoVault site (DNS and TLS SNI reveal the `github.io` host), and that you sent an
image of a certain size over some channel. A large PNG where people normally send
JPEGs is itself a signal. Installing the PWA or using the extension/CLI avoids
repeated visits.

### 5.17 Received files are untrusted (E9)

A file payload is whatever the sender put in it, including malware, and its name and
MIME type are chosen by the sender. The apps offer file payloads only as downloads
with a sanitised name and a neutral type; they never open, render or preview them in
the app's origin (SR-5). Text payloads are displayed as plain text, never as HTML.
Treat a revealed file like any email attachment from that sender.

## 6. Residual risks

Accepted, documented risks in v2:

1. **Detection by modern steganalysis** at moderate fill or with poor covers (§5.1).
   Mitigated only by small messages, good covers, no cover reuse.
2. **Deniable mode is recognisable** as deniable to anyone holding one password, until
   SR-1 is fixed; message lengths are not hidden (SR-2).
3. **Weak human passwords** can be brute-forced offline despite scrypt (§5.3).
4. **Supply chain**: a malicious deploy of the website is detectable, not preventable
   (§5.7, §5.8).
5. **Device compromise** and **memory remanence** of strings (§5.10).
6. **No sender authentication** (SR-7).
7. **Fragility**: stealth messages do not survive lossy pipelines (§5.15).
8. **Self-assessment**: this threat model and the format review were written by the
   project, not an independent auditor.

## 7. Use it safely

Plain-English checklist.

1. **Pick a strong password you did not invent**: 5 or more random words (or 14+ random
   characters) from a password manager or dice. Share it in person or over a
   different, secure channel — never in the same chat as the image.
2. **Use a fresh photo you took yourself**, never one from the internet, never one you
   have posted or sent, and never the same photo twice. Prefer a noisy camera photo
   (texture, foliage, crowds) over screenshots, graphics or skies.
3. **If the photo is a JPEG (most phone photos are), shrink it** to half size or less
   before hiding, or the change can be detectable.
4. **Keep messages short.** Watch the fill meter; under 0.1 % is the goal against a
   serious analyst. Compress files yourself if you can.
5. **Send the result as a file / document**, not as a "photo", or the message will be
   destroyed. Check the survival matrix for your platform.
6. **Give the file a boring name** and delete the original cover afterwards if its
   existence matters.
7. **Do not rely on deniable mode** against someone who knows StegoVault until the
   format issue SR-1 is fixed. If you use it, make the decoy believable and about the
   same length as the real message.
8. **Be careful with the clipboard.** Prefer drag-and-drop; clear the clipboard after
   copying a revealed message.
9. **Close the tab when done.** Strings can linger in memory.
10. **For high-stakes use**, run a version you verified: check the release
    `SHA256SUMS.txt` / attestation and use the unpacked extension or the CLI instead of
    the live website, in a browser profile without other extensions.
11. **Treat revealed files like email attachments** from that sender.
12. **Remember what StegoVault cannot do**: protect you on a compromised device, hide
    that the app is installed, or stop someone who already has the password.

## 8. Reporting

Found a weakness? See [SECURITY.md](../SECURITY.md).
