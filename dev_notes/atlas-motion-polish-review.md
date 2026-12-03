# Atlas motion polish — 2026-10-17

## Scope

- The template's profile introduction is always visible instead of a details/summary accordion.
- WIP layout changes animate card positions and container height for 480 ms; direction and reorder changes use 420 ms. The same keyed entries and existing save callbacks remain in use.
- Hero identity elements receive a small entrance and the banner frame draws in. Banner image sizing and existing cover handoff are unchanged.
- Contact adds a nested scroll reveal, expanding rule, portrait movement and a passing highlight. The outer section handoff and inner pointer tilt retain separate transform owners.
- Background controls honor system reduced motion by default, but expose an explicit visitor play/pause choice stored for the tab. This override affects the background only. Atlas falls back to its lightweight backdrop when the shared renderer suppresses an effect for reduced motion or mobile.
- No database, server actions or production routes were changed in this task.

## Root cause

In the actual preview browser, `prefers-reduced-motion: reduce` was enabled. Previous Atlas CSS stopped background animation and hid the only playback control. Global reduced-motion rules also force a single near-zero-duration animation. Explicit Atlas background play now restores its own loop duration/count without overriding section-motion accessibility preferences.

## Verification

- Full `tsc --noEmit --incremental false`: passed.
- ESLint on the ten modified/new Atlas implementation and style files: passed.
- Separate read-only regression review found no definite new defect in background lifecycle or WIP transitions.
- Local isolated preview, desktop 1280 × 800: introduction is a visible DIV; hero image transform remains `none`.
- WIP rapid horizontal/vertical and ascending/descending switches: four unique fixture records retain correct order. Intermediate transforms/opacity and transition state are observable; completed cards return to opacity 1 / transform none and the container releases its temporary height. No document horizontal overflow.
- Contact reveal and rule move from intermediate transforms to aligned/fully drawn state. Final business-card layout visually inspected and captured.
- Narrow iframe preview (390 CSS-pixel frame, 332 usable content pixels in this browser): introduction visible, contact card fits, WIP reverse order retains all four records and transitions settle without horizontal document overflow.
- Actual system-reduced environment, without the QA motion parameter: play starts the background loop at 18 s; prior verification also confirmed pause freezes transforms and the visitor choice survives reload.

Normal-motion hero/WIP/Contact checks use the preview-only `motion=1` emulation because this browser has system reduced motion enabled. Preview WIP and introduction content are fixture examples, not database writes. No production build or deployment was performed for this polish.

Screenshot: `scratch/atlas-review/motion-20261017/atlas-contact.jpg`.
