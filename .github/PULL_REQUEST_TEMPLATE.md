## What and why

<!-- One or two sentences. Link the issue. -->

## How it was tested

<!-- Commands run, new tests, screenshots for UI changes. -->

## Checklist

- [ ] Tests added or updated (both languages if format / crypto / payload code changed)
- [ ] `npm run lint`, `npm run typecheck`, `npm test`, `pytest python` pass locally
- [ ] Vectors regenerate with no diff (`python python/tools/gen_vectors.py && git diff --exit-code vectors/`)
- [ ] docs/FORMAT.md / docs/API.md unchanged, **or** the change is explained here and both implementations follow it
- [ ] No new network access, telemetry, remote code, `eval`, or inline script
- [ ] No new dependency, **or** it is justified here and pinned in the lockfile
- [ ] User-visible behaviour is keyboard accessible; copy is plain (no hype)
- [ ] CHANGELOG.md updated if users will notice
