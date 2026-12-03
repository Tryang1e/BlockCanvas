const frame = '.sc-root #portfolio-start [id^="grid-"]:not([id^="grid-wrapper-"]) > div > div > div:has(> .border.overflow-hidden)'

/** A restrained photographic frame; decorations never cover a card's hit target. */
export const showcaseFrameCss = `
  ${frame} { position: relative; overflow: visible; --sc-frame-gap: 14px; }
  .sc-experience[data-sc-motion="on"] ${frame} { transform: translate(var(--sc-frame-x, 0%), var(--sc-frame-y, 0px)) rotate(var(--sc-frame-rotation, 0deg)) scale(var(--sc-frame-scale, 1)) !important; }
  ${frame}::before, ${frame}::after { content: ''; position: absolute; inset: calc(-1 * var(--sc-frame-gap)); z-index: 24; pointer-events: none; border-radius: inherit; }
  ${frame}::before {
    --sc-corner-size: 14px;
    background: linear-gradient(#eee4d0, #eee4d0) left top / var(--sc-corner-size) 1px,
      linear-gradient(#eee4d0, #eee4d0) left top / 1px var(--sc-corner-size),
      linear-gradient(#eee4d0, #eee4d0) right top / var(--sc-corner-size) 1px,
      linear-gradient(#eee4d0, #eee4d0) right top / 1px var(--sc-corner-size),
      linear-gradient(#eee4d0, #eee4d0) right bottom / var(--sc-corner-size) 1px,
      linear-gradient(#eee4d0, #eee4d0) right bottom / 1px var(--sc-corner-size),
      linear-gradient(#eee4d0, #eee4d0) left bottom / var(--sc-corner-size) 1px,
      linear-gradient(#eee4d0, #eee4d0) left bottom / 1px var(--sc-corner-size);
    background-repeat: no-repeat; opacity: .36;
    box-shadow: inset 0 0 0 1px #e7ddca25;
    transition: background-size .45s cubic-bezier(.2, .7, .2, 1), opacity .35s;
  }
  ${frame}::after {
    background: linear-gradient(90deg, #b1a48d, #eee4d0) left top / var(--sc-frame-top, 100%) 1px,
      linear-gradient(#eee4d0, #b1a48d) right top / 1px var(--sc-frame-right, 100%),
      linear-gradient(90deg, #eee4d0, #b1a48d) right bottom / var(--sc-frame-bottom, 100%) 1px,
      linear-gradient(#b1a48d, #eee4d0) left bottom / 1px var(--sc-frame-left, 100%);
    background-repeat: no-repeat; opacity: var(--sc-frame-opacity, .5);
  }
  ${frame}:focus-within::before { --sc-corner-size: 32px; opacity: .95; }
  ${frame}:focus-within::after { opacity: .8; }
  @media (hover: hover) {
    ${frame}:hover::before { --sc-corner-size: 32px; opacity: .95; }
  }
  @media (max-width: 639px) {
    ${frame} { --sc-frame-gap: 8px; }
    ${frame}::before { --sc-corner-size: 10px; }
    ${frame}:focus-within::before { --sc-corner-size: 22px; }
  }
  .sc-experience[data-sc-motion="off"] ${frame}::before { transition: none; }
  @media (prefers-reduced-motion: reduce) {
    ${frame}::before { transition: none; }
    ${frame}::after { background-size: 100% 1px, 1px 100%, 100% 1px, 1px 100%; opacity: .5; }
  }
`
