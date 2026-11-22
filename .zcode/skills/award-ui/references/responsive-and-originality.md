# Responsive and originality — dimensions 7–8

## Responsive

Mobile is a *re-composition*, not a shrink. The hero at 390px should still be composed — smaller type, same drama — not a desktop layout stacked vertically with the personality drained.

### Fluid first

- Type and space via `clamp()` (see `visual-foundations.md`); almost nothing is a fixed px between 320px and 1440px except hairlines and radii.
- Components adapt to their container, not the viewport: container queries (`container-type: inline-size`) for cards, grids-in-grids, embeds. A card in a 300px sidebar and the same card in a 900px column should each look intended.
- Grids change *roles* across breakpoints: a 12-col editorial layout at 1440 becomes a 6-col with reordered content at 768, a single column with the meta row collapsed at 390. Grids that only lose columns read as compressed desktop.

### Breakpoints

Place them where the design breaks, verified by rendering — not by device folklore:

- Always check ~1440, ~1024, ~768, ~390. Also check the awkward middle (~1200) and the narrow desktop window (~900).
- The most common break: the smallest size. Hero display text clipped, nav items wrapping, images overflowing. Fix the worst break first; it usually fixes two others.

### Touch and platform

- Targets ≥ 44×44px; adjacent targets ≥ 8px apart. Inline links get padded hit areas.
- Hover-only affordances have touch equivalents: tap toggles, or the content is always visible.
- `100dvh` not `100vh` for full-height heroes (mobile URL bar); safe-area insets for fixed chrome (`env(safe-area-inset-bottom)`).
- Media: `aspect-ratio` reserved + `srcset`/`sizes`; `loading="lazy"` below fold; art direction via `<picture>` if the crop matters.
- Full check: no horizontal scroll anywhere (look for fixed-width children, 100vw + scrollbar math, negative margin bleeds).

## Originality

Originality is a *decision*, not an accident. The rubric's swap test — "would this design be unchanged if I swapped the brand?" — is the score. Two levers move it: a real concept, and a signature moment.

### Concept generation

Work from the subject's world, in this order:

1. **Materials and vernacular**: what physical things does this subject involve? (ink, grain, glass, sweat, LEDs, dust, water.) The palette, texture, and motion language come from those, not from "tech landing page".
2. **One metaphor sentence**: "This site is ___". Push one token to the extreme that the metaphor implies — if it's a night market, space goes dense and warm; if it's a morgue-silent archive, space goes enormous and cold.
3. **Composition grammar from award sites, skin never**: study how winners structure (offsets, full-bleed breaks, type-as-image, index-style footers) — then translate that grammar into the subject's materials. Copying a palette or layout verbatim fails the swap test in the other direction: it fails because it's someone else's.

### Signature moment catalog

Pick one, build it well:

- **Kinetic type**: display text that responds to scroll position, hover, or variable-font axes.
- **Scroll narrative**: a pinned section where content transforms as you pass (a process, a morph, a counter).
- **Custom cursor**: a dot/trailing cursor that morphs over interactive elements (desktop only, declare touch fallback).
- **Media reveal**: image/video masked inside type, or revealed by cursor position / scroll.
- **Index as design**: the footer or nav as a full-page dense index (awwwards editorial classic) that doubles as a sitemap.
- **Data as art**: real numbers from the subject rendered as the hero visual.
- **Sound or tactile beat**: a click sound, a haptic-compatible pulse — rare, so it stands out (always optional/muted).

One per page. Two competing signature moments halve each other's value.

### Bespoke details (cheap, high-signal)

Any 3+ of these and the page stops feeling generated:

- `::selection` in the accent color
- styled scrollbar (thin, subject-toned)
- film grain / noise overlay at 3–6% opacity
- a crafted loading beat (even 300ms of branded spinner)
- page-transition fade or wipe between views
- a designed 404 / empty state
- favicon that matches the concept
- tab title that changes on blur ("come back —")
- `accent-color` and `color-scheme` set to match

### Originality's boundary

Never break usability for novelty: nav findable in one glance, body text readable without effort, no scroll hijacking without escape, no auto-playing sound. An original site that frustrates loses to a clear site that charms.
