---
version: alpha
name: Teleion Editorial Monochrome
description: Warm stone editorial minimalism for technical benchmarks, verification studios, and reproducible research reports.
colors:
  primary: "#18181B"
  secondary: "#57534E"
  tertiary: "#1B365D"
  neutral: "#F7F6F3"
  surface: "#FFFFFF"
  subtle: "#EFEDE7"
  border: "#E4E2DA"
  passBg: "#E7F3EC"
  passInk: "#14532D"
  failBg: "#F9EAE8"
  failInk: "#991B1B"
  warnBg: "#F7EFE2"
  warnInk: "#854D0E"
typography:
  h1:
    fontFamily: Charter, Georgia, serif
    fontSize: 2.125rem
    fontWeight: 700
    lineHeight: 1.18
    letterSpacing: "-0.02em"
  h2:
    fontFamily: Charter, Georgia, serif
    fontSize: 1.25rem
    fontWeight: 700
    lineHeight: 1.25
  body-md:
    fontFamily: SF Pro Display, Helvetica Neue, sans-serif
    fontSize: 0.90625rem
    fontWeight: 400
    lineHeight: 1.6
  mono-metric:
    fontFamily: SF Mono, JetBrains Mono, monospace
    fontSize: 0.8125rem
    fontWeight: 600
    lineHeight: 1.4
rounded:
  sm: 4px
  md: 7px
  lg: 9px
spacing:
  sm: 8px
  md: 16px
  lg: 24px
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.surface}"
    rounded: "{rounded.md}"
    padding: 10px
  button-primary-hover:
    backgroundColor: "{colors.tertiary}"
    textColor: "{colors.surface}"
    rounded: "{rounded.md}"
    padding: 10px
  card-surface:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.primary}"
    rounded: "{rounded.lg}"
    padding: 20px
  note-surface:
    backgroundColor: "{colors.neutral}"
    textColor: "{colors.secondary}"
    rounded: "{rounded.md}"
    padding: 14px
  status-pass:
    backgroundColor: "{colors.passBg}"
    textColor: "{colors.passInk}"
    rounded: "{rounded.sm}"
    padding: 4px
  status-fail:
    backgroundColor: "{colors.failBg}"
    textColor: "{colors.failInk}"
    rounded: "{rounded.sm}"
    padding: 4px
  status-warn:
    backgroundColor: "{colors.warnBg}"
    textColor: "{colors.warnInk}"
    rounded: "{rounded.sm}"
    padding: 4px
  table-header:
    backgroundColor: "{colors.subtle}"
    textColor: "{colors.secondary}"
    padding: 9px
  link-accent:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.tertiary}"
    padding: 4px
  border-divider:
    backgroundColor: "{colors.border}"
    textColor: "{colors.primary}"
    padding: 1px
---

## Overview

Teleion Labs surfaces present high-stakes engineering benchmarks, deterministic audit studios, and scientific reports. Every interface uses calm editorial minimalism: generous whitespace, warm paper-stone backgrounds, flat hairline cards, high-contrast charcoal ink, and tabular numbers that let data carry authority without visual decoration.

## Colors

- **Primary (`#18181B`):** Deep charcoal ink for body text, display headings, and active controls.
- **Secondary (`#57534E`):** Warm stone slate for metadata, captions, and table headers (WCAG AA contrast on white and bone backgrounds).
- **Tertiary (`#1B365D`):** Monochrome editorial ink-blue for links, kickers, and technical report rules.
- **Neutral (`#F7F6F3`) and Surface (`#FFFFFF`):** Warm stone canvas with flat white cards separated by `1px solid #E4E2DA` borders.
- **Semantic Pastels (`pass`, `fail`, `warn`):** Desaturated tinted tags with high-contrast dark ink (`#14532D`, `#991B1B`, `#854D0E`) for audit states only.

## Typography

- Display headings use `Charter, "Newsreader", Georgia, serif` in sentence case with `text-wrap: balance`.
- UI controls and body prose use `"SF Pro Display", "Helvetica Neue", -apple-system, BlinkMacSystemFont, sans-serif`. Never use `Inter`, `Roboto`, or `Open Sans`.
- Numerical metrics, SHA-256 receipts, and code use `"SF Mono", "JetBrains Mono", ui-monospace, monospace` with `font-variant-numeric: tabular-nums`.

## Layout

- Maximum desktop reading width is `1220px` with `28px` outer padding.
- Every CSS grid track uses `minmax(0, ...)` and every grid/flex card sets `min-width: 0` so `<pre>` blocks and tables never trigger horizontal page scroll.
- Data tables wrap in `overflow-x: auto` containers for mobile legibility down to `320px`.

## Elevation & Depth

- Interfaces are strictly flat: zero drop shadows, zero gradient backgrounds, zero decorative blur, and zero `3px` or `4px` left-border accent rails.

## Shapes

- Corners stay architectural and restrained: `4px` for tags, `7px` for buttons and notes, `9px` for cards. Never use pill radii on multi-line cards.

## Components

- Interactive tabs implement full WAI-ARIA `tablist`, `tab`, and `tabpanel` semantics with left/right arrow keyboard navigation, `:focus-visible` outlines, and URL `#hash` deep linking.
- Pressable controls use subtle tactile transitions (`140ms` to `160ms` `cubic-bezier(0.23, 1, 0.32, 1)`), explicit CSS transition properties (never `transition: all`), and full `prefers-reduced-motion: reduce` opt-out.

## Do's and Don'ts

- **Do** spell out every acronym on first use and report exact numerators and denominators (`6/30`, `30/30`, `8,160/8,160`).
- **Do** publish negative controls and public corrections right beside positive lifts.
- **Don't** use `Inter`, purple-blue glow gradients, left-border callout rails, emoji headers, or em dashes in prose.
- **Don't** ship marketing clichés (`seamless`, `robust`, `cutting-edge`, `world-class`, `leverage`, `delve`).
