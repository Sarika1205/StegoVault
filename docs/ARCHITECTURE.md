# Architecture

StegoVault is one format implemented twice and used from three surfaces. The format is
defined in prose ([FORMAT.md](FORMAT.md), [WATERMARK.md](WATERMARK.md)); the two
implementations are kept honest by shared test vectors that CI checks on every push.

## Components

```mermaid
flowchart LR
    subgraph spec["Specification"]
        F["docs/FORMAT.md<br/>stealth format v2"]
        W["docs/WATERMARK.md<br/>robust watermark"]
        V[("vectors/v2<br/>+ watermark fixtures")]
    end

    subgraph ts["TypeScript"]
        CORE["packages/core<br/>@stegovault/core"]
        WW["apps/web<br/>Web Worker"]
        EW["apps/extension<br/>extension worker"]
        WUI["Web / PWA UI"]
        EUI["Extension pages"]
    end

    subgraph py["Python"]
        PY["python/stegovault<br/>reference + CLI"]
    end

    F --> CORE
    F --> PY
    W --> CORE
    W --> PY
    PY -- "gen_vectors.py writes" --> V
    V -- "npm run test:interop" --> CORE
    CORE --> WW --> WUI
    CORE --> EW --> EUI

    subgraph ci["CI (.github/workflows/ci.yml)"]
        C1["regenerate vectors with Python,<br/>diff against committed"]
        C2["TS core against vectors"]
        C3["pytest + vitest + Playwright e2e"]
    end
    V -.-> C1
    V -.-> C2
    CORE -.-> C3
    PY -.-> C3
```

- **packages/core** is the only TypeScript code that touches pixels, keys or ciphertext.
  The web app and the extension import it inside a worker; their UI threads only send
  and receive typed messages.
- **python/stegovault** was written from the specification, not ported from the
  TypeScript. It generates the vectors. CI fails if regenerating them changes a byte, or
  if the TypeScript core does not reproduce them exactly. The watermark has its own
  fixtures in both directions (WATERMARK.md §9).

## Data flow (hide, stealth mode)

```mermaid
sequenceDiagram
    participant U as UI thread
    participant K as Worker (core)
    U->>K: cover pixels (decoded RGBA), message, password
    K->>K: NFC → scrypt(N=2^17) → HKDF lane keys
    K->>K: pad + optionally deflate payload, AES-256-GCM
    K->>K: keyed scatter (PFY) + LSB matching into two lanes (message + chaff or decoy)
    K-->>U: PNG bytes, PSNR, fill
    U->>U: offer download (PNG only, no metadata)
```

Reveal is the reverse: the worker reads the public salt slots, derives keys, tries each
lane and returns the payload only if every GCM tag verifies. Any failure, including a
wrong password, is the same `NO_MESSAGE`.

## Trust boundaries

```mermaid
flowchart TB
    subgraph device["Your device (trusted)"]
        subgraph page["Page / extension origin, strict CSP"]
            UI["UI thread<br/>never holds keys after hand-off"]
            WK["Worker: core<br/>keys wiped after use"]
        end
        FS["Local files"]
    end
    NET["Network<br/>(no runtime requests)"]
    IMG["Images from the web<br/>(untrusted input)"]
    CH["Transport: chat apps, email, cloud<br/>(may recompress)"]

    FS --> UI
    IMG -- "parsed with size limits" --> WK
    UI <--> WK
    UI -- "stego PNG" --> CH
    UI -. "blocked by CSP" .-> NET
```

| Boundary | What crosses it | Controls |
|---|---|---|
| User ↔ UI | password, message, files | passwords never stored, never in URLs or logs |
| UI ↔ worker | pixels, payload, password | typed messages; unsafe test-only options are not reachable |
| Untrusted image → decoder | arbitrary bytes | pixel limits checked from the header before decode; payload lengths checked against capacity; deflate bomb guard; file names sanitised |
| Device ↔ network | nothing at runtime | no remote origins, no telemetry; CSP enforces it |
| Device ↔ transport | the stego image | out of our control: see [SURVIVAL_MATRIX.md](SURVIVAL_MATRIX.md) |

The full analysis, including what is not protected, is in
[THREAT_MODEL.md](THREAT_MODEL.md).
