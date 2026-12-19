# Security review of format v2 (docs/FORMAT.md)

Reviewed: docs/FORMAT.md as of commit `1d5b6e1` ("M1: monorepo skeleton, format v2
spec, API contract"). This is a design review of the specification, not an audit of
the implementations. It was written by the project, not by an independent third
party; treat it as a checklist that an external reviewer should repeat.

Result legend: **PASS** (property holds as specified), **FINDING** (a weakness with a
proposed fix), **NOTE** (acceptable, but worth knowing; usually documented in
[THREAT_MODEL.md](THREAT_MODEL.md)).

## Summary

| ID | Severity | Title | Status |
|---|---|---|---|
| SR-1 | High | A deniable image identifies itself as deniable as soon as one password is surrendered | Open; spec change proposed |
| SR-2 | Medium | Message lengths are not hidden; lane fills of a deniable image are asymmetric | Open; spec change proposed |
| SR-3 | Medium | Caller-supplied salt makes AES-GCM nonce reuse one API misuse away | Open; spec wording proposed |
| SR-4 | Low | "Passwords must differ" check is bypassable if compared before NFC | Open; spec wording proposed |
| SR-5 | Low | File name and MIME type in file payloads are attacker-controlled and the spec does not say so | Open; spec wording proposed |
| SR-6 | Low | Peak decoder memory on maximum-size images is not bounded by the spec | Open; spec wording proposed |
| SR-7 | Low | No sender authentication: anyone who knows the password can forge messages | By design; documented |
| N-1 … N-6 | Note | See §3 | Documented |

Everything in §1 passes. SR-1 and SR-2 change the bytes an encoder writes, so they
should be settled **before** v2.0.0 is tagged and the test vectors are frozen; once
images exist in the wild, fixing them needs format v3.

---

## 1. Checklist

### 1.1 AEAD use — PASS

- AES-256-GCM, 96-bit nonces, full 128-bit tags (§5.4). No truncated tags.
- Header and body are separate AEAD messages under the same key with distinct nonces
  (`…01`, `…02`). Each nonce is used exactly once per key.
- The decoder opens the header before reading the body and treats every failure
  (tag, magic, version, lane, mode, zero fields, length bound, payload parse,
  inflate) with one generic error (§8.3). There is no padding oracle (GCM has no
  padding) and no distinguishable "wrong password" vs "corrupt" error.
- Release of unverified plaintext: none is specified. Implementations MUST NOT parse
  the payload before `open` returns successfully (both WebCrypto and `cryptography`
  only return plaintext after the tag check, so this holds by construction).

### 1.2 Nonce uniqueness argument — PASS (with SR-3)

`k_enc[L] = HKDF(scrypt(P, salt), "…/enc/" || L)`. For a fixed key, only two nonces
are ever used, and they differ. A key repeats only if `(P, salt, L)` repeats. With a
fresh 128-bit random salt per encode, the probability that two encodes under the same
password share a salt after `q` encodes is about `q² / 2^129` — negligible.

The argument depends entirely on the salt being fresh; see SR-3.

### 1.3 Key separation via HKDF info — PASS

The info strings `"StegoVault/v2/enc/" || L`, `"…/perm/" || L`, `"…/pm/" || L` are
prefix-free (distinct ASCII prefixes ending in `/`, followed by exactly one lane
byte). HKDF-Expand with distinct info gives independent keys. The lane is also in
the info, so even if both passwords of a deniable image were equal (which the
encoder refuses), the two lanes would still use different keys, so no (key, nonce)
pair would repeat. Public keys (`k_pub`, `k_pub_pm`) are SHA-256 of distinct,
domain-separated strings and are never used for secrets.

HKDF salt "none" (32 zero bytes) is the RFC 5869 default and is fine because the IKM
(`master`) is already a uniform scrypt output.

### 1.4 AAD binding — PASS

- Header AAD = `"SV2H" || salt`; body AAD = `"SV2B" || salt || header`.
- The body is bound to the exact header (and so to `body_len`, `lane`, `mode`,
  `version`), and both are bound to the salt. Distinct `"SV2H"` / `"SV2B"` labels
  prevent swapping header and body ciphertexts (they also use different nonces).
- Cross-lane splicing (moving lane 1's ciphertext into lane 2) fails because the keys
  differ.
- `W`, `H` are not in the AAD. That is acceptable: a different size changes `S_pub`
  and every `order_L`, so a resized or cropped image simply fails to decode.

### 1.5 No cheaper oracle; one KDF per guess — PASS

To test a password guess an attacker must compute `scrypt(P, salt)` (salt is public,
§5.1), then HKDF, then try up to three header tags. Nothing in the image can be
checked without `master`: there is no magic number, no version byte and no length in
the clear, and the 128 salt bits are random. Deriving `k_perm`, `k_pm` and `k_enc` from
one `master` keeps the cost at exactly one scrypt per guess for both legitimate
decoding (all three lanes) and brute force — the attacker gains nothing by trying
lanes separately.

### 1.6 Salt handling — PASS

16 random bytes per encode, stored at 128 slots whose positions depend only on
`(W, H)`. Public by design: a salt only has to be unique, not secret. Because the
salt bits are uniformly random and are written with LSB matching, the 128 LSBs look
like the LSBs of a noisy cover. (In a flat or synthetic cover they may not; see N-3.)

The salt is an input to scrypt **and** in the AAD. The AAD copy is redundant but
harmless.

### 1.7 PRNG and partial Fisher–Yates — PASS

- AES-256-CTR from a zero counter under a 32-byte key is a standard PRF-based
  keystream; the number of blocks used (≤ 150 M draws for the largest image, plus
  rejections) is far below any distinguishing bound.
- `rand_below(n)` uses exact rejection sampling: `lim = 2^32 − (2^32 mod n)` is the
  largest multiple of `n` not exceeding `2^32`, so `r mod n` is exactly uniform given
  a uniform `r < lim`. **No modulo bias.** The rejection probability is below
  `n / 2^32 ≤ 150·10^6 / 2^32 ≈ 3.5 %` per draw at the very largest image.
- Implementation hazard (not a spec flaw): `2^32` does not fit in a 32-bit integer.
  Use 64-bit / `Number` arithmetic or the equivalent `lim = 2^32 − ((2^32 − n) mod n)`
  carefully. Since `N ≤ 1.5·10^8 < 2^32`, `n = 2^32` never occurs; an implementation
  may assert `n < 2^32`.
- The number of PRNG draws (rejections) depends on the secret key, so the running
  time varies slightly with the key. This leaks nothing useful: the attacker learns at
  most "how many rejections happened" from a local timing measurement, which carries
  no information about the password that an offline guess would not.
- Partial Fisher–Yates with a uniform `rand_below` yields a uniform random
  permutation prefix. Prefix stability (§4.3) holds because each step depends only
  on earlier steps.
- Skipping `S_pub` slots (§5.3) removes 128 fixed positions from the order without
  biasing the rest: the remaining sequence is a uniform random ordering of the
  remaining slots.

### 1.8 LSB-matching direction from the keystream — PASS

- `dbit(t)` comes from `PRNG(k_pm[L])`, a key independent of `k_perm[L]` and `k_enc[L]`
  (HKDF separation). Indexing by stream position `t`, whether or not the value
  changes, means the direction bits are not correlated with the message bits or with
  which slots needed a change.
- To an observer without the key, the ±1 choice is uniform and independent of the
  cover, which is what textbook LSB matching requires.
- Deterministic boundary handling (`0 → 1`, `255 → 254`) is standard and leaks only
  what LSB matching always leaks in saturated regions (see N-3).
- Note: LSB matching defeats the classical pairs-of-values detectors (chi-square, RS,
  sample pairs). It does **not** defeat modern feature-based or deep-learning
  detectors; that is a property of non-adaptive ±1 embedding, not of this spec. See
  THREAT_MODEL.md §5.1.

### 1.9 Capacity and bounds — PASS

`8·(48 + payload) ≤ N_L − 128` follows from §7, so the stream always fits after the
worst-case loss of all 128 salt slots in the lane. The decoder bound
`body_len ≤ capacity_bytes(L) + 16` prevents reading past the order. Decompression is
capped at the declared length (≤ 64 MiB) and an exact-length check rejects bombs.

### 1.10 Password handling — PASS (with SR-4)

NFC normalisation before UTF-8 avoids "same password, different bytes" failures
across platforms (e.g. macOS input methods producing decomposed accents). Length
1–1024 bytes after normalisation bounds scrypt input.

### 1.11 scrypt parameters — PASS (NOTE N-5)

`N = 2^17, r = 8, p = 1` = 128 MiB, the common "interactive, high" setting. It is
fixed for the format, which keeps the image free of a parameter field. Cost estimate
for attackers: THREAT_MODEL.md §5.3.

---

## 2. Findings

### SR-1 (High) — A deniable image identifies itself as deniable as soon as one password is surrendered

**Where:** §5.2 (lanes), §5.4 (header byte `lane`), §8 (decoder tries lanes 0, 1, 2).

**Problem.** A single-message image uses lane 0; a deniable image uses lanes 1 and 2
and never lane 0. When a coercer obtains *any* password and decodes, the decoder (and
the decrypted header) tells them which lane the message came from. The format is
public (Kerckhoffs), so:

- lane 0 ⇒ "this image holds exactly one message; you have it";
- lane 1 or 2 ⇒ "this image was made in deniable mode, so there is very probably a
  second message in the other lane".

The decoy therefore does the opposite of its job: surrendering it proves a hidden
second message exists. The random choice of which message goes in lane 1 (§5.2) does
not help, because the giveaway is "lane ≠ 0", not "lane = 1". Deniability as
described in §1.5 ("each password reveals only its own") holds for *content*, not for
*existence*, which is the property a coercion scenario needs.

**Proposed fix (format change, before v2.0.0):**

1. Remove lane 0 from the encoder. **Every** image is written as two lanes.
2. Single-message mode fills the other lane with **chaff**: a stream produced by the
   exact same code path as a real lane, under a key derived from 32 fresh random bytes
   that are immediately discarded (e.g. `master_chaff = CSPRNG(32)`, then
   `k_enc/k_perm/k_pm` via the same HKDF labels). The chaff payload is random bytes
   whose length is drawn as in SR-2. Without the chaff key, a chaff lane is
   indistinguishable from a real lane (AES-GCM ciphertext is pseudorandom; order and
   directions are keyed the same way).
3. Decoders try lanes 1 and 2 (lane 0 MAY still be accepted on decode during the
   development period, but no released encoder may produce it).
4. Update §7 capacity: every message gets the capacity of one lane (about half the
   image). The app's capacity meter must show the per-lane figure.

Cost: maximum message size halves, and a single-message image now modifies about
twice as many values (the chaff lane is embedded too), which makes it somewhat more
detectable by steganalysis. That is the honest price of deniability. If the project
prefers to keep lane 0 for maximum stealth, the UI must label lane-0 output
"not deniable" and the threat model must say that deniable mode is detectable as
such by anyone holding one password — the current wording in FORMAT.md §1.5 would
then be wrong.

### SR-2 (Medium) — Message lengths are not hidden; deniable lanes have asymmetric fill

**Where:** §5.4 (`body_len`), §5.5 (no padding), §5.2.

**Problem.** The number of modified values is proportional to the stream length
(about `4·(48 + len(payload))` changes for `8·(48 + len)` bits). Quantitative
steganalysis (e.g. WS or structural estimators, or a trained regressor) estimates the
embedding rate of each lane separately — the lanes are simply even and odd pixels.
In a deniable image the coercer knows the decoy's exact length after decoding it and
can compare it with the estimated modification rate of the other lane. A 40-byte
decoy next to a lane that looks 20 kB full is suspicious; two lanes of similar
estimated fill are not. Compression (§5.5 "auto") also makes the length depend on
content, although no attacker-controlled data is mixed in, so CRIME-style attacks do
not apply.

There is currently no way to pad: the payload parser reads DATA "to the end" and
checks the declared length, so trailing padding would be rejected.

**Proposed fix (format change, before v2.0.0):**

1. Define payload flag bit 1 = **padded**. When set:
   - for `flags.bit0 = 0` (raw), DATA is exactly the declared length and is followed
     by zero bytes to the end of the payload;
   - for `flags.bit0 = 1` (deflate-raw), the deflate stream is self-terminating and
     the bytes after its end MUST be zero.
   Decoders MUST check that padding bytes are zero (keeps the plaintext canonical).
2. Encoders SHOULD pad every lane in an image to the **same** stream length:
   `len = bucket(max(len_real, len_decoy))`, where `bucket` rounds up to the next
   value in a coarse geometric series (e.g. powers of 2 from 256 bytes, or ×1.25 steps),
   capped at the lane capacity. In single-message mode the chaff lane (SR-1) uses the
   same padded length.
3. Document that padding hides the exact length and equalises lanes; it does not hide
   the overall fill, which a steganalyst can still estimate.

### SR-3 (Medium) — Caller-supplied salt makes AES-GCM nonce reuse one misuse away

**Where:** §1.3 ("Deterministic given the salt"), §5.4 ("fixed nonces are safe because
… the salt is fresh random per encode"); docs/API.md exposes `salt?: Uint8Array
// TESTS ONLY` and the Python `embed(..., salt=None)`.

**Problem.** The fixed-nonce design is only safe if `(password, salt)` never repeats
with a different payload. If the same salt is passed twice with the same password and
two different payloads (a UI that "re-hides" with a cached salt, a CLI `--salt`
flag, a test helper reused in app code), both encryptions use the same key and nonce:
the XOR of the two plaintexts leaks, and GCM's authentication key `H` can be
recovered, allowing forgeries under that key. Nothing in the spec stops this; it relies
on a comment.

**Proposed fix (wording, no byte change):** add to §5.4:

> The salt MUST be generated by a cryptographically secure RNG for every encode
> (WebCrypto `getRandomValues`, Python `secrets.token_bytes`). An API MAY accept an
> explicit salt only for test-vector generation; such a parameter MUST NOT be reachable
> from any user interface, CLI flag, URL parameter, message to the worker, or extension
> message, and SHOULD be named so its danger is obvious (e.g. `unsafeFixedSaltForTests`).
> An encoder MUST NOT cache or reuse a salt between encodes.

Implementation check for the web app: the worker message schema must not carry a
`salt` field.

### SR-4 (Low) — "Passwords must differ" check bypassable if compared before NFC

**Where:** §5.4 "An encoder MUST refuse a deniable image whose two passwords are equal."

**Problem.** Keys are derived from `NFC(password)`. Two strings that differ only in
Unicode composition (`"é"` U+00E9 vs `"e"` + U+0301) are unequal as JS/Python strings
but derive the same `master`. A naive `a === b` check passes, and the same password
then opens both lanes (the decoder tries both), so the "decoy" reveals the real
message too. Keys still differ per lane (lane in HKDF info), so this is not a nonce
reuse — the impact is loss of deniability.

**Proposed fix (wording):** "Equality is tested on `UTF-8(NFC(password))` bytes." The
UI should also refuse decoy passwords that are trivially related to the real one
(case-only difference, real password as a prefix), since a coercer will try those.

### SR-5 (Low) — File name and MIME type are attacker-controlled

**Where:** §5.5 (kind = file: `name`, `mime`).

**Problem.** Anyone who knows the password (including a malicious sender) chooses
`name` and `mime`. The spec does not say they are untrusted. Realistic failures:

- Python CLI writes `../../.bashrc` or `C:\Users\…\Startup\x.bat` (path traversal),
  or a Windows reserved name (`CON`, `NUL`), or a name with control / bidi characters
  that disguises its extension (`invoice\u202Etxt.exe`).
- The web app creates `new Blob([bytes], { type: mime })` with `mime = "text/html"`
  or `image/svg+xml` and opens it: a `blob:` URL is **same-origin** with the app, so
  script in the payload runs with the app's origin (it can register a service worker
  and read every future password typed into the app). CSP blocks inline script in the
  app's own document, but the blob document is a new document; do not rely on that.

**Proposed fix (wording):** add to §5.5: "`name` and `mime` are untrusted metadata.
Decoders MUST reduce `name` to a single path component (strip directories, `..`,
control and bidi-override characters, Windows reserved names; fall back to
`message.bin`). Applications MUST NOT render or navigate to a file payload; they MUST
offer it only as a download (`download` attribute / `Content-Disposition:
attachment`) with type `application/octet-stream`." Text payloads must be inserted
with `textContent`, never `innerHTML`.

### SR-6 (Low) — Peak decoder memory on maximum-size images is not bounded

**Where:** §3 (limit 50 MP), §4.3 (dense array allowed), §8.

**Problem.** At 50 MP an RGBA buffer is 200 MB. `N_0 = 150 M` slots; a dense
`Uint32Array` for PFY is 600 MB more. A crafted image (by someone with the password,
e.g. a malicious sender) can declare `body_len` near capacity (~18 MB), forcing ~150 M
draws and the dense array. That is a denial of service against a browser tab or a
phone, not a confidentiality issue; the 64 MiB inflate cap is fine. Before the header
opens, only 256 draws per lane are needed, so an attacker *without* the password
cannot trigger this.

**Proposed fix (wording):** "Implementations SHOULD keep the PFY state sparse (hash
map) until the number of draws exceeds `N/8`, and MUST validate `body_len` (§8) before
allocating any state proportional to it. Browser builds MAY apply a lower pixel limit
(recommended 25 MP) and MUST reject the file before decoding pixels if the container
header (PNG IHDR, WebP VP8X/VP8L, BMP header) declares more." The image-level limit
must be checked from the container header, before inflating IDAT — that is the
decompression-bomb guard for the *image*, separate from the payload's.

### SR-7 (Low, by design) — No sender authentication

The password is a shared symmetric secret. Anyone who knows it can create a valid
image with any content, and a recipient cannot tell who made it. GCM gives integrity
only against people who do **not** know the password. This is also what gives the
sender plausible deniability of authorship. It must be stated in the threat model
(it is: THREAT_MODEL.md §4, "Spoofing").

---

## 3. Notes (no change required)

- **N-1 Fixed salt positions.** `S_pub` depends only on `(W, H)`. If an adversary has
  two stego images made from the same cover, the 128 `S_pub` slots are among the
  differing positions in both — a StegoVault fingerprint. This is a special case of
  cover reuse, which is already fatal (THREAT_MODEL.md §5.2).
- **N-2 AES-GCM is not key-committing.** One could in principle craft a header that
  opens under two different keys. Exploiting that needs an online decryption oracle
  or a multi-recipient design; StegoVault decodes locally and lanes use disjoint
  pixels, so it is not exploitable here. Revisit if a future version adds recipients
  or a server.
- **N-3 Cover sensitivity.** The format cannot fix bad covers: flat or synthetic
  images (screenshots, graphics, saturated skies) and decompressed JPEGs expose ±1
  changes to simple tests (JPEG compatibility analysis is particularly strong).
  THREAT_MODEL.md §5.1 gives cover guidance; the app should warn when the input was a
  JPEG.
- **N-4 Timing of decode failures.** A correct password with a damaged body fails
  later than a wrong password (it reads and decrypts the body). The message is the
  same generic error. The timing difference is visible only to the person running
  the decoder, who already holds the password; not a remote oracle.
- **N-5 scrypt access pattern.** scrypt's second loop makes password-dependent memory
  accesses; a co-resident attacker with cache-timing access could in principle
  shortcut guessing (the motivation for Argon2i/id). That attacker already controls
  the device for practical purposes (THREAT_MODEL.md §5.10). Argon2id is reserved for
  a future version.
- **N-6 Watermark + stealth on one image.** The robust watermark (§10, M4) changes
  pixel values. Applying it *after* stealth embedding destroys the stealth message.
  Apply the watermark first, then the stealth message; the stealth step slightly
  weakens the watermark. The watermark gives no confidentiality (THREAT_MODEL.md §5.13).

## 4. What a future external review should add

- Review of the implementations against this checklist (constant-time is delegated
  to WebCrypto / `cryptography` for the tag check; verify no custom MAC comparison
  exists).
- Fuzzing results for PNG parsing, header parsing and payload parsing in both
  languages (CI runs time-boxed fuzz loops; see `.github/workflows/ci.yml`).
- An empirical steganalysis study (SRM + ensemble classifier, and a CNN such as SRNet)
  at several fills, to replace the literature-based guidance with measured numbers.
