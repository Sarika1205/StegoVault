# StegoVault container format v2 — byte-level specification

Status: **normative**. The TypeScript core (`packages/core`) and the Python package
(`python/stegovault`) MUST both implement exactly this document. Shared test vectors
in `vectors/v2/` prove that they do. When this document and an implementation
disagree, the implementation is wrong.

Key words MUST, MUST NOT, SHOULD and MAY are used as in RFC 2119.

---

Revision: **2** (2026-12-19) — two lanes always, chaff, padding.

## 1. Design goals

1. **No plaintext structure in the image.** Without the password, every bit StegoVault
   writes is indistinguishable from random noise. There is no magic number, length
   field, version byte, or KDF parameter in the clear. (The version byte and magic
   exist but are *encrypted and authenticated*.)
2. **One expensive KDF per password guess.** There is no cheaper oracle for brute force.
3. **Deterministic given the salt.** Encoding is a pure function of
   `(cover, password, salt, payload bytes)`, so implementations can be compared
   bit-for-bit.
4. **Portable.** Only primitives available in both WebCrypto/@noble and the Python
   standard library + `cryptography`: SHA-256, HKDF-SHA256, scrypt, AES-256-CTR,
   AES-256-GCM.
5. **Deniability.** Every image has exactly two lanes (disjoint pixel sets), both
   written, both padded to the same length. Each password reveals only its own lane. A
   single-message image fills the other lane with *chaff* (random data under a
   discarded random key), so a coercer who obtains one password cannot tell whether
   the other lane holds a second message. (Revision 2: see SECURITY_REVIEW.md SR-1/SR-2.)

## 2. Notation

- `u16be(x)`, `u32be(x)`: big-endian unsigned integers.
- `||`: byte concatenation. `"text"`: ASCII bytes, no terminator.
- `byte(n)`: a single byte with value `n`.
- Bits of a byte string are taken **most-significant bit first**: bit `t` of string
  `B` is `(B[t >> 3] >> (7 - (t & 7))) & 1`.

## 3. Image model

The image is an 8-bit RGBA raster of width `W` and height `H`, stored row-major,
4 bytes per pixel (`R, G, B, A`). Pixel index `p = y·W + x`.

- **Carrier slots.** Only R, G and B carry data. Slot `s ∈ [0, 3·W·H)` refers to
  pixel `p = floor(s / 3)`, channel `c = s mod 3`, i.e. byte offset `4p + c` of
  the RGBA buffer. Alpha is never modified.
- **Limits.** Decoders and encoders MUST reject images with `W < 16`, `H < 16`, or
  `W·H > 50 000 000` (50 MP) before allocating per-slot state.
- **Input.** Grey, palette and 16-bit images are converted to 8-bit RGBA before
  embedding. Images with an embedded ICC/gamma MUST be read *without* colour
  management (raw sample values).
- **Output.** Stego images are written as PNG (8-bit RGBA, or RGB when every alpha
  is 255). Encoders SHOULD drop all ancillary chunks (tEXt, eXIf, iCCP, gAMA …).
  Lossless WebP and BMP are acceptable *inputs* for extraction.

## 4. Primitives

### 4.1 Keystream PRNG `PRNG(k)`

`k` is a 32-byte key. The PRNG output is the AES-256-CTR keystream under `k`, with
the initial 16-byte counter block all zero, incremented as a 128-bit big-endian
integer per block (i.e. AES-256-CTR encryption of an endless run of zero bytes).

The stream is consumed sequentially in two ways, never mixed for one key:

- `next_u32()`: the next 4 bytes as `u32be`.
- `bit(t)`: bit `t` of the keystream (MSB-first, §2).

### 4.2 Unbiased bounded integer `rand_below(n)`, `1 ≤ n ≤ 2^32`

```
lim = 2^32 − (2^32 mod n)
repeat: r = next_u32()  until r < lim
return r mod n
```

### 4.3 Partial Fisher–Yates `PFY(k, N)`

Produces a prefix-stable pseudo-random ordering of `[0, N)`:

```
a[i] = i for all i in [0, N)          # virtual; implementations may be sparse
for i = 0, 1, 2, … :
    j = i + rand_below(N − i)          # rand_below draws from PRNG(k)
    swap(a[i], a[j])
    emit a[i]
```

The sequence is consumed lazily: emitting the first 256 elements and then
continuing produces the same sequence as emitting them all at once. Implementations
MAY use a hash map for `a` while few elements are consumed and a dense array
otherwise; the output MUST be identical.

### 4.4 Key derivation

```
P      = UTF-8( NFC(password) )            # 1 ≤ len(P) ≤ 1024, else reject
master = scrypt(P, salt, N = 2^17, r = 8, p = 1, dkLen = 32)
K(info)= HKDF-SHA256(IKM = master, salt = (none: 32 zero bytes), info, L = 32)

k_enc[L]  = K("StegoVault/v2/enc/"  || byte(L))
k_perm[L] = K("StegoVault/v2/perm/" || byte(L))
k_pm[L]   = K("StegoVault/v2/pm/"   || byte(L))
```

scrypt needs 128 MiB. Python: `hashlib.scrypt(..., maxmem=256 MiB)`. Implementations
MUST wipe `master` and derived keys from memory after use where the language allows
(zero the typed array / `bytearray`).

The parameters are fixed for format v2 (not stored in the image) so that no
recognisable parameter field exists. Argon2id is reserved for a future version: it is
not in the Python standard library and has no audited pure-JS implementation fast
enough for the browser, and v2 values bit-identical results across both runtimes.

## 5. Layout

### 5.1 Public salt

```
k_pub     = SHA-256("StegoVault/v2/public"    || u32be(W) || u32be(H))
k_pub_pm  = SHA-256("StegoVault/v2/public-pm" || u32be(W) || u32be(H))
S_pub     = first 128 elements of PFY(k_pub, 3·W·H)       # global slots
```

The 16-byte random `salt` is written to slots `S_pub`: bit `i` of `salt` goes to slot
`S_pub[i]`, using LSB matching (§6) with direction bits from `PRNG(k_pub_pm)`.

The salt is random, so these 128 LSBs look like any other LSBs. Anyone can read the
salt; that is by design (it is a salt, not a secret).

### 5.2 Lanes

| Lane `L` | Pixels | `N_L` (slots) | Slot `n` → global slot |
|---|---|---|---|
| 1 | even `p` | `3·ceil(W·H / 2)` | `3·(2·floor(n/3)) + (n mod 3)` |
| 2 | odd `p` | `3·floor(W·H / 2)` | `3·(2·floor(n/3) + 1) + (n mod 3)` |

Lane 0 does not exist in v2 (the value is reserved; decoders MUST NOT try it).

Every image writes **both** lanes:

- **Single message:** the message goes in a uniformly random lane; the other lane
  receives **chaff**: the full §5.3–§6 procedure run with `master` replaced by 32
  fresh CSPRNG bytes (immediately discarded, never derived from a password) and a
  payload of CSPRNG bytes whose length equals the real padded payload length (§5.5).
  The chaff lane's header/body are therefore AES-GCM output under an unknown key —
  indistinguishable from a real lane without its key.
- **Deniable:** message A in lane 1, message B in lane 2, under different passwords;
  the encoder picks at random which message (real or decoy) goes in lane 1. Both
  payloads are padded to the same length (§5.5).

The salt (§5.1) is shared by both lanes. The two passwords MUST differ after
normalisation: compare `UTF-8(NFC(password))` bytes, not raw strings.

### 5.3 Embedding order

`order_L` is `PFY(k_perm[L], N_L)` mapped to global slots, **skipping** any global
slot that is in `S_pub`. A skipped draw is not emitted; the next draw is taken.

### 5.4 Stream

The bit stream written along `order_L` is:

```
stream = HDR_CT (32 bytes) || BODY_CT (body_len bytes)
```

Header plaintext, 16 bytes:

| Offset | Size | Value |
|---|---|---|
| 0 | 2 | `"SV"` (0x53 0x56) |
| 2 | 1 | version `0x02` |
| 3 | 1 | lane `L` |
| 4 | 1 | mode `0x01` (stealth, LSB matching) |
| 5 | 3 | zero |
| 8 | 4 | `body_len` = `u32be(len(payload) + 16)` |
| 12 | 4 | zero |

```
HDR_CT  = AES-256-GCM(k_enc[L], nonce = 00×11 || 01, aad = "SV2H" || salt,           pt = header)
BODY_CT = AES-256-GCM(k_enc[L], nonce = 00×11 || 02, aad = "SV2B" || salt || header, pt = payload)
```

Both are `ciphertext || 16-byte tag`. Fixed nonces are safe because `k_enc[L]` is
unique per (password, salt, lane) and the salt is fresh random per encode. An encoder
MUST refuse a deniable image whose two passwords are equal.

### 5.5 Payload

The `payload` (body plaintext):

| Offset | Size | Field |
|---|---|---|
| 0 | 1 | kind: `0x01` text, `0x02` file |
| 1 | 1 | flags: bit 0 = DATA is deflate-raw (RFC 1951); other bits zero |
| 2 | 4 | `u32be` original (uncompressed) DATA length, ≤ 64 MiB |
| 6 | 4 | `u32be` stored DATA length (bytes of DATA as stored, after optional compression) |
| 10 | … | if kind = file: `u16be(name_len)` ≤ 255, name (UTF-8), `u16be(mime_len)` ≤ 127, mime (ASCII) |
| … | stored | DATA |
| … | … | PADDING: zero bytes to the end of the payload |

Text DATA is UTF-8 (not normalised). Encoders SHOULD compress when that makes the
payload smaller ("auto"). Decoders MUST inflate with an output cap equal to the
declared length and reject if the inflated length differs (decompression-bomb
guard). Decoders MUST reject non-zero padding.

**Padding.** Let `u` be the unpadded payload length (header fields + metadata + DATA).
The padded length is `pad(u) = max(256, ceil(u / 256) · 256)`, capped at the lane
capacity (§7) — if `pad(u)` exceeds capacity but `u` fits, pad to exactly capacity.
In deniable mode both payloads are padded to `max(pad(u_A), pad(u_B))` (same cap
rule using the smaller lane's capacity). Chaff uses the real message's padded length.

**Untrusted metadata.** `name` and `mime` are chosen by the sender. Consumers MUST
reduce `name` to a single safe path component (strip directories, control and bidi
characters, Windows-reserved names) and MUST NOT render a file payload inline:
offer it as an `application/octet-stream` download only. Text payloads are displayed
as text (never as HTML).

## 6. LSB matching (the write operation)

To write bit `b` (the `t`-th bit written along an order) into byte value `v`:

```
if (v & 1) == b: unchanged
elif v == 0:     v = 1
elif v == 255:   v = 254
else:            v = v + 1 if dbit(t) == 1 else v − 1
```

`dbit(t)` is `bit(t)` of `PRNG(k_pm[L])` for the message stream, and of
`PRNG(k_pub_pm)` for the salt. Bits are indexed by their position `t` in the
stream being written (header bit 0 is `t = 0`), whether or not the value changes.

LSB matching (±1) rather than LSB replacement removes the pairs-of-values artefact
that chi-square and RS steganalysis detect.

## 7. Capacity

```
capacity_bytes(L) = floor((N_L − 128) / 8) − 48
```

Both lanes are always written, so the capacity offered for a message is
`capacity_bytes(2)` (the smaller lane) whether or not a decoy is used.

(32 bytes header, 16 bytes body tag; the 128 worst-case salt slots are subtracted.)
`len(payload)` MUST NOT exceed this.

## 8. Decoding

```
1. Validate W, H (§3). Read salt from S_pub.
2. master = scrypt(...). For L in (1, 2):
     read 256 bits along order_L → HDR_CT; try AES-GCM open.
     On failure, try the next lane.
     Verify magic, version = 2, lane = L, mode = 1, zero fields, and
     body_len ≤ capacity_bytes(L) + 16. On failure, next lane.
     Continue order_L for 8·body_len bits → BODY_CT; open; parse payload (§5.5).
3. If no lane opens: fail with one generic error
   ("no message for this password"). Do not reveal which step failed.
4. Wipe keys.
```

Decoding never needs more than one scrypt evaluation per password.

**Memory bound.** Implementations SHOULD keep PFY state sparse until the number of
draws exceeds `N_L / 8`, and MUST check `body_len` against capacity before
allocating for the body. Browser builds MAY apply a lower pixel limit (25 MP).

**Salt generation.** The salt MUST come from a CSPRNG for every encode and MUST NOT
be cached or reused. A fixed-salt input exists only for test vectors; in the APIs it
is named `unsafeFixedSaltForTests` and MUST NOT be reachable from any UI, CLI flag,
URL, worker message or extension message.

## 9. Robust watermark mode

The robust watermark is a separate format with its own normative specification,
[WATERMARK.md](WATERMARK.md). It shares only primitives with this document: the
AES-256-CTR keystream (§4.1) and the partial Fisher–Yates shuffle (§4.3). Nothing in
§3–§8 applies to it, and a stealth decoder never looks for it.

In summary, for orientation only (WATERMARK.md is authoritative):

- **Format id.** Keyed streams are derived under the domain string
  `"StegoVault watermark v1"`; there is no header or magic in the image.
- **Keying.** The key string is NFC-normalised and hashed with SHA-256 (no slow KDF,
  because the mark is keyed, not encrypted). The hash selects a permutation of carrier
  coefficients and a ±1 chip sequence.
- **Payload and ECC.** A 1–8 byte ID plus a CRC-16, protected by a rate-1/3, K = 7
  convolutional code and decoded by soft-decision Viterbi, spread over mid-frequency
  DCT coefficients of a fixed 256 × 256 luma grid.

The stealth format (§3–§8) does **not** survive lossy recompression, resizing or
screenshots. The watermark survives typical JPEG/WebP re-encoding and proportional
resizing, but carries no secret and does not survive cropping or rotation
(WATERMARK.md §8, §10). For platform-by-platform results see
[SURVIVAL_MATRIX.md](SURVIVAL_MATRIX.md).

## 10. Reserved

Intentionally empty, so that section numbers in other documents stay valid.

## 11. Test vectors

`vectors/v2/vectors.json` holds deterministic cases. Covers are synthetic, defined
by formula so no binary is needed:

```
cover "grad-v1" (W, H): for each pixel (x, y), channel c in {0,1,2}:
    value = (x·7 + y·13 + c·31 + ((x·y) mod 17)·5) mod 256 ;  alpha = 255
```

Each vector records the inputs (`width`, `height`, `cover`, `password`, `salt`,
`payload` hex (exact padded container bytes), lane / decoy; for single-message
vectors also the chaff `master` and chaff payload hex so the chaff lane is
reproducible) and intermediate values (`master`, `k_enc`, first slots
of `S_pub` and `order`, `HDR_CT`) plus the SHA-256 of the resulting RGBA buffer, so a
mismatch can be located to the exact stage. Negative vectors (wrong password,
tampered bit) MUST fail with the generic error.
