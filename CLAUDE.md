# StegoVault — notes for coding agents

- docs/FORMAT.md is normative. docs/API.md is the cross-package contract. Do not change either
  without saying so explicitly in your report.
- Local machine is Windows with Smart App Control: unsigned native binaries are blocked.
  Run vite/vitest with `NAPI_RS_FORCE_WASI=1` and, after any `npm install`, run
  `npm install --no-save --force @rolldown/binding-wasm32-wasi`. Never add that package to package.json.
- Python: use `.venv/Scripts/python` (Python 3.15). `hypothesis` is blocked locally (native DLL); use
  plain pytest + seeded random fuzz loops.
- No secrets, no telemetry, no remote origins at runtime. No `eval`/`new Function`.
- Design rules: dark hacker-terminal theme per docs/brand/BRAND.md, plain-English copy, English only; no purple/blue gradients, glassmorphism,
  emoji icons, generic card grids, stock illustrations, lorem ipsum, or hype copy.
- Small, meaningful commits. Never force-push. Commit trailer:
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`
