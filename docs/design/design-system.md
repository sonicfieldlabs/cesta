# Cesta interface design system

Status: implementation lock through Milestone 6. Restyled in the oída visual language; the
accepted concept images below remain the source of truth for _structure_, not for palette or
type.

## Accepted concepts

- `cesta-library-concept.png` — primary desktop shell, table, and integrated inspector.
- `cesta-item-concept.png` — Item editor, media surface, listening records, and context rail.
- `cesta-mobile-capture-concept.png` — responsive listening-only capture flow.
- `cesta-map-concept.png` — desktop spatial browser with result rail, map, and location inspector.
- `cesta-map-mobile-concept.png` — map-dominant mobile browser with an anchored location sheet.

The concepts were generated from the product specification and are the visual source of truth
for this implementation. App text, forms, controls, waveforms, and tables remain code-native.

## Visual premise

Cesta is a contemporary field notebook: quiet, material, and information-rich, without rustic
simulation. Written records, waveforms, spectrograms, locations, rights, and provenance carry
the visual weight. It is an archive tool, not an analytics dashboard.

Cesta shares oída's language, so the two read as one family of instruments: **one flat surface**,
greys and white with soft-grey selection states and a single charcoal action. No cards, no boxes,
no green. Controls are distinguished by fill and focus, never by a drawn border. Hairlines separate
sections; metadata speaks in monospace. There is deliberately **no success hue** — full-contrast
ink means "good", amber means caution, rust means failure.

## Tokens

Light is the default; dark is offered and the system preference is honoured. The historical Cesta
variable names (`--paper`, `--forest`, `--rule`, …) are kept as aliases onto these values so every
existing rule inherits the language.

| Role                        | Token       | Light     | Dark      |
| --------------------------- | ----------- | --------- | --------- |
| The single surface          | `--bg`      | `#f6f6f4` | `#1b1b19` |
| Small controls              | `--ctl`     | `#ffffff` | `#242421` |
| Wells and hover wash        | `--well`    | `#eeeeea` | `#292926` |
| Selected / active           | `--sel`     | `#e6e6e1` | `#363632` |
| Primary text                | `--ink`     | `#1d1d1b` | `#f1f0eb` |
| Secondary text              | `--muted`   | `#6b6b64` | `#aaa9a1` |
| Tertiary text, micro-labels | `--faint`   | `#90908a` | `#797970` |
| Scrollbar thumb, dividers   | `--soft`    | `#b7b7b0` | `#5d5d56` |
| Hairlines                   | `--line`    | `#e3e3de` | `#343430` |
| The one dark action         | `--primary` | `#2b2b27` | `#f1f0eb` |
| Caution (amber)             | `--warn`    | `#a9762f` | `#d2a159` |
| Failure (rust)              | `--bad`     | `#a2453a` | `#cb6b61` |

Focus is a single global rule: a 2px `--ink` outline at 2px offset. Radii are 7px for compact
interactives, 8px as the default (`--radius-s`), 9–10px for boxes (`--radius`), 12px for overlays,
and full for pills and dots. Content shadows are avoided; only overlays elevate. Sub-`--well`
washes use `color-mix(in srgb, var(--well) N%, transparent)` rather than new tokens.

## Typography

- One system stack, no bundled webfonts and no `@font-face`:
  `-apple-system, BlinkMacSystemFont, Inter, 'Segoe UI', sans-serif`.
- Monospace is load-bearing, not decorative: `ui-monospace, 'SF Mono', SFMono-Regular, Menlo,
monospace` carries timestamps, counts, checksums, badges, kickers, and all metadata. Mono is the
  metadata voice; sans is the content voice.
- Body 15px/1.55; list rows 13.5px; secondary copy 11.5–12.5px; metadata 10.5px mono; micro-labels
  8.5–9.5px mono.
- Page titles 19px/650 at `-0.02em`; section headings 14px/620; result headings 17px/620.
- Every group label is an uppercase micro-label: 10.5px, weight 600, `0.08em` tracking, `--faint`.
- No browser-default typography is accepted for buttons, inputs, tabs, or table cells.

## Layout and components

- Desktop navigation rail: 224px.
- Selected-Item context rail: 374px.
- Main library content: fluid, minimum 640px.
- Desktop map workspace: 286px result rail, fluid map stage, and 304px location inspector.
- Content uses open bands, table rows, and hairlines instead of nested cards. A hairline is always
  a single side (`border-top`/`border-right`/`border-bottom`), never a container outline.
- The interactive state machine is colour alone: resting `--faint` → hover `--muted`/`--ink` with a
  `--well` wash → active/selected `--ink` with a `--sel` wash.
- Metadata right-aligns with `margin-left: auto` in mono `--faint`.
- Reusable families: navigation rows, segmented controls, fields, buttons, table rows, status
  labels, waveform controls, context fields, listening records, and dialogs.
- Lucide outline icons use a 1.35px stroke at 14–16px optical size, inheriting `currentColor` so
  they follow the state machine automatically.
- Segmented controls are an inset `--well` track with a `--sel` pill thumb; tabs are uppercase
  micro-labels with a 2px `--ink` underline when active.

## Copy lock for the first viewport

Allowed desktop shell and Library strings are: `Cesta`, `Library`, `Map`, `Timeline`,
`Activities`, `Projects`, `Inbox`, `Settings`, `Prototype workspace`, `EN`, `Sounds,
listenings, and their situated records.`, `New item`, `Search sounds and listening records`,
`All`, `Recording`, `Listening`, `Mixed`, `Project`, `Activity`, `Status`, `Visibility`, and the
seed-record copy present in the accepted Library concept.

## Responsive behavior

At 860px and below, the left rail and desktop inspector give way to a quiet bottom navigation
and stacked content. The New Item flow becomes a full-screen form. Table rows become open
vertical list rows rather than rounded cards. Touch targets remain at least 44px. The waveform
keeps a useful height and never collapses into a decorative strip. The spatial browser keeps the
map as the primary surface, hides the desktop result rail, and anchors the selected location in a
bounded bottom sheet so map controls remain reachable.

## Motion

`transition: color 0.12s ease, background 0.12s ease` covers effectively everything interactive.
Progress fills move at 0.16s linear and meters at 60ms linear. Audio playhead motion is functional.
Reduced-motion preferences remove nonessential transitions.

## Capture

Recording from the device microphone is a first-class entry point beside file import, in both the
desktop shell and mobile web. The live state is a pulsing rust dot, a tabular-numeric elapsed
readout, and an `--ink` level meter on a `--line` track; a finished take is reviewable and
discardable before the Item is created. On native runtimes the take is staged inside the active
Library so it passes through the ordinary ingestion pipeline rather than remaining a browser
reference.
