# Review rubric — 8 dimensions, scored with evidence

Score every dimension every round, 1–5. Each score must cite one piece of evidence from the screenshot or code. A score without evidence is a vibe, and vibes don't improve designs.

**Anchors, consistent across all dimensions:**

- **5** — a jury would pause. Distinctive choice, flawless execution in this dimension.
- **4** — studio quality. Deliberate and coherent; no tells, no visible flaws.
- **3** — competent but generic. Nothing broken, nothing memorable.
- **2** — visible flaws a client would point at.
- **1** — broken or unreadable.

**Pass gate: all 8 ≥ 4.** You don't need all 5s — you need no dimension below 4, and at least one honest 5 somewhere.

---

## 1. 排版 Typography

The type system is the page's voice. Score the system, not individual strings.

Hard checks:
- ≥ 3 distinct type sizes visible, with a *dramatic* jump between display and body levels (≥ 2.5×), not a gentle 1.2× ladder.
- Display tracking tighter than body (negative for large Latin display; slight positive for CJK body).
- Body measure 45–75ch (Latin) or ~35–40 CJK characters; body line-height ≥ 1.6.
- One or two families; if two, contrasted by structure, not just weight.
- Numbers in data contexts use tabular figures (`font-variant-numeric: tabular-nums`).

Common failures: one size + bold everywhere; display text at default tracking; line length 120ch+; a "display" size of 24px.

Quickest fixes: push the display size up with `clamp()`, tighten its tracking, shorten the body measure, give the smallest label size tracking + opacity instead of a new font.

## 2. 留白 Whitespace

Whitespace is the structure, not the leftover.

Hard checks:
- A visible spacing *scale* with contrast — small steps for within-component, large jumps (3–6× the small step) between sections. Adjacent sections should never sit at near-identical padding.
- Density contrast exists: at least one airy moment (≥ 40% empty hero) and one dense moment, so rhythm changes.
- Gaps between things grow with semantic distance: nested < sibling < section.
- Nothing is centered by default *and* nothing is left-aligned by default — alignment is a choice per section.

Common failures: uniform padding everywhere (the template tell); space filled with decoration instead of left empty; cramped hero.

Quickest fixes: multiply section padding by 2; delete one decorative element per screen; create one deliberately empty region.

## 3. 视觉层级 Visual hierarchy

Each viewport answers: what is the ONE thing?

Hard checks:
- Squint test: blur the screenshot — one dominant element per viewport still reads.
- Scale contrast between hierarchy levels ≥ 5× between strongest and weakest (a giant numeral over a tiny label beats a heading slightly larger than body).
- Hierarchy built from size + color + position combined, not bold alone.
- Reading path is engineered: an offset, a full-bleed moment, or a scale break interrupts the expected Z-scan at least once.
- Depth layers ≤ 3 (content / chrome / overlay); elevation is subtle — no layered drop shadows stacked on cards.

Common failures: everything medium-sized; headings distinguished only by weight; five competing CTAs.

Quickest fixes: pick one dominant element per viewport and make it 2× bigger; demote everything that isn't it; move one section off-grid.

## 4. 色彩 Color

Hard checks:
- Structure: a neutral field + at most one brand hue + one accent; accent area < 10% of any viewport and reserved for what must be found.
- Palette reads as chosen *for this subject* (its industry, materials, era), not for any brief.
- Text contrast ≥ 4.5:1 (≥ 3:1 for large text); no large low-contrast gray blocks on dark backgrounds.
- No default blue/purple gradient hero, no decorative gradient washes that carry no information.
- Dark mode (if present): surfaces step by lightness, brand hue slightly desaturated, borders aren't the only separator.

Common failures: accent sprayed on everything; gray-on-dark 30% body text; palette identical to the last AI page the user saw.

Quickest fixes: remove the accent from two places it isn't needed; shift one neutral toward the subject's material (warm paper, cool metal, dusty stage); check contrast on the smallest text.

## 5. 动效 Motion

Hard checks:
- Duration budget holds: micro 100–200ms, transitions 250–500ms, one narrative moment ≤ 1000ms. Nothing the user waits on exceeds 1s.
- Named easing curves, not `linear` (except true loops) and not raw `ease` everywhere; entries decelerate, exits accelerate.
- One orchestrated load moment, not fade-up on every section (that's a tell).
- Stagger groups: 40–80ms steps, capped at ~8 items, then treated as one group.
- Only `transform`/`opacity` animate; `prefers-reduced-motion` honored.
- Motion serves the concept or shows a state change — otherwise cut it.

Common failures: everything fades up; linear easing; a 2s hero animation blocking content; jank on scroll.

Quickest fixes: halve every duration; replace the per-section fade-up with a single load choreography; swap `ease` for `cubic-bezier(0.16, 1, 0.3, 1)`.

## 6. 微交互 Micro-interactions

Hard checks:
- Inventory complete: every interactive element (links, buttons, inputs, cards, toggles) has hover **and** active **and** `:focus-visible` states.
- Feedback shows the state change (fill sweep, underline draw, label swap), not decoration.
- Response latency ≤ 250ms; hover transforms ≤ 8px of travel.
- Forms: validation inline and on blur, focus visibly claims the field.
- Touch alternatives exist for hover-only affordances.

Common failures: bare `<a>` with default underline and no hover; focus outline removed without replacement; a magnetic button that's the only alive thing on the page.

Quickest fixes: add a shared hover/focus system for all interactive elements; style `:focus-visible` with the accent; give every button an active state at 98% scale.

## 7. 响应式 Responsive

Hard checks:
- ~390px screenshot: no horizontal scroll, hero still composed (not merely stacked smaller).
- Type and spacing fluid via `clamp()`; grids re-compose (columns change roles), not just stack.
- Touch targets ≥ 44px; nav has an intentional mobile pattern (not a shrunk desktop bar).
- Images keep aspect-ratio; no layout shift from late-loading media.
- Breakpoints placed where the design breaks, verified at ~1440 / ~1024 / ~768 / ~390.

Common failures: hero text clipped at 375px; three columns squashed to 100px each; hover-dependent menus unusable on touch.

Quickest fixes: fix the worst breakpoint first (usually the smallest); convert one fixed value to `clamp()`; give the nav a real mobile form.

## 8. 原创性 Originality

The dimension that separates winners from good work. Score against the swap test.

Hard checks:
- Swap test: if you replaced the content with another brand's, would the design be unchanged? If yes, cap this at 3.
- One signature moment present and working (see `references/responsive-and-originality.md` for the catalog).
- At least one bespoke detail: custom selection color, styled scrollbar, grain, custom cursor moment, page-transition beat, crafted 404/loading state.
- Composition grammar borrowed consciously, skin never copied from a known site.
- Originality never breaks usability — nav findable, text readable, no captive scrolling.

Common failures: the design could be a Figma community file; the signature moment is a hover wobble; details list is empty.

Quickest fixes: strengthen the one concept sentence and push one token to its extreme (bigger display, emptier space, louder accent); add two bespoke details from the list above.

---

## Evidence discipline

Cite what you saw, not what you intended: "hero occupies 55% of viewport, empty" — not "I made it airy". Screenshots beat code review; code review beats nothing. If no renderer is available, mark the scorecard "unrendered — code review only" so the user knows which scores are soft.
