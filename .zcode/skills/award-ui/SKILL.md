---
name: award-ui
description: Build website UI to the award-winning bar (awwwards / Webby / FWA): concept-first design, then a scored self-review loop over typography, whitespace, visual hierarchy, color, motion, micro-interactions, responsiveness, and originality — fix the weakest dimensions, re-render, repeat until it passes. Use whenever the user asks to build or redesign any website, landing page, portfolio, hero section, product page, or asks for 获奖级 / awwwards级 / 高级感 / 惊艳 / 炫酷 / 好看的 UI — even if they never mention awards.
---

# Award-UI: build to the jury bar, then iterate until it passes

The bar: a site that a design jury would pause on. Not "flawless" — distinctive and executed with intent. Jury criteria in practice reduce to one question per viewport: **could a competent template have produced this?** If yes, it loses. Everything in this skill serves that question.

## Workflow

1. **Brief** — pin down subject, audience, and the page's single job.
2. **Concept** — one sentence of intent + a token system. Reject it if it reads generic.
3. **Build** — implement, meeting the quality floor.
4. **Review loop** — render, score 8 dimensions with `references/rubric.md`, fix the two weakest, re-render. This is the core of the skill; don't skip it.
5. **Deliver** — scorecard + signature decisions.

Read the reference files on demand — don't load them all up front:

| If you are… | Read |
|---|---|
| Designing type, spacing, hierarchy, or color | `references/visual-foundations.md` |
| Building animation or any interactive feedback | `references/motion-and-interaction.md` |
| Handling breakpoints, or hunting for a signature moment | `references/responsive-and-originality.md` |
| Scoring a review round | `references/rubric.md` (every round) |

For aesthetic direction and copywriting guidance, the `frontend-design` skill (if installed) complements this one — it goes deeper on avoiding templated aesthetics and writing interface copy.

## Step 1 — Brief

Determine three things before designing:

- **Subject**: what is this actually about? Its industry, materials, and vernacular are where distinctive visual choices come from. A site for a vinyl pressing plant must not look like one for a fintech app.
- **Audience**: who lands here, on what device, in what mood.
- **Job**: the one action or feeling the page must produce. One page, one job.

If the brief is vague, propose a concrete subject + audience + job and confirm — one short message, not a questionnaire. If the user gave real content (texts, images, data), use it; placeholder copy that could appear on any site makes the design generic no matter how good the CSS is.

## Step 2 — Concept and tokens

Write, in plain prose:

1. **One concept sentence**: "This site is ___" — a metaphor or point of view that every later decision serves. Example: *"a night-market stall: dense, warm, slightly loud, everything within reach"* — not *"a modern minimal landing page"* (that's a default, not a concept).
2. **The signature moment**: the one thing a visitor would describe to a colleague. Pick it now, spend boldness there, keep everything else quiet. See `references/responsive-and-originality.md` for a catalog of moment types.
3. **Token system**, as named values you will implement literally:
   - Color: 4–6 hex values with names (field / ink / brand / accent…), and where the accent is allowed.
   - Type: family + role per face, fluid `clamp()` scale, display tracking.
   - Space: a scale with contrast (small steps for UI, large jumps for sections).
   - Motion: duration budget + 2–3 easing curves, named.

**Anti-default check (before writing code):** for each token, ask *"if I ignored this brief, would I pick the same value?"* The known generated-page tells — warm cream + serif + terracotta accent; near-black + single acid-green; SaaS card kit (identical rounded cards, one radius, soft grey shadows); ALL-CAPS eyebrow labels, middle-dot meta strings, arrow-appended buttons; default blue/purple gradients — are legitimate for some briefs, but if your plan lands on one without the brief asking for it, revise that part and say what changed and why. Where the brief pins a direction, the brief's words always win.

## Step 3 — Build

Implement the tokens literally (don't drift mid-build). Quality floor, non-negotiable:

- Responsive down to ~375px with no horizontal scroll; fluid type via `clamp()`.
- `:focus-visible` styled as part of the design; keyboard-reachable interactions.
- `prefers-reduced-motion` respected (fade or nothing, never large travel).
- Body text contrast ≥ 4.5:1; no large low-contrast gray-on-dark blocks.
- Only `transform`/`opacity` animate; images keep aspect-ratio and don't reflow the page.

Depth for each craft area lives in the references — read them when working that area, not speculatively.

## Step 4 — Review loop (the core)

Run at least two rounds. Every round, same procedure:

1. **Render.** If a browser tool or skill is available (e.g. `browser-use:control-browser`), open the built page and screenshot at desktop (~1440×900) and mobile (~390×844). If not, do the closest available pass (static code review against the rubric) and say so in the scorecard.
2. **Score all 8 dimensions** 1–5 against `references/rubric.md`. Every score needs one line of *evidence* from the screenshot or code — a score without evidence is a guess.
3. **Fix the two lowest dimensions only.** Fixing everything at once thrashes the design; two targeted fixes per round keeps direction. Re-read the matching reference section before fixing.
4. **Re-render and re-score** the fixed dimensions. If a fix didn't move its score, it was the wrong fix — diagnose why before changing anything else.

Stop when **all 8 are ≥ 4**, or after 3 rounds, or when the same fix has failed twice — then report honestly where it stands.

Scorecard format (include it in the delivery message):

```text
Round 2  排版 4 · 留白 5 · 层级 4 · 色彩 4 · 动效 3→4 · 微交互 4 · 响应式 4 · 原创性 5   PASS
  动效: load sequence finished in 1.4s (over budget); stagger applied to 14 items
        → grouped into 3 clusters, capped total at 900ms
```

## Step 5 — Deliver

Close with:

- The final scorecard.
- 2–3 signature decisions worth knowing about (the concept, the signature moment, the boldest token).
- How to run it (file path, or command), and one line on what you'd do next with more time — juries and clients both ask.

If the user asks for "再优化 / 更高级 / 还是差点意思" afterwards, resume the loop at Step 4 rather than redesigning from scratch.
