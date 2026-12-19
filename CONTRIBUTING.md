# Contributing to StegoVault

Thanks for helping. StegoVault is a small security tool; correctness and honesty
matter more than features.

## Before you start

- Read [docs/FORMAT.md](docs/FORMAT.md) (normative byte-level format) and
  [docs/API.md](docs/API.md) (the contract shared by the TypeScript core and the
  Python package). Changes to either need an issue first and must update both
  implementations and the test vectors in the same pull request.
- Security issues: follow [SECURITY.md](SECURITY.md), not the issue tracker.

## Development setup

Full instructions, including the Windows / Smart App Control workaround, are in
[docs/DEVELOPING.md](docs/DEVELOPING.md). In short:

```sh
nvm use                                    # Node 22, from .nvmrc
npm ci
python -m venv .venv
.venv/bin/pip install -e "python[dev]"     # Windows: .venv\Scripts\pip
```

## Checks (CI runs all of these; run them before pushing)

```sh
npm run lint && npm run typecheck
npm test                                   # Vitest (core, web, extension)
npm run test:interop                       # TypeScript against the shared vectors
npm run e2e                                # Playwright (web + extension)
ruff check python && pytest python         # Python
python python/tools/gen_vectors.py && git diff --exit-code vectors/
```

The last line must produce no diff: vectors are committed and must be reproducible.

## Tests are required

- Every bug fix comes with a test that fails without the fix.
- Every change to the format, crypto, image or payload code needs tests in **both**
  languages, and new or updated vectors in `vectors/v2/` if bytes change.
- Parsers (PNG, header, payload) get fuzz coverage: a seeded random loop in pytest
  (iteration count from `STEGOVAULT_FUZZ_ITERS`) or Vitest.
- UI changes need a Playwright test for the user-visible behaviour and must stay
  keyboard accessible and WCAG AA.

## Commits and pull requests

- Small, meaningful commits; imperative subject line under ~72 characters
  ("Reject PNGs whose IHDR exceeds 50 MP"), body explaining *why*.
- Prefix with the area when it helps: `core:`, `web:`, `extension:`, `python:`,
  `docs:`, `ci:`.
- One topic per pull request. Fill in the PR template, including the security
  checklist.
- Never commit secrets, real personal photos, or real passwords (test passwords in
  vectors are public by definition).
- Never force-push shared branches.

## Ground rules for code

- No network access at runtime, no telemetry, no remote scripts, no `eval` /
  `new Function`, no inline scripts (the CSP will block them anyway).
- New dependencies need a reason in the PR; prefer none. Pin them through the
  lockfiles.
- Wipe key material held in typed arrays / `bytearray` after use.
- Error messages from decoding never reveal *why* a password failed.
- Copy is plain and honest: no hype, and no claim we have not measured.

## License

By contributing you agree that your contributions are licensed under the
[MIT License](LICENSE).
