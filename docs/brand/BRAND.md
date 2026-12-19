# StegoVault brand (v2.1 "terminal")

Logo: `logo.svg`, an image frame with a horizon line and **one hidden pixel** in signal green.
It must stay legible at 16 px, so don't add detail. The monochrome variant uses `currentColor` for
the frame and line and keeps the green pixel.

Theme: dark only, hacker-terminal feel, still plain-language and easy to follow.

| Token | Value | Use |
|---|---|---|
| bg | #07090A | page |
| panel | #0D1210 | panels/terminals |
| line | #1E2A24 | borders, rules |
| text | #D7E4DC | body |
| muted | #8FA399 | secondary text (AA on bg and panel) |
| accent | #3DFF8B | signal: focus, primary action, live values, cursor |
| warn | #FFB020 | warnings |
| danger | #FF6B5E | errors |

Type: JetBrains Mono (OFL, self-hosted) for headings, labels, values and buttons; system sans
(`ui-sans-serif, system-ui, "Segoe UI", Roboto, sans-serif`) for paragraphs so long text stays readable.

English only (Tamil removed in v2.1).
