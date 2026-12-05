import { buildGridCss, HEADER_TITLELESS } from '../_shared/templateGrid'
import { atlasBackdropCss } from './atlasBackdropStyles'
import { atlasEditorCss } from './atlasEditorStyles'
import { atlasContactCss } from './atlasContactStyles'
import { atlasManagementCss } from './atlasManagementStyles'
import { atlasWipCss } from './atlasWipStyles'
import { atlasHeroCss } from './atlasHeroStyles'

// Atlas owns these overrides. Shared templates and the original grid stay untouched.
const grids = [2, 3, 4].map(columns => buildGridCss({
  cols: { base: 1, sm: 2, lg: 2, xl: columns }, neutralizeSpans: true,
}).replaceAll('#portfolio-start', `.at-root #portfolio-start .at-collection-layout[data-at-columns="${columns}"]`)).join('\n')

export const atlasCss = `
${atlasBackdropCss}
${atlasEditorCss}
${atlasContactCss}
${atlasWipCss}
.at-root {
  --at-paper: color-mix(in srgb, var(--bc-theme) 8%, #f4f3ed);
  --at-ink: #25291f; --at-muted: #606657; --at-line: #c9cdbf;
  --at-accent: color-mix(in oklch, var(--bc-theme) 16%, #d5f58b);
  --at-gutter: clamp(22px, 4.5vw, 80px);
  background: var(--at-paper); color: var(--at-ink); isolation: isolate;
  /* Pin measurement already preserves scroll; native anchoring would offset it twice. */
  overflow-anchor: none;
}
.at-root > .fixed[class~="-z-20"] { display: none; }
.at-root > .fixed:is([class~="z-[-1]"], [class~="-z-10"]) { opacity: .16; }
.at-root a:focus-visible, .at-root button:focus-visible, .at-root summary:focus-visible { outline: 2px solid currentColor; outline-offset: 5px; }
.at-root nav[class~="z-[9999]"] { background: color-mix(in srgb, var(--at-paper) 94%, transparent); backdrop-filter: blur(12px); }
.at-root nav[class~="z-[9999]"] a[href*="/login"] { color: var(--at-ink); }
/* Use one set of navigation controls; the full archive still has section links. */
.at-root button[class~="fixed"][class~="z-[60]"][class~="bottom-8"],
.at-root [class~="z-[100]"][class~="right-4"][class~="flex-col"] { display: none; }
.at-root .at-hero { padding: 124px var(--at-gutter) 42px; position: relative; z-index: 20; }
.at-root .at-cover-stage { position: relative; pointer-events: none; }
.at-root .at-cover-stage > .at-hero-layout { pointer-events: auto; }
.at-root [data-at-cover]:focus-within { opacity: 1 !important; transform: none !important; }
.at-root .at-hero-layout { max-width: 1840px; margin: auto; display: grid; grid-template-columns: minmax(0, 0.9fr) minmax(0, 1.4fr); gap: clamp(32px, 5vw, 86px); align-items: stretch; }
.at-root .at-profile { min-width: 0; display: flex; flex-direction: column; align-items: flex-start; justify-content: center; padding: 28px 0; gap: 24px; }
.at-root .at-avatar { flex-shrink: 0; }
.at-root .at-avatar > img, .at-root .at-avatar > div > div { width: 144px; height: 144px; border-radius: 50%; object-fit: cover; border: 4px solid var(--at-paper); box-shadow: 0 0 0 1px var(--at-line); }
.at-root .at-identity { min-width: 0; width: 100%; }
.at-root .at-identity h1 { font-size: clamp(44px, 5.4vw, 92px); letter-spacing: -.065em; font-weight: 600; line-height: 1.08; overflow-wrap: anywhere; }
.at-root .at-title-period { color: #73883b; }
.at-root .at-headline { margin-top: 12px; font-size: clamp(18px, 1.7vw, 25px); line-height: 1.5; color: var(--at-muted); overflow-wrap: anywhere; }
.at-root .at-about { width: 100%; max-width: 45ch; font-size: 14px; line-height: 1.8; }
.at-root .at-about summary { width: fit-content; cursor: pointer; color: var(--at-muted); }
.at-root .at-about p { margin-top: 12px; white-space: pre-line; overflow-wrap: anywhere; }
.at-root .at-hero-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 24px; }
.at-root .at-primary-link { display: inline-flex; gap: 28px; align-items: center; padding: 14px 20px; background: var(--at-accent); color: var(--at-ink); font-size: 13px; font-weight: 600; border-radius: var(--card-corner-radius, 0px); transition: transform .2s; }
.at-root .at-primary-link:hover { transform: translateY(-3px); }
.at-root .at-primary-link span { font-size: 20px; }
.at-root .at-text-link { display: inline-block; padding: 9px 0; border-bottom: 1px solid currentColor; font-size: 13px; white-space: nowrap; }
.at-root .at-social-links { display: flex; flex-wrap: wrap; gap: 12px 22px; font-size: 12px; color: var(--at-muted); }
.at-root .at-hero-media { position: relative; min-height: 430px; overflow: hidden; background: #242c20; border-radius: var(--editor-image-corner-radius, 0px); }
.at-root .at-hero-image { position: absolute; inset: 0; }
.at-root .at-hero-shade { position: absolute; inset: 0; pointer-events: none; background: #17291d; opacity: .16; }
.at-root .at-story-frame { position: fixed; top: 0; left: 0; z-index: 35; pointer-events: none; opacity: 0; border: 1px solid #73883b55; border-radius: var(--editor-image-corner-radius, 0px); transition: opacity .18s; }
.at-root .at-story-frame[data-at-following="true"] { transition: transform .22s ease-out, width .22s ease-out, height .22s ease-out, opacity .18s; }
.at-root .at-story-frame i { position: absolute; width: 17px; height: 17px; border-color: #73883b; border-style: solid; }
.at-root .at-story-frame i:nth-child(1) { top: -2px; left: -2px; border-width: 2px 0 0 2px; }
.at-root .at-story-frame i:nth-child(2) { top: -2px; right: -2px; border-width: 2px 2px 0 0; }
.at-root .at-story-frame i:nth-child(3) { bottom: -2px; right: -2px; border-width: 0 2px 2px 0; }
.at-root .at-story-frame i:nth-child(4) { bottom: -2px; left: -2px; border-width: 0 0 2px 2px; }
.at-root .at-story-preview-controls { position: fixed; right: max(22px, env(safe-area-inset-right)); bottom: max(20px, env(safe-area-inset-bottom)); z-index: 65; display: flex; flex-direction: column; align-items: flex-end; gap: 8px; max-width: calc(100vw - 44px); }
.at-root .at-story-preview { border: 1px solid var(--at-line); border-radius: 999px; background: var(--at-paper); color: var(--at-ink); padding: 12px 18px; min-height: 44px; font-size: 12px; }
.at-root .at-story-reduced-note { display: none; max-width: 260px; padding: 8px 12px; background: var(--at-paper); border: 1px solid var(--at-line); color: var(--at-muted); font-size: 11px; line-height: 1.5; }
.at-root:has(.at-card-motion[data-at-preview="true"]) :is(.at-owner-bar, .at-grid-settings) { display: none; }
.at-root .at-story-preview[aria-pressed="true"] { background: var(--at-ink); color: var(--at-paper); }
.at-root[data-at-story="motion"] .at-card-motion [id^="section-"] { overflow: visible; }
.at-root [data-at-story-surface="entry"] { position: relative; z-index: 2; background: var(--at-paper); box-shadow: -30px 0 60px #25291f12; }
.at-root [data-at-story-surface="content"], .at-root [data-at-story-surface="entry"] { transition: none !important; translate: none; rotate: none; scale: none; will-change: auto; }
.at-root[data-at-story="motion"] :is([data-at-story-surface="content"], [data-at-story-surface="entry"]) {
  transform: translate3d(calc(var(--at-entry-x, 0px) + var(--at-exit-x, 0px)), var(--at-entry-y, 0px), 0) !important;
  clip-path: inset(-18px max(-18px, calc(var(--at-exit-cut, 0%) - 18px)) -18px max(-18px, calc(var(--at-entry-cut, 0%) - 18px)));
}
/* The one horizontal episode needs room outside its grid while cards assemble. */
.at-root[data-at-story="motion"] [data-at-story-strip="true"] { clip-path: none; }
/* GSAP already scrubs opacity and visibility on the cards revealed by the strip. */
.at-root[data-at-story="motion"] [data-at-story-strip="true"] [id^="grid-"].grid > div { transition: none; }
.at-root [data-at-section-public="false"] { padding-inline: 0; }
.at-root[data-at-story="motion"] :is([data-at-story-surface="content"], [data-at-story-surface="entry"]):focus-within,
.at-root[data-at-story="motion"] [data-at-scene-active="true"] { transform: none !important; clip-path: none !important; }
.at-root [data-at-story-surface="card"] { position: relative; will-change: transform; }
.at-root .at-image { width: 100%; height: 100%; position: relative; overflow: hidden; }
.at-root .at-image > img { width: 100%; height: 100%; object-fit: cover; }
.at-root .at-image-placeholder { display: grid; place-content: center; justify-items: center; width: 100%; height: 100%; background-color: #303a2d; background-image: linear-gradient(#b6c69e10 1px, transparent 1px), linear-gradient(90deg, #b6c69e10 1px, transparent 1px); background-size: 30px 30px; color: #b5c79e; }
.at-root .at-image-placeholder svg { width: min(70%, 220px); }
.at-root .at-owner-bar { position: relative; max-width: 1840px; margin: 0 auto 20px; display: flex; justify-content: flex-end; z-index: 60; }
.at-root .at-design-menu { width: 100%; }
.at-root .at-design-menu > summary { width: fit-content; margin-left: auto; list-style: none; cursor: pointer; font-size: 12px; padding: 10px 15px; border: 1px solid var(--at-line); border-radius: 6px; }
.at-root .at-design-menu > summary::-webkit-details-marker { display: none; }
.at-root .at-design-menu > summary span { margin-left: 20px; }
.at-root .at-design-panel { display: flex; justify-content: flex-end; flex-wrap: wrap; gap: 12px; align-items: center; padding: 16px 0 4px; }
.at-root .at-design-panel > .relative { z-index: 30; color: #e5e5e5; }
.at-root .at-design-panel > [class~="flex-wrap"] { position: relative; z-index: 20; color: #e5e5e5; border-radius: 12px; padding: 12px; gap: 12px; }
.at-root .at-design-panel > a { font-size: 12px; padding: 10px; }
.at-root .at-extra-effects { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.at-root .at-extra-effects > span { color: var(--at-muted); font-size: 11px; }
.at-root .at-sheet { background: transparent; }
.at-root .at-card-motion [id^="section-"]:has(.prose) { background: color-mix(in srgb, var(--at-paper) 90%, transparent); }
.at-root .at-archive { padding: 26px var(--at-gutter) 32px; max-width: 2000px; margin: auto; scroll-margin-top: 100px; }
.at-root .at-archive-heading { display: flex; justify-content: space-between; align-items: center; gap: 20px; border-top: 1px solid var(--at-line); padding-top: 24px; margin-bottom: 20px; }
.at-root .at-archive-heading h2 { font-size: 26px; letter-spacing: -.04em; font-weight: 500; }
.at-root .at-count { font: 12px ui-monospace, monospace; vertical-align: top; display: inline-block; margin: 5px 0 0 10px; color: var(--at-muted); }
.at-root .at-chapters { display: flex; gap: 10px 24px; flex-wrap: wrap; margin-bottom: 16px; }
.at-root .at-chapters a { padding: 6px 0; font-size: 12px; color: var(--at-muted); }
.at-root .at-grid-controls { display: flex; justify-content: flex-end; flex-wrap: wrap; align-items: center; gap: 6px; margin-bottom: 22px; }
.at-root .at-grid-controls > span { font-size: 11px; color: var(--at-muted); margin: 0 6px; }
.at-root .at-grid-controls button:disabled { cursor: wait; opacity: .6; }
.at-root .at-grid-error { font-size: 13px; color: #a12824; text-align: right; margin: -10px 0 20px; }
.at-root .at-grid-controls button { font-size: 12px; padding: 9px 13px; border: 1px solid var(--at-line); border-radius: 4px; transition: background .15s; }
.at-root .at-grid-controls button[aria-pressed="true"] { background: var(--at-ink); border-color: var(--at-ink); color: var(--at-paper); }
.at-root #portfolio-start [id^="section-"] { scroll-margin-top: 115px; margin-bottom: 38px; }
.at-root #portfolio-start [class~="group/header"] { margin-bottom: 22px; }
.at-root #portfolio-start [class~="group/header"] h2 { font-size: clamp(20px, 2vw, 28px); font-weight: 500; letter-spacing: -.025em; }
.at-root ${HEADER_TITLELESS} { margin-bottom: 0; }
.at-root #portfolio-start .prose { padding-top: 12px; padding-bottom: 20px; }
.at-root #portfolio-start div[style*="card-corner-radius"].overflow-hidden { border: 0; box-shadow: none; }
/* Replace shared reveals only for image grids; keep the sortable transforms intact. */
.at-root .at-card-motion [id^="section-"]:has([id^="grid-"].grid) > .w-full > .transform-gpu,
.at-root .at-card-motion [id^="grid-"].grid > div > .break-inside-avoid > div {
  transform: none; translate: none; rotate: none; scale: none; opacity: 1; filter: none; transition: none; will-change: auto;
}
.at-root #portfolio-start .at-card-motion [id^="grid-"].grid > div > .break-inside-avoid > div > .overflow-hidden {
  transition-property: border-color, box-shadow;
  box-shadow: 0 7px 22px #25291f0d;
}
.at-root .at-card-motion [id^="grid-"].grid > div > .break-inside-avoid img { transition: none; }
.at-root .at-empty { padding: 40px 0; }
.at-root .at-empty p { font-size: 22px; margin-bottom: 16px; }
.at-root #contact { height: auto; min-height: 0; padding-top: 48px; padding-bottom: 48px; }
${grids}
@media (max-width: 1023px) {
  .at-root .at-grid-controls { justify-content: flex-start; }
  .at-root .at-hero-layout { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 26px; }
  .at-root .at-avatar > img, .at-root .at-avatar > div > div { width: 112px; height: 112px; }
  .at-root .at-hero-media { min-height: 380px; }
  .at-root .at-design-panel { justify-content: flex-start; }
}
@media (max-width: 639px) {
  .at-root .at-hero { padding-top: 100px; padding-bottom: 20px; }
  .at-root .at-hero-layout { grid-template-columns: 1fr; gap: 24px; }
  .at-root .at-profile { display: grid; grid-template-columns: 88px minmax(0, 1fr); align-items: center; padding: 8px 0 0; gap: 18px; }
  .at-root .at-avatar > img, .at-root .at-avatar > div > div { width: 88px; height: 88px; border-width: 3px; }
  .at-root .at-identity h1 { font-size: clamp(30px, 8vw, 48px); }
  .at-root .at-headline { margin-top: 6px; font-size: 16px; }
  .at-root .at-about, .at-root .at-hero-actions, .at-root .at-social-links { grid-column: 1 / -1; }
  .at-root .at-hero-media { min-height: 0; aspect-ratio: 16 / 10; }
  .at-root .at-archive { padding-top: 16px; }
  .at-root .at-archive-heading { margin-bottom: 16px; padding-top: 20px; }
  .at-root .at-owner-bar { margin-bottom: 14px; }
  .at-root .at-design-panel > div { max-width: 100%; }
  .at-root .at-design-panel [class~="right-0"][class~="w-[320px]"] { left: 0; right: auto; max-width: calc(100vw - 44px); }
  .at-root .at-design-panel [class~="w-[280px]"] { max-width: calc(100vw - 74px); }
  .at-root #contact { min-height: 0; padding-top: 40px; padding-bottom: 40px; }
}
@media (prefers-reduced-motion: reduce) {
  .at-root .at-hero * { animation: none !important; transition: none !important; }
  .at-root .at-story-frame { display: none; }
  .at-root .at-story-reduced-note { display: block; }
}
${atlasManagementCss}
${atlasHeroCss}
`
