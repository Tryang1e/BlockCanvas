export const atlasContactCss = `
.at-root #contact.at-contact {
  position: relative; height: auto; min-height: 0;
  padding: 40px var(--at-gutter) 88px;
  scroll-margin-top: 112px; background: transparent; border: 0;
}
.at-root .at-contact-heading {
  max-width: 1120px; margin: 0 auto 24px;
  display: flex; align-items: center; justify-content: space-between; gap: 20px;
  position: relative; padding-bottom: 14px;
}
.at-root .at-contact-rule { position: absolute; left: 0; right: 0; bottom: 0; height: 1px; background: linear-gradient(90deg, color-mix(in srgb, var(--at-ink) 36%, transparent), var(--at-line)); transform-origin: left; pointer-events: none; }
.at-root .at-contact-heading h2 { font-size: 17px; font-weight: 600; letter-spacing: -.04em; }
.at-root .at-contact-heading > span { display: inline-flex; align-items: center; gap: 12px; color: var(--at-muted); font-size: 10px; letter-spacing: .15em; }
.at-root .at-contact-panel { position: relative; max-width: 1120px; margin: auto; perspective: 1600px; }
.at-root .at-contact-reveal { position: relative; transform-origin: 50% 75%; }
.at-root .at-contact-reveal:focus-within { transform: none !important; }
.at-root .at-contact-panel::before {
  content: ''; position: absolute; inset: 10px 9px -9px; pointer-events: none;
  border: 1px solid color-mix(in srgb, var(--at-ink) 15%, transparent);
  border-radius: 18px; background: color-mix(in srgb, var(--at-paper) 90%, white);
  transform: rotate(-.65deg); box-shadow: 0 16px 28px #25291f08;
}
.at-root .at-business-card {
  position: relative; display: grid; grid-template-columns: minmax(0, .86fr) minmax(0, 1.14fr);
  min-height: 410px; padding: 10px; border: 1px solid #ffffffb3; border-radius: 18px;
  background: linear-gradient(125deg, #ffffffd9, #ffffff00 58%), color-mix(in srgb, var(--at-paper) 70%, #fffef8);
  color: var(--at-ink); box-shadow: 0 2px 3px #25291f08, 0 24px 64px -28px #25291f55;
  /* Keep contact children flat so links retain their normal hit areas. */
  transform-style: flat;
}
.at-root .at-contact-art { position: relative; min-width: 0; min-height: 390px; overflow: hidden; border-radius: 10px; background: #293029; isolation: isolate; }
.at-root .at-contact-art > .at-image { position: absolute; inset: 0; }
.at-root .at-contact-art .at-image-placeholder { color: #d5e9a6; background: #293029; }
.at-root .at-contact-art-shade { position: absolute; inset: 0; pointer-events: none; background: linear-gradient(180deg, #0b160d33, #0b160d00 35%, #0b160dcc); }
.at-root .at-contact-art-glint { position: absolute; inset: 0; pointer-events: none; background: linear-gradient(110deg, transparent 18%, #f3ffdb1a 49%, transparent 78%); opacity: 0; }
.at-root .at-contact-art::after { content: ''; position: absolute; inset: 14px; border: 1px solid #ffffff40; border-radius: 2px; pointer-events: none; }
.at-root .at-contact-art-label { position: absolute; top: 30px; left: 30px; color: white; font-size: 9px; font-weight: 600; letter-spacing: .2em; text-shadow: 0 1px 8px #0009; }
.at-root .at-contact-portrait { position: absolute; bottom: 28px; left: 28px; right: 28px; display: flex; align-items: flex-end; gap: 16px; }
.at-root .at-contact-portrait img { width: 88px; height: 88px; flex: none; border-radius: 50%; border: 4px solid #fffef2; object-fit: cover; background: var(--at-paper); box-shadow: 0 4px 18px #0003; }
.at-root .at-contact-portrait > span { min-width: 0; padding-bottom: 9px; color: #fffef2; font-size: 12px; letter-spacing: .02em; overflow-wrap: anywhere; text-shadow: 0 1px 8px #0008; }
.at-root .at-contact-art-corner { position: absolute; right: 25px; top: 27px; width: 16px; height: 16px; border-top: 2px solid #d5e9a6; border-right: 2px solid #d5e9a6; }
.at-root .at-contact-info { min-width: 0; padding: 22px clamp(24px, 3.4vw, 48px) 12px; display: flex; flex-direction: column; transform-style: flat; }
.at-root .at-contact-brand { display: flex; justify-content: space-between; align-items: center; gap: 20px; min-height: 32px; }
.at-root .at-contact-brand > span:first-child { min-width: 0; font-size: 10px; font-weight: 600; letter-spacing: .14em; text-transform: uppercase; overflow-wrap: anywhere; color: var(--at-muted); }
.at-root .at-contact-seal { width: 36px; height: 36px; display: grid; place-items: center; flex: none; border: 1px solid var(--at-line); border-radius: 50%; }
.at-root .at-contact-seal img { width: 20px; height: 20px; object-fit: contain; filter: grayscale(1); opacity: .6; }
.at-root .at-contact-identity { padding: 27px 0 30px; }
.at-root .at-contact-identity h3 { font-size: clamp(32px, 3.6vw, 50px); font-weight: 500; letter-spacing: -.055em; line-height: 1.08; overflow-wrap: anywhere; }
.at-root .at-contact-identity h3 > span { color: #7b9241; }
.at-root .at-contact-identity p { margin-top: 12px; color: var(--at-muted); font-size: 13px; line-height: 1.6; overflow-wrap: anywhere; }
.at-root .at-contact-details { min-width: 0; margin-top: auto; }
.at-root .at-contact-row { display: grid; grid-template-columns: 34px minmax(0, 1fr) auto; align-items: center; gap: 12px; padding: 18px 0; border-top: 1px solid var(--at-line); }
.at-root .at-contact-channel-icon { color: var(--at-muted); display: grid; place-items: center; width: 34px; height: 34px; border-radius: 50%; background: color-mix(in srgb, var(--at-accent) 30%, transparent); }
.at-root .at-contact-field { min-width: 0; }
.at-root .at-contact-label { display: block; margin-bottom: 4px; color: var(--at-muted); font-size: 10px; line-height: 1.4; }
.at-root .at-contact-email { display: inline-flex; align-items: center; gap: 8px; max-width: 100%; min-height: 44px; font-size: clamp(15px, 1.6vw, 20px); letter-spacing: -.035em; line-height: 1.45; overflow-wrap: anywhere; }
.at-root .at-contact-email svg { flex: none; opacity: .5; transition: transform .2s, opacity .2s; }
.at-root .at-contact-email:hover { text-decoration: underline; text-underline-offset: 4px; }
.at-root .at-contact-email:hover svg { transform: translate(2px, -2px); opacity: 1; }
.at-root .at-contact-handle { display: block; font-size: 16px; overflow-wrap: anywhere; user-select: text; }
.at-root .at-contact-copy { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-width: 62px; min-height: 44px; padding: 8px; border: 1px solid var(--at-line); border-radius: 7px; font-size: 10px; color: var(--at-muted); cursor: pointer; touch-action: manipulation; transition: background .2s, color .2s; }
.at-root .at-contact-copy:hover { color: var(--at-ink); background: var(--at-accent); }
.at-root .at-contact-copy:disabled { cursor: wait; opacity: .6; }
.at-root .at-contact-socials { display: flex; flex-wrap: wrap; column-gap: 24px; border-top: 1px solid var(--at-line); padding-top: 8px; }
.at-root .at-contact-socials a { display: inline-flex; align-items: center; gap: 7px; min-height: 44px; font-size: 11px; }
.at-root .at-contact-socials a:is(:hover, :focus-visible) { text-decoration: underline; text-underline-offset: 4px; }
.at-root .at-contact-socials a svg { transition: transform .35s cubic-bezier(.22, 1, .36, 1); }
.at-root .at-contact-socials a:is(:hover, :focus-visible) svg { transform: translate(2px, -2px); }
.at-root .at-contact-empty { padding: 22px 0; border-top: 1px solid var(--at-line); color: var(--at-muted); font-size: 13px; line-height: 1.6; }
.at-root .at-contact-feedback { min-height: 20px; padding-top: 4px; color: var(--at-muted); font-size: 11px; }
.at-root .at-contact-feedback.is-error { color: var(--at-ink); }
.at-root .at-contact-sheen { position: absolute; inset: 0; border-radius: inherit; pointer-events: none; background: linear-gradient(115deg, #fff0 25%, #fff4 48%, #fff0 65%); opacity: 0; transition: opacity .5s; }
.at-root .at-business-card[data-at-hovered="true"] .at-contact-sheen { opacity: .5; }
.at-root .at-contact-footer[data-at-has-email="false"] a[href^="mailto:"] { display: none; }
@media (max-width: 767px) {
  .at-root #contact.at-contact { padding-top: 24px; padding-bottom: 56px; }
  .at-root .at-contact-heading { margin-bottom: 18px; }
  .at-root .at-business-card { grid-template-columns: minmax(0, 1fr); min-height: 0; padding: 7px; border-radius: 14px; }
  .at-root .at-contact-panel::before { border-radius: 14px; }
  .at-root .at-contact-art { min-height: 0; height: clamp(180px, 48vw, 250px); border-radius: 8px; }
  .at-root .at-contact-art-label { top: 24px; left: 24px; }
  .at-root .at-contact-portrait { bottom: 22px; left: 22px; right: 22px; }
  .at-root .at-contact-portrait img { width: 72px; height: 72px; border-width: 3px; }
  .at-root .at-contact-info { padding: 22px 18px 10px; }
  .at-root .at-contact-identity { padding: 18px 0 24px; }
  .at-root .at-contact-identity h3 { font-size: 34px; }
  .at-root .at-contact-row { grid-template-columns: minmax(0, 1fr) auto; gap: 8px; padding: 14px 0; }
  .at-root .at-contact-channel-icon { display: none; }
  .at-root .at-contact-email { font-size: 16px; }
  .at-root .at-contact-email svg { display: none; }
  .at-root .at-contact-copy { min-width: 44px; flex-direction: column; gap: 3px; padding: 6px; }
  .at-root .at-contact-socials { column-gap: 18px; }
}
@media (prefers-reduced-motion: reduce) {
  .at-root .at-contact * { transition: none !important; }
}
`
