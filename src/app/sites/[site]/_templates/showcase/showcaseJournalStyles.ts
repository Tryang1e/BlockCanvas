/** Chronological records share a datum line in both photo and compact views. */
export const showcaseJournalCss = `
  .sc-root .sc-journal-host { width: 100%; min-width: 0; }
  .sc-root .sc-journal { --sc-journal-line: #c9c4b630; --sc-journal-date-width: clamp(112px, 14vw, 184px); --sc-journal-gap: clamp(36px, 4vw, 64px); --sc-journal-axis: calc(var(--sc-journal-date-width) + var(--sc-journal-gap) / 2); background: transparent; color: var(--sc-ink, #ece6dc); padding: 36px 0 64px; }
  .sc-root .sc-journal-header { position: relative; display: flex; align-items: flex-end; justify-content: space-between; gap: 28px; flex-wrap: wrap; padding: 0 0 30px; margin-bottom: clamp(36px, 5vw, 72px); }
  .sc-root .sc-journal-rule { position: absolute; left: 0; right: 0; bottom: 0; height: 1px; background: var(--sc-journal-line); transform-origin: left; }
  .sc-root .sc-journal-heading { min-width: 0; max-width: 100%; }
  .sc-root .sc-journal-eyebrow { display: block; font-size: 10px; letter-spacing: .12em; color: #aaa596; margin-bottom: 18px; }
  .sc-root .sc-journal-heading-row { display: flex; align-items: center; gap: 16px; min-width: 0; }
  .sc-root .sc-journal-heading-row h2 { margin: 0; font: 400 clamp(32px, 4.6vw, 68px)/1.1 Georgia, 'Times New Roman', serif; letter-spacing: -.04em; overflow-wrap: anywhere; }
  .sc-root .sc-journal-count { align-self: flex-start; font: 400 14px/1.5 Georgia, serif; color: #aba797; padding-top: 5px; }
  .sc-root .sc-journal-heading:has(h2.sr-only) { display: flex; align-items: center; gap: 18px; min-height: 40px; }
  .sc-root .sc-journal-heading:has(h2.sr-only) .sc-journal-eyebrow { margin: 0; }
  .sc-root .sc-journal-heading:has(h2.sr-only) .sc-journal-count { padding: 0; align-self: auto; }
  .sc-root .sc-journal-toolbar, .sc-root .sc-journal-control, .sc-root .sc-journal-item-tools, .sc-root .sc-journal-order { display: flex; align-items: center; flex-wrap: wrap; }
  .sc-root .sc-journal-toolbar { gap: 12px 24px; }
  .sc-root .sc-journal-control { gap: 3px; border-bottom: 1px solid var(--sc-journal-line); }
  .sc-root .sc-journal-control button { min-height: 40px; padding: 8px 9px; font-size: 11px; color: #aaa596; border-bottom: 1px solid transparent; }
  .sc-root .sc-journal-control button[aria-pressed="true"] { color: var(--sc-ink, #ece6dc); border-color: #cbbba0; }
  .sc-root .sc-journal :where(button):disabled { opacity: .35; cursor: default; }
  .sc-root .sc-journal :where(button, a):focus-visible { outline: 2px solid #bba88d; outline-offset: 4px; }
  .sc-root .sc-journal-add { display: inline-flex; align-items: center; gap: 9px; min-height: 40px; padding: 10px 0; font-size: 12px; }
  .sc-root .sc-journal-heading-editor { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .sc-root .sc-journal-heading-editor input { min-width: 0; max-width: 100%; width: min(420px, 62vw); background: transparent; border: 0; border-bottom: 1px solid #bba88d; color: inherit; padding: 10px 0; font-size: 24px; }
  .sc-root .sc-journal-list { position: relative; list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 0; }
  .sc-root .sc-journal-list::before, .sc-root .sc-journal-list::after { content: ''; position: absolute; top: 28px; bottom: 24px; left: var(--sc-journal-axis); width: 1px; pointer-events: none; }
  .sc-root .sc-journal-list::before { background: var(--sc-journal-line); }
  .sc-root .sc-journal-list::after { background: #bba88d99; transform: scaleY(var(--sc-journal-progress, 1)); transform-origin: top; }
  .sc-root .sc-journal-item { display: grid; grid-template-columns: var(--sc-journal-date-width) minmax(0, 1fr); column-gap: var(--sc-journal-gap); position: relative; min-width: 0; padding: 0 0 clamp(44px, 5vw, 80px); }
  .sc-root .sc-journal-item:last-child { padding-bottom: 0; }
  .sc-root .sc-journal-item.is-dragging { opacity: .4; }
  .sc-root .sc-journal-item.is-drop-target::before { content: ''; position: absolute; inset: -16px 0 auto; height: 2px; background: #bba88d; }
  .sc-root .sc-journal-node { position: absolute; z-index: 1; top: 24px; left: calc(var(--sc-journal-axis) - 4px); display: grid; place-items: center; width: 9px; height: 9px; border: 1px solid #a69d89; border-radius: 50%; background: var(--sc-paper, #0c0c0b); }
  .sc-root .sc-journal-node i { width: 3px; height: 3px; border-radius: 50%; background: #d6c7aa; opacity: var(--sc-entry-focus, 1); }
  .sc-root .sc-journal-meta { position: sticky; top: 138px; align-self: start; display: flex; flex-direction: column; align-items: flex-start; gap: 13px; min-width: 0; padding: 20px 0 0; }
  .sc-root .sc-journal-period { font-size: clamp(11px, 1.1vw, 13px); line-height: 1.8; font-variant-numeric: tabular-nums; color: #d2ccc0; overflow-wrap: anywhere; }
  .sc-root .sc-journal-index { display: flex; align-items: baseline; gap: 8px; font: 400 17px/1.2 Georgia, serif; color: #b1a791; opacity: calc(.45 + var(--sc-entry-focus, 1) * .55); }
  .sc-root .sc-journal-index > span { font: 400 8px/1.5 Arial, sans-serif; letter-spacing: .15em; color: #8c877b; }
  .sc-root .sc-journal-entry { position: relative; min-width: 0; width: 100%; padding: clamp(20px, 2.8vw, 42px); border: 1px solid var(--sc-journal-line); border-radius: 2px; background: #ece6dc03; }
  .sc-root .sc-journal-entry::before { content: ''; position: absolute; top: 28px; left: calc(var(--sc-journal-gap) / -2); width: calc(var(--sc-journal-gap) / 2); height: 1px; background: var(--sc-journal-line); pointer-events: none; }
  .sc-root .sc-journal-media { margin: 0; overflow: hidden; width: 100%; background: #ece6dc04; }
  .sc-root .sc-journal-image { display: block; width: 100%; height: auto; aspect-ratio: 16 / 9; max-height: 510px; object-fit: cover; }
  .sc-root .sc-journal-media-fallback { display: flex; align-items: center; gap: 12px; min-height: 86px; padding: 22px 0; color: #a5a091; border-top: 1px solid var(--sc-journal-line); border-bottom: 1px solid var(--sc-journal-line); font-size: 12px; }
  .sc-root .sc-journal-copy { margin-top: 28px; max-width: 66ch; min-width: 0; }
  .sc-root .sc-journal-copy h3 { margin: 0 0 18px; font-size: clamp(23px, 2.6vw, 38px); line-height: 1.3; font-weight: 450; letter-spacing: -.045em; overflow-wrap: anywhere; text-wrap: balance; }
  .sc-root .sc-journal-description { margin: 0; color: #bcb7ab; font-size: clamp(14px, 1.3vw, 17px); line-height: 1.9; white-space: pre-wrap; overflow-wrap: anywhere; }
  .sc-root .sc-journal-project { display: inline-flex; align-items: center; gap: 14px; text-align: left; max-width: 100%; min-height: 44px; padding: 12px 0 0; margin-top: 14px; font-size: 12px; color: var(--sc-ink, #ece6dc); }
  .sc-root .sc-journal-project span { min-width: 0; overflow-wrap: anywhere; }
  .sc-root .sc-journal-project svg { flex-shrink: 0; transition: transform .25s; }
  .sc-root .sc-journal-project:hover span { text-decoration: underline; text-underline-offset: 5px; }
  .sc-root .sc-journal-project:hover svg { transform: translate(2px, -2px); }
  .sc-root .sc-journal-item[data-has-media="false"] .sc-journal-copy { margin-top: 0; }
  .sc-root .sc-journal-item-tools { gap: 12px; padding-top: 18px; margin-top: 18px; border-top: 1px solid var(--sc-journal-line); }
  .sc-root .sc-journal-edit { display: inline-flex; align-items: center; gap: 7px; min-height: 36px; font-size: 11px; padding: 8px 4px; }
  .sc-root .sc-journal-order { gap: 2px; }
  .sc-root .sc-journal-icon-button { display: inline-flex; align-items: center; justify-content: center; width: 36px; height: 36px; flex-shrink: 0; color: inherit; }
  .sc-root .sc-journal-icon-button:hover, .sc-root .sc-journal-edit:hover { background: #ece6dc0a; }
  .sc-root .sc-journal-drag { cursor: grab; }
  .sc-root .sc-journal-drag:active { cursor: grabbing; }
  .sc-root .sc-journal-delete { margin-left: auto; }
  .sc-root .sc-journal-empty { padding: 36px 0; border-bottom: 1px solid var(--sc-journal-line); color: #b4afa2; font-size: 14px; }
  .sc-root .sc-journal-empty p { margin: 0 0 12px; }
  .sc-root .sc-journal[data-layout="vertical"] .sc-journal-item { padding-bottom: 28px; }
  .sc-root .sc-journal[data-layout="vertical"] .sc-journal-item:last-child { padding-bottom: 0; }
  .sc-root .sc-journal[data-layout="vertical"] .sc-journal-entry { display: grid; grid-template-columns: minmax(0, 1.5fr) minmax(140px, .8fr); gap: clamp(20px, 3vw, 40px); align-items: start; padding: clamp(20px, 2.4vw, 34px); }
  .sc-root .sc-journal[data-layout="vertical"] .sc-journal-media { order: 2; }
  .sc-root .sc-journal[data-layout="vertical"] .sc-journal-copy { order: 1; margin: 0; }
  .sc-root .sc-journal[data-layout="vertical"] .sc-journal-copy h3 { font-size: clamp(21px, 2vw, 28px); margin-bottom: 14px; }
  .sc-root .sc-journal[data-layout="vertical"] .sc-journal-description { font-size: 14px; line-height: 1.85; }
  .sc-root .sc-journal[data-layout="vertical"] .sc-journal-image { aspect-ratio: 4 / 3; max-height: 210px; }
  .sc-root .sc-journal[data-layout="vertical"] .sc-journal-item[data-has-media="false"] .sc-journal-entry { display: block; }
  .sc-root .sc-journal-item[data-has-media="false"] { padding-bottom: 22px; }
  .sc-root .sc-journal-item[data-has-media="false"] .sc-journal-entry { padding: clamp(22px, 2.5vw, 34px) 0 24px; border: 0; border-radius: 0; background: transparent; }
  .sc-root .sc-journal-item[data-has-media="false"] .sc-journal-entry::after { content: ''; position: absolute; inset: 0 0 auto; height: 1px; background: linear-gradient(90deg, #bba88d, #bba88d25); opacity: calc(.2 + var(--sc-entry-focus, 1) * .5); transform: scaleX(var(--sc-entry-reveal, 1)); transform-origin: left; pointer-events: none; }
  .sc-root .sc-journal-item[data-has-media="false"] .sc-journal-copy { max-width: none; }
  .sc-root .sc-journal-item[data-has-media="false"] .sc-journal-text-heading { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: baseline; gap: 24px; margin-bottom: 14px; }
  .sc-root .sc-journal-item[data-has-media="false"] .sc-journal-copy h3 { margin: 0; font: 400 clamp(28px, 3.7vw, 52px)/1.13 Georgia, 'Times New Roman', serif; letter-spacing: -.035em; text-wrap: pretty; }
  .sc-root .sc-journal-item-mark { font: italic 400 clamp(36px, 4.7vw, 64px)/.85 Georgia, 'Times New Roman', serif; letter-spacing: -.055em; color: #bba88d; opacity: calc(.12 + var(--sc-entry-focus, 1) * .25); padding-right: .06em; pointer-events: none; }
  .sc-root .sc-journal-item[data-has-media="false"] .sc-journal-description { font-size: clamp(13px, 1.2vw, 16px); line-height: 1.8; color: #bcb7ab; }
  .sc-root .sc-journal-links { display: flex; flex-wrap: wrap; gap: 4px 24px; margin-top: 8px; }
  .sc-root .sc-journal-links a { display: inline-flex; align-items: center; gap: 12px; min-height: 40px; max-width: 100%; color: #d4c4a8; font-size: 11px; letter-spacing: .035em; text-decoration: none; }
  .sc-root .sc-journal-links a > span:first-child { min-width: 0; overflow-wrap: anywhere; text-decoration: underline; text-underline-offset: 6px; text-decoration-color: #bba88d40; transition: text-decoration-color .2s; }
  .sc-root .sc-journal-links svg { flex: 0 0 auto; transition: transform .2s; }
  .sc-root .sc-journal-links a:hover > span:first-child { text-decoration-color: currentColor; }
  .sc-root .sc-journal-links a:hover svg { transform: translate(2px, -2px); }
  @media (max-width: 899px) {
    .sc-root .sc-journal { --sc-journal-date-width: 100px; --sc-journal-gap: 36px; }
    .sc-root .sc-journal[data-layout="vertical"] .sc-journal-entry { grid-template-columns: minmax(0, 1fr); gap: 22px; }
    .sc-root .sc-journal[data-layout="vertical"] .sc-journal-media { max-width: 380px; }
    .sc-root .sc-journal[data-layout="vertical"] .sc-journal-image { aspect-ratio: 16 / 9; }
  }
  @media (max-width: 639px) {
    .sc-root .sc-journal { --sc-journal-axis: 4px; padding-top: 18px; padding-bottom: 32px; }
    .sc-root .sc-journal-header { gap: 24px; margin-bottom: 36px; padding-bottom: 24px; }
    .sc-root .sc-journal-heading-row h2 { font-size: 34px; }
    .sc-root .sc-journal-toolbar { gap: 12px 18px; }
    .sc-root .sc-journal-control button { padding: 8px 7px; font-size: 10px; }
    .sc-root .sc-journal-list::before, .sc-root .sc-journal-list::after { top: 8px; bottom: 12px; }
    .sc-root .sc-journal-item { grid-template-columns: minmax(0, 1fr); row-gap: 16px; padding: 0 0 36px 28px; }
    .sc-root .sc-journal-node { top: 6px; }
    .sc-root .sc-journal-meta { position: static; flex-direction: row; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 8px 16px; padding-top: 0; }
    .sc-root .sc-journal-period { font-size: 11px; }
    .sc-root .sc-journal-index { gap: 6px; font-size: 14px; }
    .sc-root .sc-journal-index > span { font-size: 7px; }
    .sc-root .sc-journal-entry { padding: 18px; }
    .sc-root .sc-journal-entry::before { display: none; }
    .sc-root .sc-journal-copy { margin-top: 22px; }
    .sc-root .sc-journal-copy h3 { font-size: 24px; margin-bottom: 15px; }
    .sc-root .sc-journal-description { font-size: 14px; line-height: 1.85; }
    .sc-root .sc-journal[data-layout="vertical"] .sc-journal-item { padding-bottom: 28px; }
    .sc-root .sc-journal[data-layout="vertical"] .sc-journal-entry { grid-template-columns: minmax(0, 1fr); gap: 20px; padding: 18px; }
    .sc-root .sc-journal[data-layout="vertical"] .sc-journal-copy h3 { font-size: 22px; }
    .sc-root .sc-journal[data-layout="vertical"] .sc-journal-description { font-size: 14px; }
    .sc-root .sc-journal[data-layout="vertical"] .sc-journal-image { max-height: 180px; }
    .sc-root .sc-journal[data-layout="vertical"] .sc-journal-item-tools { gap: 8px; }
    .sc-root .sc-journal-heading-editor input { width: min(200px, 55vw); font-size: 21px; }
    .sc-root .sc-journal-item[data-has-media="false"] { row-gap: 12px; }
    .sc-root .sc-journal-item[data-has-media="false"] .sc-journal-entry { padding: 18px 0 12px; }
    .sc-root .sc-journal-item[data-has-media="false"] .sc-journal-text-heading { gap: 14px; margin-bottom: 12px; }
    .sc-root .sc-journal-item[data-has-media="false"] .sc-journal-copy h3 { font-size: clamp(25px, 6.5vw, 34px); }
    .sc-root .sc-journal-item-mark { font-size: 34px; }
    .sc-root .sc-journal-links { margin-top: 4px; }
  }
  @media (prefers-reduced-motion: reduce) {
    .sc-root .sc-journal-project svg, .sc-root .sc-journal-links svg, .sc-root .sc-journal-links a > span:first-child { transition: none; }
  }
`
