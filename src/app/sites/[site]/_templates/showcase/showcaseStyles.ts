import { showcaseJournalCss } from './showcaseJournalStyles'
import { showcaseClosingCss } from './showcaseClosingStyles'
import { showcaseOwnerCss } from './showcaseOwnerStyles'
import { showcaseNavCss } from './showcaseNavStyles'
import { showcaseFrameCss } from './showcaseFrameStyles'
import { showcaseIntroCss } from './showcaseIntroStyles'
import { showcaseCoverCss } from './showcaseCoverStyles'

const grid = '.sc-root #portfolio-start [id^="grid-"]:not([id^="grid-wrapper-"])'
const editor = '.sc-root #portfolio-start .fixed.inset-0:has(input[aria-label="본문 폭(픽셀)"])'

/** Original editorial shell: no platform landing page, launcher, or inherited navigation. */
export const showcaseCss = `
  .sc-root { --sc-paper: color-mix(in srgb, var(--bc-theme, #222) 15%, #050505); --sc-ink: #ece6dc; --sc-hair: #ece6dc44; font-family: 'Pretendard Variable', Arial, sans-serif; background: var(--sc-paper); color: var(--sc-ink); min-height: 100vh; overflow-x: clip; isolation: isolate; }
  .sc-root *, .sc-root *::before, .sc-root *::after { box-sizing: border-box; }
  .sc-root a { color: inherit; }
  .sc-root :where(a, button, summary, input, textarea):focus-visible { outline: 2px solid #bba88d; outline-offset: 5px; }
  .sc-root .sc-skip { position: fixed; left: 20px; top: 12px; z-index: 20010; transform: translateY(-150%); background: #eee9e1; color: #151410; padding: 12px 20px; }
  .sc-root .sc-skip:focus { transform: none; }
  .sc-root .sc-story { position: relative; background: #080808; }
  .sc-root .sc-story-panel { position: relative; width: 100%; min-width: 0; overflow: hidden; }
  .sc-root .sc-story-cover { height: 100svh; min-height: 540px; display: flex; align-items: center; padding: 120px 32px; }
  .sc-root .sc-cover-arrival, .sc-root .sc-cover-image, .sc-root .sc-cover-shade { position: absolute; inset: 0; }
  .sc-root .sc-cover-shade { background: linear-gradient(180deg, #0004, #0001 45%, #0009); pointer-events: none; }
  .sc-root .sc-image { width: 100%; height: 100%; }
  .sc-root .sc-image > img { width: 100%; height: 100%; object-fit: cover; }
  .sc-root .sc-image-fallback { display: grid; place-items: center; width: 100%; height: 100%; color: #9f9c90; background: #1e211e; }
  .sc-root .sc-image-fallback svg { width: min(72%, 600px); max-height: 80%; }
  .sc-root .sc-cover-kicker { position: absolute; left: 34px; top: 110px; font-size: 11px; letter-spacing: .08em; }
  .sc-root .sc-cover-title { position: relative; z-index: 1; margin: 0; font: 400 clamp(80px, 18vw, 290px)/.88 Georgia, 'Times New Roman', serif; letter-spacing: -.065em; max-width: 100%; overflow-wrap: anywhere; text-wrap: balance; }
  /* Negative tracking lets the final serif extend past its advance width. */
  .sc-root .sc-cover-title-mask { display: block; overflow: hidden; padding: .06em .12em .2em; margin: -.06em -.12em -.2em; }
  .sc-root .sc-cover-title-text { display: block; }
  .sc-root .sc-cover-title-long { font-size: clamp(48px, 9.4vw, 150px); }
  .sc-root .sc-cover-title-very-long { font-size: clamp(32px, min(6.6vw, 10vh), 100px); }
  .sc-root .sc-cover-bottom { position: absolute; left: 34px; right: 34px; bottom: 30px; padding-top: 20px; display: flex; align-items: flex-start; justify-content: space-between; gap: 32px; font-size: 12px; line-height: 1.6; }
  .sc-root .sc-cover-bottom::before { content: ''; position: absolute; left: 0; right: 0; top: 0; height: 1px; background: #ece6dc88; transform: scaleX(var(--sc-cover-rule, 1)); transform-origin: left; }
  .sc-root .sc-cover-bottom > span:first-child { max-width: 60%; white-space: pre-line; }
  .sc-root .sc-biography, .sc-root .sc-archive, .sc-root .sc-contact, .sc-root .sc-colophon, .sc-root .sc-editor-tools { margin: 0 auto; max-width: 1720px; padding-left: clamp(22px, 4vw, 72px); padding-right: clamp(22px, 4vw, 72px); }
  .sc-root .sc-biography { padding-top: 80px; padding-bottom: 100px; scroll-margin-top: 75px; }
  .sc-root .sc-chapter-label { position: relative; display: flex; justify-content: space-between; gap: 24px; padding-top: 16px; font-size: 11px; line-height: 1.5; }
  .sc-root .sc-chapter-label::before { content: ''; position: absolute; inset: 0 0 auto; height: 1px; background: var(--sc-hair); transform: scaleX(var(--sc-rule-scale, 1)); transform-origin: left; }
  .sc-root .sc-biography-layout { display: grid; grid-template-columns: 1fr 1fr; gap: 8vw; margin-top: 54px; }
  .sc-root .sc-person h2 { margin: 24px 0 0; font: 400 clamp(30px, 5vw, 72px)/1.15 Georgia, serif; letter-spacing: -.045em; overflow-wrap: anywhere; }
  .sc-root .sc-avatar { width: clamp(120px, 18vw, 240px); height: clamp(120px, 18vw, 240px); overflow: hidden; }
  .sc-root .sc-avatar > *, .sc-root .sc-avatar img { width: 100%; height: 100%; object-fit: cover; border-radius: 0; }
  .sc-root .sc-avatar > div > div:first-child { width: 100%; height: 100%; border-radius: 0; border-width: 1px; }
  .sc-root .sc-biography-copy p { font-size: 15px; line-height: 1.9; white-space: pre-line; overflow-wrap: anywhere; color: #c1bcb2; margin: 0 0 22px; }
  .sc-root .sc-biography-copy .sc-bio-headline { color: var(--sc-ink); font-size: clamp(20px, 2.4vw, 32px); line-height: 1.5; }
  .sc-root .sc-archive { padding-top: 0; padding-bottom: 80px; scroll-margin-top: 75px; }
  .sc-root .sc-work-heading { position: relative; display: flex; align-items: baseline; justify-content: space-between; gap: 24px; padding: clamp(34px, 4vw, 58px) 0 22px; margin-bottom: clamp(34px, 4vw, 60px); }
  .sc-root .sc-works-title { margin: 0; font: 400 clamp(24px, 2.8vw, 40px)/1.1 Georgia, serif; letter-spacing: -.035em; }
  .sc-root .sc-works-title em { font-weight: 400; }
  .sc-root .sc-work-count { display: inline-flex; align-items: center; gap: 18px; color: #c5c0b5; font-size: 10px; white-space: nowrap; }
  .sc-root .sc-work-count i { font-size: 18px; font-style: normal; }
  .sc-root .sc-work-heading-rule { position: absolute; bottom: 0; left: 0; width: 100%; height: 1px; background: var(--sc-hair); transform-origin: left; }
  .sc-root #portfolio-start [id^="section-"] { overflow: visible; margin-bottom: 100px; }
  .sc-root #portfolio-start [id^="section-"][class~="bg-neutral-50"] { background: #20211d; }
  .sc-root #portfolio-start [class~="group/header"] { border-top: 1px solid var(--sc-hair); padding: 18px 0; margin-bottom: 46px; }
  .sc-root #portfolio-start [class~="group/header"] h2 { font-size: 16px; color: var(--sc-ink); font-weight: 500; letter-spacing: -.02em; }
  .sc-root #portfolio-start [class~="group/header"]:not(:has(h2)) { border: 0; padding: 0; margin: 0; }
  .sc-root #portfolio-start .sc-text-essay { position: relative; isolation: isolate; padding: clamp(54px, 8vw, 130px) 0 clamp(60px, 9vw, 140px); }
  .sc-root #portfolio-start .sc-text-essay::before { content: ''; position: absolute; inset: 0 -50vw; background: #eae6df; z-index: -1; }
  .sc-root .sc-essay-margin { display: grid; grid-template-columns: 1fr auto; gap: 24px; margin-bottom: clamp(32px, 5vw, 70px); color: #59574e; font-size: 10px; letter-spacing: .08em; }
  .sc-root .sc-essay-margin i { grid-column: 1 / -1; height: 1px; width: 100%; background: #24231f44; transform-origin: left; }
  .sc-root #portfolio-start .sc-text-body { background: transparent; color: #24231f; padding: 0; line-height: 1.95; font-size: clamp(16px, 1.4vw, 21px); }
  .sc-root .sc-text-body > img:first-child { margin-top: 0 !important; margin-bottom: clamp(36px, 6vw, 80px) !important; border: 0; border-radius: 0; box-shadow: none; }
  .sc-root .sc-text-body [data-drag-handle] { display: none; }
  .sc-root .sc-text-body [data-type="column-block"] .column-block-content-hole { column-gap: clamp(30px, 7vw, 110px); row-gap: 32px; }
  .sc-root .sc-text-body :where(p, li, blockquote) { line-height: 1.95; }
  .sc-root .sc-text-body :where(a, iframe, video) { max-width: 100%; }
  .sc-root .sc-text-body :where(h1,h2,h3) { letter-spacing: -.045em; line-height: 1.25; }
  .sc-root #portfolio-start .prose h1 { font-size: 34px; }
  .sc-root #portfolio-start .prose h2 { font-size: 28px; }
  .sc-root #portfolio-start .prose h3 { font-size: 23px; }
  .sc-root #portfolio-start [data-sc-section-type="wip_timeline"] > [class~="group/header"]:not(:has(button)) { display: none; }
  .sc-root #portfolio-start [data-sc-section-type="wip_timeline"] > [class~="group/header"]:has(button) { margin-bottom: 20px; }
  .sc-root #portfolio-start [id^="section-"] > .w-full > .transform-gpu,
  ${grid} > div > div > .transition-all { transform: none !important; opacity: 1 !important; translate: none !important; scale: none !important; transition: none !important; }
  /* Each real project remains one sortable item; only its exhibition position changes. */
  .sc-root .sc-thread-host { position: relative; isolation: isolate; }
  .sc-root .sc-gallery-thread { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; pointer-events: none; z-index: 0; }
  .sc-root .sc-gallery-thread path { fill: none; stroke-width: .8; stroke-linecap: butt; }
  .sc-root .sc-thread-base { stroke: #c9c4b638; }
  .sc-root .sc-thread-draw { stroke: #e4d6b7; stroke-dasharray: .24 1; stroke-dashoffset: .24; opacity: 0; }
  .sc-root .sc-thread-note-motion { opacity: .38; }
  .sc-root .sc-thread-note path { stroke: #c9c4b6; }
  .sc-root .sc-margin-motion { opacity: .18; }
  .sc-root .sc-margin-rule { stroke: #c9c4b6; opacity: .45; }
  .sc-root .sc-margin-needle { stroke: #d6c7aa; }
  .sc-root .sc-thread-note text { fill: #d6d0c3; font: 400 10px/1 Georgia, 'Times New Roman', serif; font-variant-numeric: tabular-nums; letter-spacing: .08em; }
  .sc-experience[data-sc-motion="off"] .sc-thread-draw { display: none; }
  ${grid} { grid-template-columns: repeat(12, minmax(0, 1fr)); grid-auto-rows: auto; grid-auto-flow: row !important; row-gap: max(70px, var(--grid-gap, 24px)) !important; column-gap: 0 !important; }
  ${grid} > div { grid-column: 3 / span 8 !important; grid-row: auto !important; min-width: 0; }
  ${grid} > div:nth-child(3n + 2) { grid-column: 8 / span 5 !important; }
  ${grid} > div:nth-child(3n) { grid-column: 1 / span 6 !important; }
  ${grid} > div > div { height: auto !important; aspect-ratio: 16 / 10; }
  ${grid} > a[href*="/editor?section_id="] { grid-column: 3 / span 8; grid-row: auto; height: auto !important; min-height: 200px; aspect-ratio: 16 / 10; }
  ${grid} > div > div > div > .border { border: 0; background: #20211e; box-shadow: none; }
  .sc-experience[data-sc-motion="on"] ${grid} > div > div > div > .border { transition: none; transform-origin: center; }
  .sc-experience[data-sc-motion="on"] ${grid} .pointer-events-none.z-20 { transition: none; }
  ${grid} img:not([aria-hidden="true"]) { transition: transform .65s cubic-bezier(.2, .7, .2, 1); }
  ${grid} .group:is(:hover, :focus-within) img:not([aria-hidden="true"]) { transform: scale(1.035); }
  ${grid}:has(.group:hover) > div:not(:has(.group:hover)) { opacity: .45; transition: opacity .4s; }
  ${grid} .pointer-events-none.z-20 { opacity: 1; background: linear-gradient(transparent 65%, #0008); padding: 22px; }
  ${grid} .pointer-events-none.z-20 .opacity-0 { opacity: 1; transform: none; }
  ${grid} .pointer-events-none.z-20 .mt-3 { display: none; }
  ${grid} .pointer-events-none.z-20 h3 { font-size: clamp(18px, 2.5vw, 36px); line-height: 1.2; font-weight: 450; max-width: 28ch; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
  ${grid} .pointer-events-none.z-20 .mb-2 { font-size: 10px; letter-spacing: .05em; }
  .sc-root .sc-gallery-folio { position: fixed; z-index: 80; top: 78px; left: 4vw; right: 4vw; display: flex; align-items: center; gap: 24px; min-height: 44px; padding: 8px 0 12px; color: #eee8dd; opacity: 0; visibility: hidden; transform: translateY(-8px); transition: opacity .3s, transform .4s, visibility .3s; pointer-events: none; text-shadow: 0 1px 8px #000; }
  .sc-root .sc-gallery-folio::before { content: ''; position: absolute; inset: -12px -16px -6px; z-index: -1; background: linear-gradient(#0b0b0bd9, #0b0b0b88 80%, transparent); backdrop-filter: blur(10px); mask-image: linear-gradient(#000 70%, transparent); }
  .sc-root .sc-gallery-folio[data-active="true"] { opacity: 1; visibility: visible; transform: translateY(0); }
  .sc-root .sc-folio-label { font-size: 9px; text-transform: uppercase; letter-spacing: .15em; white-space: nowrap; }
  .sc-root .sc-folio-count { display: flex; align-items: baseline; gap: 7px; font-size: 10px; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .sc-root .sc-folio-count b { display: block; font: 400 25px/1.1 Georgia, serif; }
  .sc-root .sc-folio-count > span:last-child { color: #b2ada3; }
  .sc-root .sc-folio-mask { display: block; overflow: hidden; }
  .sc-root .sc-folio-name { min-width: 0; margin-left: auto; font-size: 11px; }
  .sc-root .sc-folio-name > span { display: block; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .sc-root .sc-folio-arrow { font-size: 16px; }
  .sc-root .sc-folio-line { position: absolute; inset: auto 0 0; height: 1px; background: #ece6dc33; }
  .sc-root .sc-folio-line::after { content: ''; display: block; width: 100%; height: 100%; background: #ece6dc; transform-origin: left; transform: scaleX(var(--sc-folio-progress, 0)); }
  .sc-experience[data-sc-motion="off"] .sc-gallery-folio, .sc-experience:has(#portfolio-start .fixed.inset-0) .sc-gallery-folio { display: none; }
  .sc-root #portfolio-start .fixed[class~="top-1/2"] { display: none; }
  .sc-root .sc-empty { font-size: 18px; padding: 60px 0; border-top: 1px solid var(--sc-hair); }
  .sc-root #content-wrapper:has(#portfolio-start .fixed.inset-0) { position: relative; z-index: 10000; }
  ${editor} { color: #222; }
  ${editor} > div > div:first-child { flex-wrap: wrap; gap: 12px; flex-shrink: 0; }
  ${editor} > div > div:first-child > div:last-child { flex-wrap: wrap; justify-content: flex-end; }
  ${editor} > div > div:first-child button { min-height: 44px; }
  ${editor} > div > div:first-child > div:last-child > button { min-width: 80px; }
  .sc-root .sc-editor-tools { padding-top: 24px; padding-bottom: 36px; scroll-margin-top: 90px; }
  .sc-root .sc-owner-tools { position: relative; z-index: 70; }
  .sc-root .sc-design-menu { position: relative; width: fit-content; color: #20211c; }
  .sc-root .sc-design-menu > summary { display: flex; gap: 28px; padding: 12px 16px; min-height: 44px; list-style: none; cursor: pointer; font-size: 12px; background: #e5e1d7; border: 1px solid #9d998b; }
  .sc-root .sc-design-menu > summary::-webkit-details-marker { display: none; }
  .sc-root .sc-design-panel { width: min(640px, calc(100vw - 44px)); display: flex; align-items: center; flex-wrap: wrap; gap: 20px; padding: 22px; background: #eee9df; border: 1px solid #a7a18f; font-size: 12px; margin-top: 8px; }
  .sc-root .sc-design-panel > [class~="flex-wrap"] { border-radius: 2px; padding: 14px; gap: 12px; color: #eee9df; border-width: 1px; box-shadow: none; }
  .sc-root .sc-design-panel button { border-radius: 2px; }
  .sc-root .sc-design-panel > a { padding: 10px 0; text-decoration: underline; }
  .sc-root .sc-contact { padding-top: 80px; padding-bottom: 80px; border-top: 1px solid var(--sc-hair); scroll-margin-top: 80px; }
  .sc-root .sc-contact-heading > span { font-size: 11px; }
  .sc-root .sc-contact-heading h2 { margin: 35px 0 60px; font-size: clamp(42px, 7vw, 110px); line-height: 1.2; font-weight: 400; letter-spacing: -.065em; text-wrap: balance; }
  .sc-root .sc-contact-channels { max-width: 1000px; margin-left: auto; }
  .sc-root .sc-contact-row { display: flex; gap: 24px; align-items: center; padding: 22px 0; border-top: 1px solid var(--sc-hair); }
  .sc-root .sc-contact-label { font-size: 11px; color: #b1ac9f; min-width: 72px; }
  .sc-root .sc-contact-value { min-width: 0; flex: 1; font-size: clamp(16px, 2.5vw, 32px); overflow-wrap: anywhere; }
  .sc-root .sc-contact-copy { font-size: 11px; padding: 10px 12px; border: 1px solid var(--sc-hair); flex-shrink: 0; }
  .sc-root .sc-contact-socials { display: flex; gap: 24px; flex-wrap: wrap; padding: 25px 0; font-size: 13px; }
  .sc-root .sc-contact-message { margin-top: 34px; border-top: 1px solid var(--sc-hair); padding-top: 24px; }
  .sc-root .sc-contact-message summary { width: fit-content; cursor: pointer; padding: 12px 0; font-size: 15px; }
  .sc-root .sc-contact-form { max-width: 900px; margin: 30px 0 0 auto; }
  .sc-root .sc-contact-fields { border: 0; padding: 0; margin: 0; display: grid; grid-template-columns: 1fr 1fr; gap: 24px; }
  .sc-root .sc-contact-field { display: grid; gap: 12px; font-size: 12px; min-width: 0; }
  .sc-root .sc-contact-field:has(textarea), .sc-root .sc-contact-consent { grid-column: 1 / -1; }
  .sc-root .sc-contact-field input, .sc-root .sc-contact-field textarea { width: 100%; border: 1px solid #777367; background: transparent; color: var(--sc-ink); padding: 14px; font-size: 15px; border-radius: 0; }
  .sc-root .sc-contact-field textarea { min-height: 180px; resize: vertical; }
  .sc-root .sc-contact-consent { display: flex; gap: 10px; font-size: 12px; line-height: 1.8; align-items: flex-start; }
  .sc-root .sc-contact-consent input { margin-top: 4px; }
  .sc-root .sc-contact-submit { justify-self: start; min-height: 44px; padding: 12px 24px; color: #151611; background: #e8e3d9; font-size: 13px; }
  .sc-root .sc-contact-feedback { min-height: 20px; font-size: 12px; color: #bdb7a8; margin-top: 14px; }
  .sc-root .sc-contact-feedback.is-error { color: #f2aa9a; }
  .sc-root .sc-contact-footer { display: none; }
  .sc-root .sc-colophon { padding-top: 20px; padding-bottom: 30px; border-top: 1px solid var(--sc-hair); display: flex; justify-content: space-between; gap: 24px; font-size: 11px; }
  .sc-experience > .sc-motion-control { position: fixed; z-index: 110; bottom: max(18px, env(safe-area-inset-bottom)); left: 20px; min-height: 36px; display: flex; align-items: center; gap: 10px; font-size: 10px; padding: 8px 11px; color: #e9e3d9; background: #111c; border: 1px solid #a49d8c66; backdrop-filter: blur(8px); }
  .sc-experience > .sc-motion-control i { width: 5px; height: 5px; background: currentColor; border-radius: 50%; }
  .sc-experience > .sc-motion-control:focus-visible { outline: 2px solid #eee7db; outline-offset: 4px; }
  .sc-experience:has(#portfolio-start .fixed.inset-0) > .sc-motion-control { visibility: hidden; }
  @media (max-width: 639px) {
    .sc-root .sc-gallery-folio { top: 68px; left: 22px; right: 22px; gap: 14px; min-height: 36px; padding-bottom: 8px; }
    .sc-root .sc-folio-label { display: none; }
    .sc-root .sc-folio-count b { font-size: 21px; }
    .sc-root .sc-folio-name { font-size: 10px; }
    .sc-root .sc-cover-kicker { left: 22px; top: 100px; font-size: 9px; }
    .sc-root .sc-story-cover { min-height: 560px; height: 88svh; padding: 100px 22px; }
    .sc-root .sc-cover-title { font-size: clamp(54px, 19vw, 120px); }
    .sc-root .sc-cover-title-long { font-size: clamp(35px, 12vw, 68px); }
    .sc-root .sc-cover-title-very-long { font-size: clamp(32px, 8.4vw, 52px); }
    .sc-root .sc-cover-bottom { left: 22px; right: 22px; bottom: 30px; gap: 16px; font-size: 10px; }
    .sc-root .sc-cover-bottom > span:last-child { max-width: 38%; text-align: right; }
    .sc-root .sc-biography { padding-top: 48px; padding-bottom: 50px; }
    .sc-root .sc-biography-layout { grid-template-columns: minmax(0, 1fr); gap: 32px; margin-top: 36px; }
    .sc-root .sc-person { display: flex; align-items: center; gap: 20px; min-width: 0; }
    .sc-root .sc-person h2 { margin: 0; font-size: 33px; }
    .sc-root .sc-avatar { width: 96px; height: 96px; flex-shrink: 0; }
    .sc-root .sc-biography-copy p { font-size: 14px; }
    .sc-root .sc-biography-copy .sc-bio-headline { font-size: 23px; }
    .sc-root .sc-work-heading { gap: 16px; }
    .sc-root .sc-work-count { gap: 10px; font-size: 9px; }
    .sc-root #portfolio-start [id^="section-"] { margin-bottom: 65px; }
    ${grid} { grid-template-columns: repeat(12, minmax(0, 1fr)); row-gap: max(44px, var(--grid-gap, 24px)) !important; column-gap: 0 !important; }
    ${grid} > div, ${grid} > div:nth-child(3n + 2), ${grid} > div:nth-child(3n) { grid-column: 1 / -1 !important; }
    ${grid} > a[href*="/editor?section_id="] { grid-column: 1 / -1; }
    ${grid} > div:nth-child(even) { grid-column: 3 / -1 !important; }
    ${grid} .pointer-events-none.z-20 { padding: 15px; }
    ${grid} .pointer-events-none.z-20 h3 { font-size: 19px; }
    .sc-root .sc-design-panel { padding: 16px; gap: 16px; }
    .sc-root .sc-design-panel > div, .sc-root .sc-design-panel button { max-width: 100%; }
    .sc-root .sc-design-panel > .flex { flex-wrap: wrap; gap: 10px; }
    .sc-root .sc-design-panel [class~="top-full"] { position: relative; inset: auto; flex: 0 0 100%; width: 100%; max-width: 100%; min-width: 0; }
    .sc-root .sc-design-panel .relative:has(> [class~="top-full"]) { display: flex; flex-wrap: wrap; width: 100%; max-width: 100%; min-width: 0; }
    ${editor} > div { max-height: 100dvh; padding-bottom: env(safe-area-inset-bottom, 0px); }
    ${editor} > div > div:first-child { padding: 12px; gap: 8px; }
    .sc-root .sc-contact { padding-top: 50px; padding-bottom: 50px; }
    .sc-root .sc-contact-heading h2 { font-size: 45px; margin: 24px 0 40px; }
    .sc-root .sc-contact-row { gap: 14px; flex-wrap: wrap; }
    .sc-root .sc-contact-label { min-width: 50px; }
    .sc-root .sc-contact-value { font-size: 18px; }
    .sc-root .sc-contact-fields { grid-template-columns: minmax(0, 1fr); }
    .sc-root .sc-contact-colophon { font-size: 10px; }
  }
  @media (prefers-reduced-motion: reduce) {
    .sc-root #portfolio-start img { transform: none !important; }
    .sc-root #portfolio-start .border.overflow-hidden { clip-path: none !important; }
  }
  ${showcaseJournalCss}
  ${showcaseClosingCss}
  ${showcaseOwnerCss}
  ${showcaseNavCss}
  ${showcaseFrameCss}
  ${showcaseIntroCss}
  ${showcaseCoverCss}
`
