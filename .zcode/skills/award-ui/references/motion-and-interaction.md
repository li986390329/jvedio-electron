# Motion and micro-interactions — dimensions 5–6

Motion wins awards when it's *choreographed*: one system, one story, correct timing. Motion loses them when it's sprinkled. Everything here assumes the quality floor from SKILL.md (transform/opacity only, reduced-motion honored).

## Motion system

### Tokens first

Name them like colors, implement them literally:

```css
--dur-instant: 120ms;  /* state flips: toggle, active */
--dur-fast:    200ms;  /* hovers, focus, small feedback */
--dur-base:    400ms;  /* transitions, reveals */
--dur-slow:    700ms;  /* narrative moments, the load scene */
--dur-scene:   1000ms; /* ceiling — nothing user-waited exceeds this */

--ease-out-soft:   cubic-bezier(0.16, 1, 0.3, 1);    /* entries: fast start, long settle */
--ease-in-out:     cubic-bezier(0.65, 0, 0.35, 1);   /* moves within the page */
--ease-spring:     cubic-bezier(0.34, 1.56, 0.64, 1); /* playful overshoot, small elements only */
--ease-exit:       cubic-bezier(0.55, 0, 1, 0.45);   /* exits accelerate away */
```

`linear` only for true loops (marquee, loader spin). Raw keyword `ease` everywhere is a default tell. The overshoot spring is for ≤ 8px travels and small elements — full-size panels overshooting look broken.

### The load choreography

One orchestrated entrance for the page — not fade-up per section (the most common generated-page tell). A choreography has:

- A **beat structure**: hero type first (or the signature moment), then supporting elements. Not everything at once, not everything sequential.
- **Overlap**: successive actions start 30–50% into the previous one (`transition-delay` of `calc(var(--dur-base) * 0.4)`), so the page flows instead of taking turns.
- **Stagger discipline**: 40–80ms per item, max ~8 items, then treat the rest as one group or animate the container. A 20-item list staggering one-by-one takes 2s of the user's patience — that's a fail even if each step is pretty.
- **A hard end**: content is fully readable ≤ 1s after load. Scroll-triggered reveals for below-fold sections only.

```js
// stagger, capped and grouped
items.forEach((el, i) => {
  el.style.transitionDelay = `${Math.min(i, 8) * 60}ms`;
});
```

### Scroll-driven motion

Reserve for narrative: progress-linked reveals (line draws, counters), a pinned section where the story needs it, subtle parallax (≤ 0.2 speed ratio, background layers only). Prefer CSS `animation-timeline: scroll()/view()` where supported; JS rAF otherwise. Anything that hijacks scroll speed or traps the wheel needs to earn its place with a genuinely linear story — and give it an escape.

### What motion is *for*

Each animation must do one of: show state change (panel opens), direct attention (one element), express the concept (the signature). Decoration that survives none of these tests gets cut. This matches the `frontend-design` skill's restraint rule: one orchestrated moment lands better than scattered effects.

## Micro-interactions

### Full inventory

List every interactive element and give each the complete state set — partial states are what make a page feel dead:

| State | Requirement |
|---|---|
| hover | ≤ 250ms response; movement ≤ 8px; shows *where you can act* |
| active | near-instant (120ms); the element yields — scale 0.97–0.98, or press depth |
| focus-visible | styled with the accent, part of the design; never `outline: none` without a replacement |
| disabled | reduced contrast but still ≥ 3:1, no pointer affordance |

Elements that routinely get missed: inline text links (underline draw on hover, offset on focus), form fields (border/label respond on focus, error states inline), cards (whole card responds, not just the image), toggles, close buttons, the scrollbar.

### Feedback shows the change

The transition should *demonstrate* what happened:

- Menu opens → the panel slides from the button's side, button morphs to a close state.
- Form submits → button label swaps to the result ("已保存"), not just a spinner.
- Add to cart → the button briefly confirms; a dot on the cart icon increments.
- Copy → "已复制" replaces "复制" for 1.2s.

Color fills, underline draws, icon swaps, and label swaps all demonstrate; a generic opacity change doesn't.

### The alive-page check

Hover through the whole page like a user: every interactive element should answer within a beat, and at least one interaction should be *memorable* (the signature micro-interaction — a magnetic button, a cursor-following reveal, a drag with momentum). One memorable interaction, not five competing ones.

Desktop-only flourishes (custom cursor, hover reveals) need declared touch behavior: tap toggles the reveal, or the affordance is always visible on touch.

### Form craft

- Validate on blur, not on every keystroke; success states are as visible as errors.
- The focused field is unambiguous: accent border + subtle ring, label stays visible (floating labels that trap their placeholder in the field on fill are a usability bug).
- Numbers/digits: `inputmode` set correctly; tabular-nums in the field so values don't wiggle.
