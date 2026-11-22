# Visual foundations — typography, whitespace, hierarchy, color

Concrete craft for dimensions 1–4. Read the section you're working on; every value here is a starting point you can push once the concept calls for it.

## 1. Typography

### Scale and fluid sizing

Set a scale with dramatic jumps, delivered via `clamp()` so it breathes with the viewport:

```css
--text-xs:   clamp(0.69rem, 0.66rem + 0.15vw, 0.75rem);   /* labels, meta */
--text-sm:   clamp(0.81rem, 0.79rem + 0.1vw,  0.875rem);
--text-base: clamp(0.94rem, 0.92rem + 0.15vw, 1rem);      /* body */
--text-lg:   clamp(1.13rem, 1.08rem + 0.25vw, 1.25rem);
--text-xl:   clamp(1.5rem,  1.3rem + 1vw,      2rem);     /* section heads */
--text-display:  clamp(2.8rem, 1.8rem + 5vw, 7.5rem);     /* hero */
--text-mega:     clamp(4rem,   2rem + 10vw, 13rem);       /* giant numerals, kinetic type */
```

The jump from `--text-lg` to `--text-display` is where hierarchy lives. A "display" size under 40px on desktop is body text wearing a costume.

- Display tracking: `-0.02em` to `-0.045em` for large Latin text; never tracked-out ALL-CAPS display.
- Small labels (the only place caps belong, if anywhere): `+0.08em` or more, and earn them with size/opacity contrast.
- Body: `line-height: 1.6–1.75` (sans), `1.7–1.9` (serif), measure `45–75ch` Latin / ~35–40 characters CJK.

### CJK-specific rules (页面含中文时)

- Font stack: put the Latin face first so digits and Latin words render in it, CJK falls through to the Chinese face:
  ```css
  font-family: "Space Grotesk", "PingFang SC", "Noto Sans SC", "Microsoft YaHei", sans-serif;
  ```
- CJK body tolerates (and benefits from) slight positive tracking: `0.02–0.05em`. CJK display headings usually want *zero* or negative — test both at final size.
- Don't `text-align: justify` CJK without punctuation handling (`text-justify: inter-ideograph` support is inconsistent) — ragged right beats stretched punctuation.
- Line-height for CJK body: ≥ 1.8; CJK glyphs are square and dense, 1.6 reads cramped.
- 中英混排 punctuation: use proper full-width punctuation in CJK runs, half-width inside Latin runs; never mix 标点 mid-word.
- Bold hierarchy in CJK: weight jumps (400 → 700) work; faux-bold (browser-synthesized on fonts without a bold cut) looks broken — ensure the Chinese face actually has the weights you use, or load them.

### Type as image

When type is the hero, treat it as the visual element, not a delivery vehicle: stacked tight lines with mixed alignment, outlined text (`-webkit-text-stroke`), a variable-font axis animated on scroll or hover, a single word set vertically, numerals as texture. Use one such treatment per page — two competing type stunts cancel each other.

## 2. Whitespace

### Scale with contrast

```css
--space-1:  4px;   /* intra-component */
--space-2:  8px;
--space-3:  16px;  /* component padding */
--space-4:  24px;  /* between siblings */
--space-5:  40px;  /* between groups */
--space-6:  64px;
--space-7:  104px; /* between blocks */
--space-8:  clamp(96px, 10vw, 168px);  /* between sections */
--space-9:  clamp(128px, 14vw, 224px); /* before/after the signature moment */
```

The point is the *jumps*: within a card you use 1–3; between sections you jump to 7–9. If two adjacent gaps on screen differ by less than 2×, the page reads as evenly padded — the template tell.

### Rhythm rules

- Gap grows with semantic distance: nested < siblings < groups < sections. When in doubt, double it.
- The hero gets ≥ 40% empty viewport. Air around the dominant element is what makes it dominant.
- One dense moment somewhere (a data strip, a footer index, an editorial grid) so the airy moments mean something. Uniform airiness is as template as uniform density.
- Alignment per section is a choice: a centered manifesto, a hard-left editorial column, a right-aligned pull quote — variety in alignment is free composition.
- Never fill reserved space with decoration. If a region is empty, let it be empty; emptiness frames the thing next to it.

## 3. Visual hierarchy

### One dominant per viewport

Before building each section, state its dominant element. Then make it win decisively:

- Scale: dominant is ≥ 2× anything competing with it; the full range from weakest to strongest spans ≥ 5×.
- Channel combination: hierarchy = size × color × position × weight. A heading that only gets `font-weight: 700` at the same size as its neighbors isn't a heading.
- The giant-numeral pattern works because of the contrast: `--text-mega` numeral with `--text-xs` label. Respect the gap — a "giant" number at 48px with a 14px label is just text.

### Engineered reading path

- Viewers Z-scan by default. Break the scan at least once per page: an offset column, a full-bleed media moment, a rotated or vertical element, a scale break.
- Depth discipline: ≤ 3 layers (content / chrome / overlay). Cards with stacked soft shadows read as SaaS kit; prefer flat surfaces separated by space and one hairline where separation carries meaning.
- Squint test is the arbiter: blur your screenshot; if everything blurs equally, nothing leads.

## 4. Color

### Structure

- Field (background) → Ink (text) → Brand (identity surfaces, large elements) → Accent (must-be-found moments). Four named values minimum, six maximum.
- Accent budget: < 10% of any viewport. When the accent is everywhere, nothing is findable. Count its uses in the screenshot — over budget, remove from the two least important.
- Build the palette from the subject: a ceramics studio gets kiln and glaze tones, not Tailwind slate. A concrete way in: pick one material or scene from the subject's world, extract 2 colors from a real photo of it, and build the neutrals around those.
- 60-30-10 is a sanity check, not a rule; a monochrome page with one red moment is a valid palette.

### Discipline

- Text ≥ 4.5:1, large text ≥ 3:1. Check the smallest, dimmest text on its actual background — meta labels on tinted surfaces are where contrast dies.
- Dark surfaces step by lightness (e.g. `#111 → #1a1a1a → #242424`), not by borders; borders as the only separator reads wireframe.
- On dark backgrounds, desaturate the brand hue slightly and raise its lightness for text use — pure saturated hues vibrate against dark fields.
- Gradients: only when they model something (light, depth, material). A gradient that just decorates a hero is a default choice.
- Craft details that cost nothing: styled `::selection`, `color-scheme: dark` so form controls match, `accent-color` for checkboxes/radios.

### Dark-mode pair check

If the page is dark: verify the *body* text isn't 50–60% white (common "subtle gray" failure — it fails 4.5:1 and reads murky), and that the accent still pops without being neon.
