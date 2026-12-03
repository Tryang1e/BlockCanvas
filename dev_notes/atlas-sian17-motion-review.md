# sian17 Atlas motion regression — 2026-10-20

## Reproduction

The earlier Tryangle fixture used `effect: none`, so it did not cover sian17's saved `floating_blocks` background. A separate read-only snapshot of sian17's published portfolio now drives `scratch/atlas-preview/?creator=sian17`: 7 sections, 12 projects, 3 WIP records, 2 desktop columns. Existing Tryangle fixtures/settings remain intact. No database writes or production route changes.

Browser verification used the actual `prefers-reduced-motion: no-preference` environment without the `motion=1` QA override. The production Atlas components render in the isolated preview.

## Confirmed issues and fixes

1. **Selected background nearly invisible:** white floating blocks peak at opacity .15, then Atlas applied parent opacity .16 (combined .024) on light paper. Atlas-scoped overrides give this effect theme-colored ink, visible outlines and parent opacity 1, behind content at z-index 0. Other templates and the selected effect remain unchanged.
2. **Contact played before the card arrived:** the independent Contact ScrollTrigger was refreshed before the story recreated its upstream pinned grid. Measured start/end missed approximately 440 px of pin spacing. Setting `refreshPriority: -1` measures Contact after those pins. The trigger now follows the card surface rather than its earlier heading.
3. **Contact highlight traveled outside the card:** CSS `translateX(110%)` was retained as an x pixel offset alongside GSAP's xPercent. The end transform contained both `translate(110%, 0%)` and `translate(517.22px, 0px)`. Removed the CSS translation; GSAP now owns movement and visibility, with an opacity-0 static fallback.
4. **Hero outline retained dash gaps:** use a solid SVG stroke as its resting state; the entrance supplies temporary dash values and clears them on completion. The image's size/transform is unchanged.

## Evidence

- Before Contact ordering fix, at scrollY 6448 with card top 511 and viewport height 921: start 5670, end 6223, progress 1 (already finished below the middle of the viewport).
- After fix at the same position: start 6111, end 6664, progress .609; highlight xPercent 24.07. After settling, card top 558.3 maps to progress .524 and highlight xPercent 5.37, visibly crossing the image. Temporary DOM measurement instrumentation was removed.
- Floating blocks have a 31.884 s infinite loop, parent opacity 1, with changing transforms while `data-at-story="motion"` is active.
- WIP layout/direction changes produce intermediate card transforms/opacity, retain all 3 unique records, and release temporary height/styles on completion. Verified desktop and narrow mobile iframe.
- Mobile usable width 329 px: document scrollWidth 329, contact card fits, no horizontal page overflow; completed hero stroke is solid (`stroke-dasharray: none`).
- Full TypeScript check (`tsc --noEmit --incremental false`) and ESLint for the five changed Atlas files passed. No production build/deployment performed.

Screenshots: `scratch/atlas-review/sian17-20261020/contact.jpg`, `contact-mid-scroll.jpg`, `wip.jpg`.

## Refresh background mismatch — user chose the saved floating blocks

- Reproduced on a full reload: the first HTML showed `data-at-ambient="true"` (Atlas grid with mint/blue lights), with zero shared blocks and no story initialization. After hydration it became `false`, with 15 floating blocks and story motion active.
- Cause: the background hook used `true` as the server snapshot for reduced motion. The backdrop interpreted the provisional safety value as a confirmed accessibility preference, briefly selecting a different background.
- The media snapshot is now `null` until the browser resolves it. Motion remains disabled while unresolved, but the accessibility fallback is selected only for a confirmed reduced-motion preference. Normalizing the saved effect name also makes the first render consistent with the effect listener.
- Verified immediately after reload: ambient `false`, display `none`, zero blocks while the selected renderer loads. After hydration: ambient still `false`, 15 visible floating blocks, story `motion`, two story pin spacers. After scrolling to WIP, the same background remains active and block transforms continue changing.
- Pause hides the shared background while keeping story motion active and never revealing the grid fallback. Restored playback after testing.
- Scoped ESLint and full TypeScript check passed. No DB, route, shared effect renderer or story animation changes.
