export const showcaseOwnerCss = `
  .sc-root .sc-owner-actions { display: flex; align-items: flex-start; flex-wrap: wrap; gap: 12px; }
  .sc-root .sc-owner-add, .sc-root .sc-post-primary { min-height: 44px; display: inline-flex; justify-content: space-between; align-items: center; gap: 28px; padding: 12px 18px; background: #e8e2d8; color: #20211c; border: 1px solid #e8e2d8; font-size: 13px; font-weight: 600; cursor: pointer; transition: background .2s, border-color .2s; }
  .sc-root .sc-owner-add:hover, .sc-root .sc-post-primary:hover { background: #fffaf1; border-color: #fffaf1; }
  .sc-root .sc-post-tools { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.1fr); gap: 30px; padding: 30px; margin-bottom: 22px; border: 1px solid var(--sc-hair); background: #ece6dc08; scroll-margin-top: 105px; }
  .sc-root .sc-post-intro > span { font-size: 9px; letter-spacing: .09em; color: #aaa496; }
  .sc-root .sc-post-intro h3 { font-size: clamp(20px, 2.2vw, 29px); letter-spacing: -.035em; line-height: 1.4; font-weight: 500; margin: 13px 0 8px; }
  .sc-root .sc-post-intro p, .sc-root .sc-post-hint { font-size: 12px; line-height: 1.7; color: #b8b1a5; margin: 0; }
  .sc-root .sc-post-compose { min-width: 0; align-self: center; }
  .sc-root .sc-post-compose > label { display: block; font-size: 11px; color: #b8b1a5; margin-bottom: 9px; }
  .sc-root .sc-post-compose-row { display: flex; gap: 10px; }
  .sc-root .sc-post-compose-row select { flex: 1; min-width: 0; width: 0; color: var(--sc-ink); background: #151612; border: 1px solid var(--sc-hair); padding: 12px; font: inherit; font-size: 13px; border-radius: 0; }
  .sc-root .sc-post-compose-row .sc-post-primary { flex: 0 0 auto; }
  .sc-root .sc-post-hint { font-size: 10px; margin-top: 9px; }
  .sc-root .sc-post-layout-actions { flex-wrap: wrap; justify-content: flex-start; }
  .sc-root .sc-section-add { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 14px; margin: -16px 0 28px; padding-bottom: 18px; border-bottom: 1px solid var(--sc-hair); }
  .sc-root .sc-section-add > span { font-size: 11px; color: #b8b1a5; }
  .sc-root .sc-section-add > a { display: inline-flex; min-height: 44px; align-items: center; gap: 24px; border: 1px solid var(--sc-hair); padding: 10px 16px; font-size: 12px; background: #ece6dc0a; }
  .sc-root .sc-section-add > a:hover { background: #ece6dc18; }
  .sc-root .sc-add-shortcut { position: fixed; z-index: 70; right: 22px; bottom: max(18px, env(safe-area-inset-bottom)); display: flex; align-items: center; gap: 16px; min-height: 40px; padding: 10px 16px; font-size: 12px; font-weight: 600; color: #20211c; background: #e8e2d8; border: 1px solid #b3ac9c; box-shadow: 0 4px 24px #0003; }
  .sc-root:has(#portfolio-start .fixed.inset-0, dialog[open]) .sc-add-shortcut { visibility: hidden; }
  @media (max-width: 639px) {
    .sc-root .sc-post-tools { grid-template-columns: minmax(0, 1fr); gap: 24px; padding: 22px 18px; }
    .sc-root .sc-post-compose-row { flex-direction: column; }
    .sc-root .sc-post-compose-row select { width: 100%; min-height: 44px; }
    .sc-root .sc-post-compose-row .sc-post-primary { justify-content: space-between; }
    .sc-root .sc-section-add { align-items: flex-start; flex-direction: column; }
    .sc-root .sc-section-add > a { width: 100%; justify-content: space-between; }
    .sc-root .sc-add-shortcut { right: 14px; font-size: 11px; padding: 10px 12px; gap: 10px; }
  }
`
