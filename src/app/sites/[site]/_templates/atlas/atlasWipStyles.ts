export const atlasWipCss = `
.at-root [data-at-wip-header="visitor"] { display: none; }
.at-root [data-at-wip-header="owner"] { margin-bottom: 0; }
.at-root .at-wip { width: 100%; min-width: 0; padding: clamp(24px, 4vw, 54px) 0; color: var(--at-ink); }
.at-root .at-wip-header { display: flex; align-items: flex-end; justify-content: space-between; flex-wrap: wrap; gap: 22px 32px; padding-bottom: 24px; margin-bottom: 28px; border-bottom: 1px solid var(--at-line); }
.at-root .at-wip-heading { min-width: 0; flex: 1 1 260px; }
.at-root .at-wip-eyebrow { display: flex; align-items: center; gap: 9px; margin-bottom: 12px; color: var(--at-muted); font-size: 9px; font-weight: 600; letter-spacing: .13em; line-height: 1.5; }
.at-root .at-wip-eyebrow i { display: block; width: 6px; height: 6px; background: var(--at-ink); }
.at-root .at-wip-heading-row { display: flex; align-items: center; gap: 12px; }
.at-root .at-wip-heading h2 { min-width: 0; margin: 0; font-size: clamp(25px, 2.5vw, 35px); font-weight: 500; letter-spacing: -.055em; line-height: 1.25; overflow-wrap: anywhere; }
.at-root .at-wip-count { display: inline-flex; align-items: center; justify-content: center; flex: none; min-width: 28px; height: 28px; padding: 0 7px; border: 1px solid var(--at-line); color: var(--at-muted); font-size: 10px; font-variant-numeric: tabular-nums; border-radius: 50%; }
.at-root .at-wip-toolbar { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; max-width: 100%; }
.at-root .at-wip-toggle { display: flex; align-items: stretch; padding: 2px; border: 1px solid var(--at-line); border-radius: var(--card-corner-radius, 0px); }
.at-root .at-wip-toggle button { display: inline-flex; justify-content: center; align-items: center; gap: 6px; min-width: 58px; min-height: 44px; padding: 8px 11px; border: 0; border-radius: max(0px, calc(var(--card-corner-radius, 0px) - 2px)); color: var(--at-muted); background: transparent; font-size: 11px; white-space: nowrap; }
.at-root .at-wip-toggle button[aria-pressed="true"] { color: var(--at-paper); background: var(--at-ink); }
.at-root .at-wip :is(button, input) { font-family: inherit; }
.at-root .at-wip button { cursor: pointer; touch-action: manipulation; transition: background-color .18s ease, color .18s ease, border-color .18s ease; }
.at-root .at-wip button:disabled { opacity: .35; cursor: default; }
.at-root .at-wip :is(button, input, ol):focus-visible { outline: 2px solid var(--at-ink); outline-offset: 4px; }
.at-root .at-wip-icon-button { display: inline-flex; align-items: center; justify-content: center; flex: none; min-width: 44px; min-height: 44px; padding: 10px; border: 1px solid transparent; color: var(--at-muted); background: transparent; border-radius: var(--card-corner-radius, 0px); }
.at-root .at-wip-add { display: inline-flex; justify-content: center; align-items: center; gap: 9px; min-height: 48px; padding: 10px 16px; border: 1px solid transparent; border-radius: var(--card-corner-radius, 0px); color: var(--at-ink); background: var(--at-accent); font-size: 12px; font-weight: 600; white-space: nowrap; }
.at-root .at-wip-heading-editor { display: flex; align-items: center; gap: 4px; max-width: 560px; }
.at-root .at-wip-heading-editor input { flex: 1; min-width: 0; width: 100%; min-height: 44px; padding: 7px 0; border: 0; border-bottom: 1px solid var(--at-ink); color: var(--at-ink); background: transparent; font-size: 24px; letter-spacing: -.04em; }
.at-root .at-wip-body { min-width: 0; overflow-anchor: none; }
.at-root .at-wip-body[data-transitioning="true"] { overflow: clip; }
.at-root .at-wip .at-wip-body[data-transitioning="true"] .at-wip-list { scroll-snap-type: none; }
.at-root .at-wip[data-layout="horizontal"] .at-wip-body[data-transitioning="true"] .at-wip-list { overflow-y: hidden; }
.at-root .at-wip-list { position: relative; list-style: none; margin: 0; padding: 0 0 16px; }
.at-root .at-wip[data-layout="horizontal"] .at-wip-list { display: flex; align-items: stretch; gap: 24px; overflow-x: auto; overscroll-behavior-x: contain; scroll-snap-type: x proximity; scrollbar-width: thin; scrollbar-color: var(--at-line) transparent; }
.at-root .at-wip[data-layout="horizontal"] .at-wip-item { flex: 0 0 clamp(340px, 27vw, 380px); width: clamp(340px, 27vw, 380px); display: flex; flex-direction: column; scroll-snap-align: start; }
.at-root .at-wip-item { position: relative; min-width: 0; }
.at-root .at-wip-meta { position: relative; display: flex; align-items: baseline; gap: 14px; min-height: 45px; padding-bottom: 21px; color: var(--at-muted); font-size: 11px; line-height: 1.6; font-variant-numeric: tabular-nums; }
.at-root .at-wip-index { font-size: 10px; color: var(--at-ink); }
.at-root .at-wip-period { overflow-wrap: anywhere; }
.at-root .at-wip[data-layout="horizontal"] .at-wip-meta::after { content: ''; position: absolute; left: 0; right: -24px; bottom: 8px; height: 1px; background: var(--at-line); }
.at-root .at-wip[data-layout="horizontal"] .at-wip-item:last-child .at-wip-meta::after { right: 0; }
.at-root .at-wip-marker { position: absolute; z-index: 1; left: 0; bottom: 5px; width: 7px; height: 7px; border: 1px solid var(--at-ink); background: var(--at-accent); }
.at-root .at-wip-card { min-width: 0; flex: 1; display: flex; flex-direction: column; overflow: hidden; border: 1px solid var(--at-line); border-radius: var(--card-corner-radius, 0px); background: color-mix(in srgb, var(--at-paper) 86%, white); }
.at-root .at-wip-media { position: relative; width: 100%; aspect-ratio: 16 / 10; flex: none; overflow: hidden; background: color-mix(in srgb, var(--at-accent) 20%, var(--at-paper)); }
.at-root .at-wip-media img { width: 100%; height: 100%; display: block; object-fit: cover; }
.at-root .at-wip-media-fallback { display: flex; flex-direction: column; gap: 10px; align-items: center; justify-content: center; height: 100%; padding: 20px; color: var(--at-muted); font-size: 11px; }
.at-root .at-wip-copy { min-width: 0; display: flex; flex-direction: column; align-items: flex-start; gap: 14px; flex: 1; padding: 22px; }
.at-root .at-wip-copy h3 { margin: 0; font-size: 20px; font-weight: 500; letter-spacing: -.035em; line-height: 1.4; overflow-wrap: anywhere; }
.at-root .at-wip-description { margin: 0; color: var(--at-muted); font-size: 13px; line-height: 1.85; white-space: pre-wrap; overflow-wrap: anywhere; }
.at-root .at-wip-card[data-has-media="false"] .at-wip-copy { min-height: 250px; padding-top: 28px; background: linear-gradient(140deg, color-mix(in srgb, var(--at-accent) 22%, transparent), transparent 70%); }
.at-root .at-wip-project { display: inline-flex; justify-content: space-between; align-items: center; gap: 16px; max-width: 100%; min-height: 44px; margin-top: auto; padding: 12px 0 6px; border: 0; border-bottom: 1px solid var(--at-line); background: transparent; color: var(--at-ink); text-align: left; font-size: 11px; line-height: 1.6; }
.at-root .at-wip-project span { min-width: 0; overflow-wrap: anywhere; }
.at-root .at-wip-project svg { flex: none; }
.at-root .at-wip-item-tools { display: flex; align-items: center; gap: 4px; margin: 0 16px; padding: 5px 0; border-top: 1px solid var(--at-line); }
.at-root .at-wip-edit { display: inline-flex; align-items: center; gap: 7px; min-height: 44px; padding: 8px; background: transparent; color: var(--at-muted); font-size: 11px; }
.at-root .at-wip-order { display: flex; margin-left: auto; }
.at-root .at-wip-navigation { display: flex; align-items: center; justify-content: space-between; gap: 20px; padding-top: 14px; color: var(--at-muted); font-size: 10px; }
.at-root .at-wip-navigation > div { display: flex; gap: 7px; }
.at-root .at-wip-navigation .at-wip-icon-button { border-color: var(--at-line); }
.at-root .at-wip-empty { display: flex; flex-direction: column; align-items: flex-start; gap: 18px; padding: clamp(24px, 4vw, 48px); border: 1px solid var(--at-line); border-radius: var(--card-corner-radius, 0px); background: color-mix(in srgb, var(--at-accent) 14%, var(--at-paper)); }
.at-root .at-wip-empty-mark { display: grid; place-items: center; width: 38px; height: 38px; border: 1px solid var(--at-line); color: var(--at-ink); font-size: 23px; }
.at-root .at-wip-empty p { margin: 0; font-size: 15px; line-height: 1.6; color: var(--at-muted); }
.at-root .at-wip[data-layout="vertical"] .at-wip-item { display: grid; grid-template-columns: 155px minmax(0, 1fr); gap: 32px; padding-bottom: 28px; }
.at-root .at-wip[data-layout="vertical"] .at-wip-meta { display: flex; flex-direction: column; justify-content: flex-start; align-items: flex-start; gap: 7px; padding: 7px 26px 0 0; border-right: 1px solid var(--at-line); }
.at-root .at-wip[data-layout="vertical"] .at-wip-marker { left: auto; right: -4px; top: 13px; bottom: auto; }
.at-root .at-wip[data-layout="vertical"] .at-wip-card { display: grid; grid-template-columns: minmax(0, .85fr) minmax(0, 1fr); align-items: start; }
.at-root .at-wip[data-layout="vertical"] .at-wip-copy { min-height: 100%; padding: clamp(20px, 2.4vw, 32px); }
.at-root .at-wip[data-layout="vertical"] .at-wip-card[data-has-media="false"] { grid-template-columns: minmax(0, 1fr); }
.at-root .at-wip[data-layout="vertical"] .at-wip-card[data-has-media="false"] .at-wip-copy { min-height: 140px; }
.at-root .at-wip[data-layout="vertical"] .at-wip-item-tools { grid-column: 1 / -1; }
.at-root .at-wip[data-layout="vertical"] .at-wip-media { height: auto; min-height: 0; align-self: start; }
.at-root .at-wip-sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
@media (hover: hover) {
  .at-root .at-wip-icon-button:not(:disabled):hover, .at-root .at-wip-edit:not(:disabled):hover { background: color-mix(in srgb, var(--at-accent) 45%, transparent); color: var(--at-ink); }
  .at-root .at-wip-add:not(:disabled):hover { border-color: var(--at-ink); }
  .at-root .at-wip-toggle button:not(:disabled):not([aria-pressed="true"]):hover { background: color-mix(in srgb, var(--at-accent) 30%, transparent); color: var(--at-ink); }
  .at-root .at-wip-project:hover { border-color: var(--at-ink); }
}
@media (max-width: 899px) {
  .at-root .at-wip[data-layout="vertical"] .at-wip-item { grid-template-columns: 120px minmax(0, 1fr); gap: 24px; }
  .at-root .at-wip[data-layout="vertical"] .at-wip-card { grid-template-columns: minmax(0, 1fr); }
  .at-root .at-wip[data-layout="vertical"] .at-wip-media { height: auto; min-height: 0; }
}
@media (max-width: 639px) {
  .at-root .at-wip-header { gap: 20px; padding-bottom: 20px; margin-bottom: 24px; }
  .at-root .at-wip-heading { flex-basis: 100%; }
  .at-root .at-wip-toolbar { width: 100%; gap: 8px; }
  .at-root .at-wip-toggle button { min-width: 52px; padding-inline: 8px; }
  .at-root .at-wip[data-layout="horizontal"] .at-wip-list { gap: 16px; }
  .at-root .at-wip[data-layout="horizontal"] .at-wip-item { flex-basis: min(340px, calc(100% - 22px)); width: min(340px, calc(100% - 22px)); }
  .at-root .at-wip[data-layout="horizontal"] .at-wip-meta::after { right: -16px; }
  .at-root .at-wip-copy { padding: 20px; }
  .at-root .at-wip[data-layout="vertical"] .at-wip-item { display: block; padding: 0 0 24px 17px; border-left: 1px solid var(--at-line); }
  .at-root .at-wip[data-layout="vertical"] .at-wip-meta { flex-direction: row; align-items: baseline; gap: 12px; min-height: 0; padding: 0 0 14px; border: 0; }
  .at-root .at-wip[data-layout="vertical"] .at-wip-marker { right: auto; left: -21px; top: 5px; }
  .at-root .at-wip[data-layout="vertical"] .at-wip-copy { min-height: 0; }
  .at-root .at-wip-item-tools { margin-inline: 10px; }
  .at-root .at-wip-heading-row { gap: 8px; }
}
/* The editor is portalled; its explicit Atlas marker provides the same isolation. */
[data-wip-dialog="atlas"].at-wip-modal { width: min(560px, calc(100% - 32px)); max-width: none; max-height: min(90dvh, 820px); margin: auto; padding: 0; overflow: hidden; border: 1px solid var(--at-line, #c9cdbf); border-radius: var(--card-corner-radius, 8px); background: var(--at-paper, #f4f3ed); color: var(--at-ink, #25291f); text-align: left; box-shadow: 0 24px 80px #15200e40; }
[data-wip-dialog="atlas"].at-wip-modal[open] { display: flex; flex-direction: column; }
[data-wip-dialog="atlas"]::backdrop { background: #17201580; backdrop-filter: blur(5px); }
[data-wip-dialog="atlas"] .at-wip-modal-header { flex: none; padding: 18px 24px; background: var(--at-paper, #f4f3ed); border-color: var(--at-line, #c9cdbf); }
[data-wip-dialog="atlas"] .at-wip-modal-header h3 { color: var(--at-ink, #25291f); font-size: 18px; font-weight: 500; }
[data-wip-dialog="atlas"] .at-wip-modal-header span { border-radius: 0; background: var(--at-accent, #d5f58b); border: 1px solid var(--at-line, #c9cdbf); }
[data-wip-dialog="atlas"] .at-wip-modal-header button { display: grid; place-items: center; min-width: 44px; min-height: 44px; color: var(--at-ink, #25291f); }
[data-wip-dialog="atlas"] .at-wip-form { flex: 1; min-height: 0; overflow-y: auto; padding: 24px 24px 0; background: var(--at-paper, #f4f3ed); scrollbar-width: thin; scrollbar-color: var(--at-line, #c9cdbf) transparent; }
[data-wip-dialog="atlas"] .at-wip-form > p { color: var(--at-muted, #606657); line-height: 1.7; }
[data-wip-dialog="atlas"] .at-wip-form > p span { color: var(--at-ink, #25291f); font-weight: 500; }
[data-wip-dialog="atlas"] .at-wip-form label { color: var(--at-ink, #25291f); font-weight: 500; }
[data-wip-dialog="atlas"] .at-wip-form :is(input, textarea, select) { min-height: 44px; border: 1px solid var(--at-line, #c9cdbf); border-radius: 4px; background: color-mix(in srgb, var(--at-paper, #f4f3ed) 50%, white); color: var(--at-ink, #25291f); font-size: 13px; font-weight: 400; color-scheme: light; }
[data-wip-dialog="atlas"] .at-wip-form :is(input, textarea)::placeholder { color: var(--at-muted, #606657); opacity: .8; }
[data-wip-dialog="atlas"] .at-wip-form textarea { min-height: 120px; height: auto; resize: vertical; }
[data-wip-dialog="atlas"] .at-wip-form option { color: var(--at-ink, #25291f); background: var(--at-paper, #f4f3ed); }
[data-wip-dialog="atlas"] :is(button, input, textarea, select):focus-visible { outline: 2px solid var(--at-ink, #25291f); outline-offset: 2px; }
[data-wip-dialog="atlas"] .at-wip-modal-footer { position: sticky; bottom: 0; z-index: 2; padding: 16px 0; margin-top: 24px; background: var(--at-paper, #f4f3ed); border-color: var(--at-line, #c9cdbf); box-shadow: 0 -9px 12px var(--at-paper, #f4f3ed); }
[data-wip-dialog="atlas"] .at-wip-modal-footer button { min-height: 44px; padding: 10px 20px; color: var(--at-muted, #606657); font-weight: 500; }
[data-wip-dialog="atlas"] .at-wip-modal-footer button[type="submit"] { border: 1px solid transparent; border-radius: var(--card-corner-radius, 0px); background: var(--at-accent, #d5f58b); color: var(--at-ink, #25291f); }
@media (max-width: 639px) {
  [data-wip-dialog="atlas"].at-wip-modal { width: calc(100% - 24px); max-height: calc(100dvh - 24px); }
  [data-wip-dialog="atlas"] .at-wip-modal-header { padding: 12px 18px; }
  [data-wip-dialog="atlas"] .at-wip-form { padding: 20px 18px 0; }
  [data-wip-dialog="atlas"] .at-wip-form :is(input, textarea, select) { font-size: 16px; }
  [data-wip-dialog="atlas"] .at-wip-form > .grid-cols-2 { grid-template-columns: minmax(0, 1fr); }
}
@media (prefers-reduced-motion: reduce) {
  .at-root .at-wip *, [data-wip-dialog="atlas"] * { animation: none !important; transition: none !important; scroll-behavior: auto !important; }
}
`
