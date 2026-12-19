# Security policy

StegoVault is a security tool, so reports are welcome and taken seriously.

## Supported versions

| Version | Supported |
|---|---|
| 2.x (format v2: website, extension, `stegovault` Python package) | Yes |
| < 2.0 (the original `hide_text.py` / `show_text.py` scripts, XOR + sequential LSB) | **No.** They provide no real confidentiality. Do not use them. |

Fixes are released for the latest 2.x minor version only.

## Reporting a vulnerability

Please **do not open a public issue** for a vulnerability.

Use GitHub's private vulnerability reporting: open the repository's **Security** tab
and choose **Report a vulnerability**. Include:

- the affected surface (website, extension, Python package) and version or commit;
- steps to reproduce, or a proof-of-concept image / script;
- what an attacker gains (see the adversaries in
  [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md#31-adversaries)).

What to expect: an acknowledgement within 7 days, an initial assessment within
14 days, and a fix or mitigation plan for confirmed issues within 90 days. You will be
credited in the advisory and CHANGELOG unless you prefer not to be. This is a
volunteer project; there is no bug bounty.

## In scope

- Anything that breaks the properties in the threat model: reading a message without
  the password, a cheaper-than-scrypt password test, distinguishing images with and
  without a message *by a method not already listed as a known limitation*, breaking
  lane separation in deniable mode, nonce or key reuse.
- Deviations of either implementation from [docs/FORMAT.md](docs/FORMAT.md).
- Code execution, XSS or CSP bypass in the website or extension; extension permission
  abuse; anything that sends data off the device.
- Crashes or unbounded memory use from crafted images or payloads that bypass the
  documented limits.
- Supply-chain issues in the build or release pipeline (`.github/workflows`).

## Known limitations (not vulnerabilities)

These are documented in [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md) and
[docs/SECURITY_REVIEW.md](docs/SECURITY_REVIEW.md): detection by modern
steganalysis at moderate fill, cover reuse, weak passwords, deniable-mode limits
(SR-1, SR-2), no sender authentication, loss of the message after lossy
recompression, and anything requiring a compromised device or browser. Reports that
meaningfully *quantify* or *improve* these are still very welcome as normal issues.

## Verifying releases

Each GitHub release includes `SHA256SUMS.txt` and build-provenance attestations:

```sh
sha256sum -c SHA256SUMS.txt
gh attestation verify stegovault-extension-chrome-v2.0.0.zip --repo Sarika1205/hide-text-in-image-steganography-lsb-xor
```
