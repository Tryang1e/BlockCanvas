export const showcaseClosingCss = `
  .sc-root .sc-business { position: relative; padding-top: 100px; padding-bottom: clamp(100px, 12vw, 190px); }
  .sc-root .sc-business-word { position: absolute; left: 1vw; top: 28%; color: #e5dfd108; font: 400 clamp(130px, 22vw, 360px)/1 Georgia, serif; letter-spacing: -.065em; white-space: nowrap; pointer-events: none; }
  .sc-root .sc-business-layout { position: relative; display: grid; grid-template-columns: minmax(0, .8fr) minmax(0, 1.65fr); align-items: center; gap: clamp(28px, 5vw, 90px); padding-top: clamp(64px, 8vw, 130px); }
  .sc-root .sc-business-intro { min-width: 0; }
  .sc-root .sc-business-eyebrow { display: block; margin-bottom: 28px; color: #a8a294; font-size: 9px; letter-spacing: .16em; }
  .sc-root .sc-business-intro h2 { margin: 0 0 32px; font: 400 clamp(58px, 7.5vw, 112px)/.94 Georgia, serif; letter-spacing: -.06em; }
  .sc-root .sc-business-intro h2 em { font-weight: 400; }
  .sc-root .sc-word-mask { display: block; overflow: hidden; padding-bottom: .16em; margin-bottom: -.16em; }
  .sc-root .sc-word-mask > * { display: block; }
  .sc-root .sc-business-intro > p { margin: 24px 0 44px; color: #b8b1a4; font-size: 13px; line-height: 1.9; }
  .sc-root .sc-business-caption { display: flex; justify-content: space-between; align-items: center; gap: 20px; padding-top: 18px; border-top: 1px solid var(--sc-hair); max-width: 240px; font: italic 12px/1.5 Georgia, serif; color: #aaa291; }
  .sc-root .sc-business-caption i { font: normal 26px/1 Georgia, serif; color: #e1d5bf; }
  .sc-root .sc-business-card { position: relative; min-width: 0; padding: clamp(26px, 4.2vw, 65px); color: #282820; background: #e8e3d8; border: 1px solid #faf6e9; box-shadow: 0 34px 80px -30px #000b, inset 0 0 0 7px #ffffff18; transform-origin: 50% 65%; }
  .sc-root .sc-business-card::before, .sc-root .sc-business-card::after { content: ''; position: absolute; pointer-events: none; width: 8px; height: 8px; border-color: #a49c8c; }
  .sc-root .sc-business-card::before { left: 13px; top: 13px; border-left: 1px solid; border-top: 1px solid; }
  .sc-root .sc-business-card::after { right: 13px; bottom: 13px; border-right: 1px solid; border-bottom: 1px solid; }
  .sc-root .sc-card-topline { display: flex; align-items: center; justify-content: space-between; gap: 20px; padding-bottom: 22px; border-bottom: 1px solid #2c2b252b; font-size: 9px; letter-spacing: .13em; color: #69665a; }
  .sc-root .sc-card-topline > span:last-child { font-size: 22px; line-height: 1; letter-spacing: 0; }
  .sc-root .sc-card-identity { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 24px; align-items: center; padding: 36px 0; }
  .sc-root .sc-card-name { min-width: 0; }
  .sc-root .sc-card-handle { display: block; margin-bottom: 14px; font-size: 10px; color: #716b5c; overflow-wrap: anywhere; }
  .sc-root .sc-card-name h3 { margin: 0; font: 400 clamp(38px, 5vw, 76px)/1.04 Georgia, serif; letter-spacing: -.06em; overflow-wrap: anywhere; }
  .sc-root .sc-card-name > p { margin: 18px 0 0; font-size: clamp(12px, 1.2vw, 16px); line-height: 1.7; overflow-wrap: anywhere; }
  .sc-root .sc-business-card .sc-avatar { width: clamp(78px, 9vw, 136px); height: clamp(78px, 9vw, 136px); border: 1px solid #2c2b2520; flex-shrink: 0; }
  .sc-root .sc-business-card .sc-avatar img { object-fit: cover; }
  .sc-root .sc-card-about { margin: 0 0 40px; max-width: 50ch; font-size: 13px; line-height: 1.95; white-space: pre-line; color: #696457; overflow-wrap: anywhere; }
  .sc-root .sc-card-bottom { display: flex; justify-content: space-between; align-items: flex-end; flex-wrap: wrap; gap: 22px; padding-top: 24px; border-top: 1px solid #2c2b252b; }
  .sc-root .sc-card-bottom > div { display: grid; gap: 10px; min-width: 0; max-width: 100%; }
  .sc-root .sc-card-bottom > div > span:first-child { font-size: 8px; letter-spacing: .12em; color: #827969; }
  .sc-root .sc-card-bottom a, .sc-root .sc-card-signature { font-size: 12px; overflow-wrap: anywhere; }
  .sc-root .sc-card-contact { display: inline-flex; gap: 22px; align-items: center; min-height: 44px; border-bottom: 1px solid #8e8370; }
  .sc-root .sc-card-contact > span { font-size: 21px; transition: transform .25s; }
  .sc-root .sc-card-contact:hover > span { transform: translate(3px, -3px); }
  .sc-root .sc-business-card a:focus-visible { outline-color: #716047; }
  .sc-root .sc-contact-heading { display: flex; justify-content: space-between; flex-wrap: wrap; gap: 0 30px; align-items: center; }
  .sc-root .sc-contact-heading > span { flex: 0 0 100%; color: #a8a294; letter-spacing: .12em; font-size: 10px; }
  .sc-root .sc-contact-heading h2 { font-size: clamp(44px, 7.8vw, 120px); line-height: 1.15; margin-bottom: 70px; }
  .sc-root .sc-contact-line { display: block; overflow: hidden; padding-bottom: .1em; margin-bottom: -.1em; }
  .sc-root .sc-contact-line > span { display: inline-block; }
  .sc-root .sc-contact-line:last-child { margin-left: 8vw; color: #b7aa91; }
  .sc-root .sc-contact-mark { display: grid; place-items: center; width: clamp(76px, 12vw, 160px); aspect-ratio: 1; border: 1px solid #ece6dc33; border-radius: 50%; font-size: clamp(40px, 6vw, 80px); color: #d2c5aa; margin: 0 4vw 44px 0; }
  @media (max-width: 899px) {
    .sc-root .sc-business-layout { grid-template-columns: minmax(0, 1fr); gap: 44px; }
    .sc-root .sc-business-intro { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 16px 28px; align-items: end; }
    .sc-root .sc-business-eyebrow { grid-column: 1 / -1; margin-bottom: 10px; }
    .sc-root .sc-business-intro h2 { margin: 0; }
    .sc-root .sc-business-intro > p { margin: 0; }
    .sc-root .sc-business-caption { display: none; }
    .sc-root .sc-business-card { max-width: 700px; width: 100%; margin-left: auto; }
    .sc-root .sc-card-name h3 { font-size: clamp(38px, 7vw, 70px); }
  }
  @media (max-width: 639px) {
    .sc-root .sc-business { padding-top: 58px; padding-bottom: 84px; }
    .sc-root .sc-business-layout { padding-top: 44px; gap: 38px; }
    .sc-root .sc-business-intro h2 { font-size: 58px; }
    .sc-root .sc-business-intro > p { font-size: 11px; }
    .sc-root .sc-business-card { padding: 25px; }
    .sc-root .sc-card-identity { gap: 16px; padding: 28px 0; }
    .sc-root .sc-card-name h3 { font-size: clamp(29px, 8vw, 44px); }
    .sc-root .sc-card-name > p { margin-top: 12px; font-size: 11px; }
    .sc-root .sc-business-card .sc-avatar { width: 70px; height: 70px; }
    .sc-root .sc-card-about { font-size: 12px; margin-bottom: 28px; }
    .sc-root .sc-card-bottom { gap: 20px; }
    .sc-root .sc-contact-heading { gap: 0 12px; }
    .sc-root .sc-contact-heading h2 { font-size: clamp(34px, 9vw, 50px); margin-bottom: 40px; }
    .sc-root .sc-contact-mark { width: 56px; font-size: 30px; margin-right: 0; margin-bottom: 12px; }
    .sc-root .sc-contact-line:last-child { margin-left: 5vw; }
  }
`
