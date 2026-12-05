/** Cover motion layers remain independent from the scroll and entrance transforms. */
export const showcaseCoverCss = `
  .sc-root .sc-cover-parallax, .sc-root .sc-cover-idle { position: absolute; inset: 0; transform-origin: 50% 55%; }
  .sc-root .sc-cover-bottom { align-items: center; }
  .sc-root .sc-cover-explore { display: inline-flex; align-items: center; gap: 18px; min-height: 44px; text-decoration: none; white-space: nowrap; }
  .sc-root .sc-cover-explore > span:first-child { position: relative; }
  .sc-root .sc-cover-explore > span:first-child::after { content: ''; position: absolute; left: 0; right: 0; bottom: -4px; height: 1px; background: currentColor; transform: scaleX(0); transform-origin: left; transition: transform .35s ease; }
  .sc-root .sc-cover-arrow-ring { display: grid; place-items: center; width: 38px; height: 38px; border: 1px solid #ece6dc66; border-radius: 50%; transition: border-color .3s, background-color .3s; }
  .sc-root .sc-cover-arrow-hover { display: block; width: 20px; height: 20px; transition: transform .35s cubic-bezier(.2,.7,.2,1); }
  .sc-root .sc-cover-arrow-idle { display: block; width: 20px; height: 20px; stroke: currentColor; stroke-width: 1.15; }
  .sc-root .sc-cover-explore:is(:hover, :focus-visible) .sc-cover-arrow-ring { border-color: #ece6dc; background-color: #ece6dc14; }
  .sc-root .sc-cover-explore:is(:hover, :focus-visible) > span:first-child::after { transform: scaleX(1); }
  .sc-experience[data-sc-motion="on"] .sc-cover-explore:is(:hover, :focus-visible) .sc-cover-arrow-hover { transform: translateY(2px); }
  .sc-experience[data-sc-motion="off"] .sc-cover-explore *, .sc-experience[data-sc-motion="off"] .sc-cover-explore > span:first-child::after { transition: none; }
  @media (max-width: 639px) {
    .sc-root .sc-cover-explore { gap: 12px; }
    .sc-root .sc-cover-arrow-ring { width: 34px; height: 34px; }
  }
  @media (prefers-reduced-motion: reduce) {
    .sc-root .sc-cover-explore *, .sc-root .sc-cover-explore > span:first-child::after { transition: none; }
    .sc-root .sc-cover-arrow-hover { transform: none !important; }
  }
`
