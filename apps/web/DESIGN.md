# StegoVault web — design notes

## Concept (v2.1 "terminal")

A local hacker terminal that still explains itself. The tool sits in a terminal
window (title bar, `stegovault: hide`); each page opens with a prompt line
(`~/stegovault $ hide`) and a blinking caret. Each step is numbered `[01]`, has a
lowercase mono label, a state tag (`done` / `next` / `waiting`) and one plain
sentence saying what the step does. Live numbers sit in a monospace HUD with a
capacity bar drawn in block characters (`█░`). Progress is printed as log lines
(`[kdf] Deriving key… ok`). A revealed message "decrypts" in place (a text
scramble that settles left to right). The changed-pixel map glows signal green on
a dark ghost of the cover. Pictures get crosshair corners.

Texture is CSS only and kept faint: a 32 px grid on the page and a fixed 1-in-3
scanline overlay (`pointer-events: none`, hidden in forced-colors mode). No
Matrix rain, no gradients beyond a faint green glow at the top, no glass, no emoji.

Copy is plain and specific: say what happens, what the number means, what to do
about it. No fake jargon, no hype words.

## Palette (dark only)

Tokens from `docs/brand/BRAND.md`, plus three derived surfaces.

| Token | Value | Use |
|---|---|---|
| `--bg` | `#07090A` | page |
| `--panel` | `#0D1210` | terminal window |
| `--panel-hi` | `#121A16` | secondary buttons |
| `--well` | `#050707` | inputs, HUD, log, pictures |
| `--accent-dim` | `#0F1F16` | selected segment |
| `--line` | `#1E2A24` | dividers (decorative only) |
| `--edge` | `#56695F` | control borders |
| `--text` | `#D7E4DC` | body |
| `--muted` | `#8FA399` | secondary text |
| `--accent` | `#3DFF8B` | focus, primary action, live values, caret |
| `--warn` | `#FFB020` | warnings, moderate risk |
| `--danger` | `#FF6B5E` | errors, high risk, over capacity |

### Contrast (WCAG 2.x, computed)

Text needs 4.5:1 (AA), control boundaries 3:1.

| Foreground | on bg | on panel | on well | on accent-dim | on panel-hi |
|---|---|---|---|---|---|
| text | 15.22 | 14.42 | 15.41 | 13.05 | 13.52 |
| muted | 7.47 | 7.08 | 7.56 | 6.41 | 6.64 |
| accent | 15.08 | 14.29 | 15.27 | 12.93 | 13.40 |
| warn | 10.91 | 10.33 | 11.04 | 9.35 | 9.69 |
| danger | 7.14 | 6.76 | 7.23 | 6.12 | 6.34 |
| edge (UI boundary) | 3.40 | 3.22 | 3.44 | n/a | 3.02 |

bg text on accent (primary button, active state tag, skip link): 15.08. bg text on
warn (stub bar): 10.91. `--line` (1.34:1) is never the only boundary of a control.

axe-core (WCAG 2 A/AA tags) runs in e2e on the hide page, the result state,
reveal and how-it-works, with zero violations.

## Type

| Role | Face | Licence |
|---|---|---|
| Headings, labels, values, buttons, inputs | **JetBrains Mono** 400/500/700 (latin) | SIL OFL 1.1 — `public/fonts/OFL-JetBrainsMono.txt` |
| Paragraphs, hints, advice | system sans (`ui-sans-serif, system-ui, "Segoe UI", Roboto`) | — |

The woff2 files are self-hosted (from `@fontsource/jetbrains-mono`), so
`font-src 'self'` holds.

## Marks and icons

- `public/logo.svg` = `docs/brand/logo.svg`: an image frame, a horizon line and
  one hidden pixel in signal green. The header uses it inline with
  `currentColor` for the frame. `public/favicon.svg` is the same file.
- PWA icons (`public/icons/*`) are rendered from the same geometry on `#07090A`
  by `scripts/make-icons.mjs` (maskable icons keep the mark in the safe zone).
- `src/ui/icons.tsx`: icons on a 24 grid, 1.5px stroke, round joins.

## States

Every panel has designed states: drop zone (empty with crosshair corners,
drag-over, loading spinner, error line), readings HUD (`--` placeholders and an
`idle` tag when empty, `live` tag, over-capacity bar in danger red), seal
(checklist that turns unmet items amber when you try anyway; log-line progress
with cancel), result (heatmap skeleton, analysis loading line, analysis error),
reveal (waiting line with caret, "Decrypting…", generic failure, text slip with
the scramble reveal and copy, file slip with download).

## Accessibility

Keyboard: everything is reachable with Tab; the segmented "Text / File" control is
a radio group with arrow keys; the before/after divider is a native range input
(arrow keys, Home/End) under the visual handle; the walkthrough is a native modal
`<dialog>` (focus trapped, Escape closes). Focus is a 2px accent outline.
Screen readers: live meters only announce verdict changes (risk level, fits or
not), not every keystroke; results and failures are `role=status/alert`.
`prefers-reduced-motion` removes all animation: the caret stops blinking and the
scramble reveal is skipped (the real text is in the DOM from the first frame either
way; the noise is an aria-hidden overlay). `forced-colors` keeps borders.

## Security-relevant UI rules

- Strict CSP in `index.html`; Vite dev relaxes `style-src` only during `vite dev`.
- No `style=` attributes in markup; dynamic values (slider position, gauge fill)
  are set through CSSOM custom properties.
- Password fields are cleared after hiding or revealing. Nothing secret goes into
  URLs, storage or the console. localStorage holds only `sv.intro.v1`.
- Reveal failures show one sentence, "Nothing found for this password.", whatever
  the cause.
