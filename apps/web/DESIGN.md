# StegoVault web — design notes

## Concept

A field notebook used for dead drops. Warm paper, ink, one signal colour. Each step
of a task is a numbered **entry** in the margin (italic numeral, a slightly askew
stamp label, mono metadata) beside a red notebook **margin rule**. The cover photo
is a print held by two strips of tape. Live numbers sit on an **index card** of
instrument readings. Results are written in a ledger table. There are no cards in
a grid, no gradients, no glass, no stock imagery, and no emoji.

Copy is plain and specific: say what happens, what the number means, what to do
about it. No hype words (the i18n test rejects a list of them).

## Palette

One accent: oxide vermilion. It is used for state (the current entry, high risk,
failure, the 10% stealth line, focus rings) and for the shadow of the primary
button, never as decoration.

| Token | Light | Dark |
|---|---|---|
| `--paper` (page) | `#F3EBDD` + CSS grain | `#1D1B18` (carbon, not black) |
| `--paper-deep` (insets, drop zone) | `#E9DFCC` | `#252320` |
| `--paper-hi` (inputs, cards) | `#FBF7EF` | `#2A2824` |
| `--ink` | `#1B1A17` | `#EBE3D3` |
| `--ink-soft` (secondary text) | `#48423A` | `#C9BFAC` |
| `--ink-faint` (meta, captions) | `#665E51` | `#A69C89` |
| `--rule-strong` (control borders) | `#7A705F` | `#8C826F` |
| `--signal` | `#B3361C` | `#EE7552` |

### Contrast (WCAG 2.x, computed)

Text needs 4.5:1 (AA), control boundaries 3:1.

| Pair | Light | Dark |
|---|---|---|
| ink on paper | 14.70 | 13.47 |
| ink on paper-hi | 16.29 | 11.53 |
| ink-soft on paper | 8.38 | 9.44 |
| ink-faint on paper | 5.40 | 6.33 |
| ink-faint on paper-deep (drop zone hint) | 4.84 | 5.77 |
| ink-faint on paper-hi (readings card) | 5.98 | 5.42 |
| signal on paper | 5.12 | 5.97 |
| signal on paper-deep (notes) | 4.59 | 5.45 |
| signal on paper-hi | 5.68 | 5.12 |
| paper on ink (primary button) | 14.70 | 13.47 |
| text on signal (stub bar, high-risk segment) | 5.68 (`#FBF7EF`) | 5.97 (`#1D1B18`) |
| rule-strong on paper (UI boundary) | 4.12 | 4.53 |
| rule-strong on paper-deep (UI boundary) | 3.69 | 4.13 |

axe-core (WCAG 2 A/AA tags) runs in e2e on the hide page, the result state, dark
mode, reveal and how-it-works, with zero violations.

## Type

| Role | Face | Licence |
|---|---|---|
| Headings and text | **Newsreader** (Production Type), variable, optical sizes | SIL OFL 1.1 — `public/fonts/OFL-Newsreader.txt` |
| Numbers, labels, readings | **IBM Plex Mono** 400/500 | SIL OFL 1.1 — `public/fonts/OFL-IBMPlexMono.txt` |
| Tamil | **Noto Serif Tamil** (Tamil subset) | SIL OFL 1.1 — `public/fonts/OFL-NotoSerifTamil.txt` |

All woff2 files are self-hosted (latin / latin-ext / Tamil subsets from Google Fonts),
so `font-src 'self'` holds. Italic is used for meaning (entry numerals, advice,
asides), not for whole paragraphs. Tamil disables synthetic italics
(`font-synthesis-style: none`) and drops uppercase/letter-spacing on labels.

## Marks and icons

- `public/logo.svg`: an almond eye whose iris is cut by a keyhole (a real mask, so
  it works on any background), with three lash ticks. Hand-tuned on a 48 grid.
- `public/favicon.svg`, PWA icons (`public/icons/*`) rendered from the same
  geometry by `scripts/make-icons.mjs` (maskable icons keep the mark inside the
  safe zone).
- `src/ui/icons.tsx`: 19 icons on a 24 grid, 1.5px stroke, round joins.

## States

Every panel has designed states: drop zone (empty, drag-over hatch, loading
spinner, error line), readings (ghost gauges when empty, blinking live dot while
recomputing, over-capacity in signal), seal (checklist that strikes items through
and turns unmet items vermilion when you try anyway; staged progress with cancel),
result (heatmap skeleton, analysis loading line, analysis error), reveal (empty
slip, generic failure, text slip with copy, file slip with download).

## Accessibility

Keyboard: everything is reachable with Tab; the segmented "Text / File" control is
a radio group with arrow keys; the before/after divider is a native range input
(arrow keys, Home/End) under the visual handle; the walkthrough is a native modal
`<dialog>` (focus trapped, Escape closes). Focus is a 2px signal outline.
Screen readers: live meters only announce verdict changes (risk level, fits or
not), not every keystroke; results and failures are `role=status/alert`.
`prefers-reduced-motion` removes all animation. `forced-colors` keeps borders.

## Security-relevant UI rules

- Strict CSP in `index.html`; Vite dev relaxes `style-src` only during `vite dev`.
- No `style=` attributes in markup; dynamic values (slider position, gauge fill)
  are set through CSSOM custom properties.
- Password fields are cleared after hiding or revealing. Nothing secret goes into
  URLs, storage or the console. localStorage holds only `sv.intro.v1`,
  `sv.lang`, `sv.theme`.
- Reveal failures show one sentence, "Nothing found for this password.", whatever
  the cause.

## Tamil — phrases to have a native speaker check

- `hide.entry.cover` "அட்டைப் படம்" for *cover image* (book-cover sense; a
  steganography-specific term may read better).
- `decoy.*` "போலி" for *decoy* (could be "ஏமாற்று" or "திசைதிருப்பும்").
- `detect.chi` "கை-சதுரம்" for *chi-square*.
- `how.3.body` "LSB பொருத்தல்" for *LSB matching*.
- `risk.advice.high` "மறைபொருள் பகுப்பாய்வுக் கருவி" for *steganalysis tool*.
- `hide.entry.seal` / `how.2.title` "முத்திரை" for *seal*.
- `readings.live` "நேரலை" for *live*.
- `stage.decode` "குறிவிலக்குகிறது" for *decoding*.
- `detect.flagged` / `detect.clear` "சந்தேகம்" / "தெளிவு".
