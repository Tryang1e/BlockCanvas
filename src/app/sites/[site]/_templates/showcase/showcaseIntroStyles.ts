/** The profile note stays independent of editable portfolio text sections. */
export const showcaseIntroCss = `
  .sc-root .sc-intro-note { position: relative; isolation: isolate; margin: 0; padding: clamp(42px, 4.8vw, 68px) 0 clamp(38px, 4.4vw, 62px); color: #24231f; }
  .sc-root .sc-intro-note::before { content: ''; position: absolute; inset: 0 -50vw; background: #eae6df; z-index: -1; }
  .sc-root .sc-introduction { position: relative; width: 100%; max-width: 1260px; margin: 0 auto; }
  .sc-root .sc-introduction-layout { display: grid; grid-template-columns: minmax(160px, .75fr) minmax(0, 2.25fr); gap: clamp(32px, 6vw, 96px); align-items: center; }
  .sc-root .sc-introduction-copy { min-width: 0; overflow-wrap: anywhere; }
  .sc-root #portfolio-start .sc-introduction-profile { margin: 0; display: flex; flex-direction: column; align-items: flex-start; gap: 16px; }
  .sc-root .sc-introduction-portrait { position: relative; width: clamp(144px, 16vw, 196px); aspect-ratio: 1; flex-shrink: 0; padding: 6px; border: 1px solid #24231f33; }
  .sc-root #portfolio-start .sc-introduction-portrait img { display: block; width: 100%; height: 100%; margin: 0 !important; object-fit: cover; border: 0; border-radius: 0; box-shadow: none; }
  .sc-root #portfolio-start .sc-introduction-profile figcaption { display: flex; flex-direction: column; gap: 1px; min-width: 0; margin: 0; font-size: 12px; line-height: 1.6; color: #24231f; overflow-wrap: anywhere; }
  .sc-root .sc-introduction-profile figcaption span + span { color: #716d63; font-size: 10px; }
  .sc-root #portfolio-start .sc-introduction-copy h2 { margin: 0 0 18px; font-family: inherit; font-size: 10px; font-weight: 500; line-height: 1.4; letter-spacing: .1em; text-transform: uppercase; color: #716d63; }
  .sc-root #portfolio-start .sc-introduction-copy .sc-introduction-lead { max-width: 35ch; margin: 0; font: 400 clamp(25px, 2.7vw, 36px)/1.36 Georgia, 'Times New Roman', serif; letter-spacing: -.025em; color: #24231f; text-wrap: pretty; }
  .sc-root .sc-introduction-lead em { font-weight: 400; color: #71604c; }
  .sc-root #portfolio-start .sc-introduction-copy .sc-introduction-detail { margin: 17px 0 0; font-size: 13px; line-height: 1.7; color: #716d63; }
  .sc-root .sc-introduction-bottom { display: flex; align-items: center; gap: 28px; margin-top: 19px; }
  .sc-root .sc-introduction-rule { position: relative; display: block; height: 1px; flex: 1; overflow: hidden; background: #24231f26; transform-origin: left; }
  .sc-root .sc-introduction-rule::after { content: ''; position: absolute; inset: 0 auto 0 0; width: 25%; background: linear-gradient(90deg, transparent, #9c8063aa, transparent); transform: translateX(-100%); }
  .sc-root #portfolio-start .sc-introduction-contact { position: relative; display: inline-flex; align-items: center; gap: 22px; flex-shrink: 0; min-height: 44px; color: #24231f; font-size: 11px; font-weight: 500; text-decoration: none; }
  .sc-root .sc-introduction-contact::after { content: ''; position: absolute; left: 0; right: 0; bottom: 9px; height: 1px; background: #24231f; transform: scaleX(.3); transform-origin: left; opacity: .35; transition: transform .35s ease, opacity .35s ease; }
  .sc-root .sc-introduction-contact > span { display: inline-block; transition: transform .35s ease; }
  .sc-root .sc-introduction-contact:is(:hover, :focus-visible)::after { transform: scaleX(1); opacity: .8; }
  .sc-root .sc-introduction-contact:is(:hover, :focus-visible) > span { transform: translate(3px, -3px); }
  @keyframes sc-intro-rule-breath { 0%, 18% { transform: translateX(-100%); opacity: 0; } 28% { opacity: .7; } 65% { opacity: .7; } 78%, 100% { transform: translateX(400%); opacity: 0; } }
  @media (prefers-reduced-motion: no-preference) {
    [data-sc-motion="on"] .sc-introduction .sc-introduction-rule::after { animation: sc-intro-rule-breath 8s ease-in-out infinite; animation-play-state: paused; }
    [data-sc-motion="on"] .sc-introduction[data-sc-idle="true"] .sc-introduction-rule::after { animation-play-state: running; }
  }
  @media (max-width: 639px) {
    .sc-root .sc-intro-note { padding-top: 34px; padding-bottom: 32px; }
    .sc-root .sc-introduction-layout { grid-template-columns: minmax(0, 1fr); gap: 25px; }
    .sc-root #portfolio-start .sc-introduction-profile { flex-direction: row; align-items: center; gap: 20px; }
    .sc-root .sc-introduction-portrait { width: 104px; padding: 5px; }
    .sc-root #portfolio-start .sc-introduction-copy h2 { margin-bottom: 12px; font-size: 9px; }
    .sc-root #portfolio-start .sc-introduction-copy .sc-introduction-lead { font-size: 24px; line-height: 1.38; }
    .sc-root #portfolio-start .sc-introduction-copy .sc-introduction-detail { margin-top: 13px; font-size: 12px; }
    .sc-root .sc-introduction-bottom { margin-top: 13px; }
  }
  @media (prefers-reduced-motion: reduce) {
    .sc-root .sc-introduction-contact::after, .sc-root .sc-introduction-contact > span { transition: none; }
    .sc-root .sc-introduction-contact:is(:hover, :focus-visible) > span { transform: none; }
  }
  [data-sc-motion="off"] .sc-introduction-contact::after, [data-sc-motion="off"] .sc-introduction-contact > span { transition: none; }
  [data-sc-motion="off"] .sc-introduction-contact:is(:hover, :focus-visible) > span { transform: none; }
`
