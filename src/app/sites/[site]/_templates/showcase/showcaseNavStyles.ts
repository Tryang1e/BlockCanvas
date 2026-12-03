export const showcaseNavCss = `
  .sc-root .sc-site-nav { position: fixed; z-index: 90; inset: 0 0 auto; display: flex; justify-content: space-between; align-items: center; gap: 24px; padding: 22px 128px 22px 32px; color: #fff; mix-blend-mode: difference; pointer-events: none; }
  .sc-root .sc-site-nav a { pointer-events: auto; min-height: 40px; display: inline-flex; align-items: center; position: relative; font-size: 13px; }
  .sc-root .sc-nav-name { flex: 0 1 auto; min-width: 0; max-width: 42%; }
  .sc-root .sc-nav-name > span { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .sc-root .sc-nav-links { display: flex; flex-shrink: 0; align-items: center; gap: 32px; }
  .sc-root .sc-nav-links a::before { content: ''; position: absolute; left: -12px; width: 4px; height: 4px; border-radius: 50%; background: currentColor; opacity: 0; transform: scale(.5); transition: opacity .2s, transform .2s; }
  .sc-root .sc-nav-links a:is(:hover, :focus-visible)::before { opacity: 1; transform: scale(1); }
  .sc-root .sc-nav-account { position: fixed; z-index: 91; top: 20px; right: 32px; display: flex; align-items: center; justify-content: flex-end; width: 64px; min-height: 44px; color: #ece6dc; pointer-events: auto; }
  .sc-root .sc-nav-login { display: inline-flex; align-items: center; justify-content: center; gap: 7px; width: 64px; min-height: 40px; font-size: 12px; white-space: nowrap; border: 1px solid #ece6dc60; background: #151511b8; border-radius: 2px; backdrop-filter: blur(10px); transition: background .2s, border-color .2s; }
  .sc-root .sc-nav-login:hover { background: #151511; border-color: #ece6dc; }
  .sc-root .sc-nav-login > span { font-size: 13px; }
  @media (max-width: 639px) {
    .sc-root .sc-site-nav { padding: 14px 84px 14px 18px; gap: 12px; }
    .sc-root .sc-site-nav a { font-size: 11px; }
    .sc-root .sc-nav-name { max-width: 100%; }
    .sc-root .sc-nav-links { gap: 14px; }
    .sc-root .sc-nav-links a::before { left: -7px; width: 3px; height: 3px; }
    .sc-root .sc-nav-account { top: 12px; right: 18px; width: 54px; }
    .sc-root .sc-nav-account button[aria-haspopup="menu"] { gap: 0; padding: 3px; }
    .sc-root .sc-nav-login { width: 54px; gap: 4px; font-size: 11px; }
  }
  @media (max-width: 359px) {
    .sc-root .sc-site-nav { gap: 10px; }
    .sc-root .sc-nav-links { gap: 10px; }
  }
  @media (prefers-reduced-motion: reduce) {
    .sc-root .sc-nav-links a::before, .sc-root .sc-nav-login { transition: none; }
  }
`
