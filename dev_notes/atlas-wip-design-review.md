# Atlas WIP design review — 2026-10-16

## Scope

- `SectionContainer` selects the Atlas presentation only for Atlas. Other templates retain the original WIP markup and dark editor.
- `AtlasWipTimeline` renders horizontal image cards or a vertical journal using existing titles, dates/ranges, descriptions, fonts, image URLs and project associations.
- Atlas colors, card corner settings, section motion and title visibility are reused. The duplicate outer WIP title is removed; owner section settings and section dragging remain available.
- Horizontal navigation measures actual card positions, supports native touch scrolling and keyboard arrows/Home/End, and respects reduced motion. No new scroll pin or wheel interception was added.
- The Atlas editor uses a native modal dialog, inherited theme variables, focus restoration/Escape behavior and a sticky save footer. Mobile fields use 16px text.
- Record creation/date edits reconcile the local Atlas list with the existing server ordering (`sort_order`, then `created_at`). Manual reorder updates local order metadata and rolls back on failure.
- No production DB schema, route or server action was changed in this task.

## Validation

- Full TypeScript check: passed (`tsc --noEmit --incremental false`).
- New presentation, dialog and CSS module ESLint: passed.
- Shared WIP component lint compared to the task-start backup: existing 11 errors / 5 warnings remain, with no additional rule-count failures. These include existing `any` and effect-state warnings.
- Browser: desktop horizontal/vertical layout, measured previous/next controls, owner editing and visitor control visibility checked.
- Local mock actions: edit, add, manual reorder and reload persistence checked. Preview data writes are confined to `scratch/atlas-preview`; operational data was not used for mutations.
- Narrow iframe viewport (390px frame, 332px usable width in this browser): no horizontal page/card overflow; modal and sticky save area fit; Escape closes the modal. Both layouts checked.
- Project CTA navigates to the existing `/project/:id` path. The isolated preview does not contain project routes, so the destination detail page was not tested there.
- Preview section settings restored byte-for-byte; temporary WIP test records removed. The `scenario=wip` preview provides four illustrative records without storing them in the DB.

Production build/deployment was not run for this presentation change. Prior Atlas motion behavior and production build artifacts were left intact.
