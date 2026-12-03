export const atlasBackdropCss = `
.at-root .at-backdrop { position: fixed; inset: 0; z-index: 0; pointer-events: none; overflow: hidden; }
.at-root .at-backdrop[data-at-ambient="false"] { display: none; }
/* The shared floating blocks are white at 15% opacity for dark templates.
   Atlas uses light paper: give this selected effect its own visible ink layer. */
.at-root > .fixed:is([class~="z-[-1]"], [class~="-z-10"]):has(> .block-animate) { z-index: 0; opacity: 1; }
.at-root > .fixed > .block-animate {
  background: color-mix(in srgb, var(--at-ink) 55%, var(--at-accent));
  border: 1px solid color-mix(in srgb, var(--at-ink) 65%, var(--at-accent)) !important;
  border-radius: 5px;
  box-shadow: inset 0 0 0 8px color-mix(in srgb, var(--at-paper) 38%, transparent) !important;
}
.at-root .at-backdrop-field { position: absolute; width: min(1150px, 110vw); aspect-ratio: 1; border-radius: 50%; }
.at-root .at-backdrop-field-mint { top: -32%; left: -25%; background: radial-gradient(circle, #8dbe93bb 0%, #b1d39088 32%, #cae3ac33 54%, transparent 72%); animation: at-ambient-mint 18s ease-in-out infinite alternate; }
.at-root .at-backdrop-field-blue { right: -26%; bottom: -43%; background: radial-gradient(circle, #80b4d6bb 0%, #a8cadc88 32%, #c0d9da33 54%, transparent 72%); animation: at-ambient-blue 22s ease-in-out infinite alternate; animation-delay: -8s; }
.at-root .at-backdrop-depth { position: absolute; inset: -12%; transform-origin: 50% 50%; }
.at-root .at-backdrop-grid { position: absolute; inset: -72px; background-image: linear-gradient(#54765e24 1px, transparent 1px), linear-gradient(90deg, #54765e24 1px, transparent 1px); background-size: 72px 72px; mask-image: radial-gradient(ellipse at 55% 35%, #000 18%, #0005 62%, transparent 87%); animation: at-ambient-grid 18s linear infinite; }
.at-root .at-backdrop-plane { position: absolute; width: clamp(300px, 42vw, 680px); aspect-ratio: 4 / 5; border: 1px solid #4d71505c; background-image: linear-gradient(#4d71502b 1px, transparent 1px), linear-gradient(90deg, #4d71502b 1px, transparent 1px); background-size: 42px 42px; animation: at-ambient-plane 20s ease-in-out infinite alternate; }
.at-root .at-backdrop-plane::before, .at-root .at-backdrop-plane::after { content: ''; position: absolute; inset: 0; border: 1px solid #4d71503b; transform: translate(-24px, 24px); }
.at-root .at-backdrop-plane::after { transform: translate(-48px, 48px); border-color: #4d715025; }
.at-root .at-backdrop-plane-one { top: 4%; right: -13%; transform: perspective(1000px) rotateY(-30deg) rotateZ(16deg); }
.at-root .at-backdrop-plane-two { bottom: -26%; left: -12%; transform: perspective(1000px) rotateY(28deg) rotateZ(-24deg); animation-duration: 16s; animation-delay: -7s; }
.at-root .at-backdrop-square { position: absolute; display: block; width: clamp(80px, 11vw, 170px); aspect-ratio: 1; border: 1px solid #54765e66; animation: at-ambient-square 16s ease-in-out infinite alternate; }
.at-root .at-backdrop-square-one { top: 24%; left: 5%; transform: rotate(-12deg); }
.at-root .at-backdrop-square-two { bottom: 13%; right: 16%; width: clamp(100px, 16vw, 250px); transform: rotate(14deg); animation-duration: 21s; animation-delay: -9s; }
.at-root .at-background-toggle { position: fixed; bottom: max(20px, env(safe-area-inset-bottom)); left: max(22px, env(safe-area-inset-left)); z-index: 50; display: inline-flex; align-items: center; justify-content: center; gap: 7px; min-height: 44px; padding: 10px 13px; border: 1px solid var(--at-line); border-radius: 999px; background: var(--at-paper); color: var(--at-ink); font-size: 10px; line-height: 1; cursor: pointer; box-shadow: 0 3px 15px #25291f0d; }
.at-root .at-background-toggle:hover { border-color: currentColor; }
.at-root[data-at-background-paused="true"] .at-backdrop *, .at-root[data-at-background-hidden="true"] .at-backdrop * { animation-play-state: paused !important; }
.at-root .at-backdrop[data-at-motion="pause"] * { animation-play-state: paused !important; }
/* Explicit visitor opt-in overrides only the decorative background's global reduction. */
.at-root .at-backdrop:not([data-at-motion="system"]) :is(.at-backdrop-field, .at-backdrop-grid, .at-backdrop-plane, .at-backdrop-square) { animation-duration: var(--at-loop-duration, 18s) !important; animation-iteration-count: infinite !important; }
.at-root .at-backdrop-field-blue { --at-loop-duration: 22s; }
.at-root .at-backdrop-plane { --at-loop-duration: 20s; }
.at-root .at-backdrop-plane-two, .at-root .at-backdrop-square { --at-loop-duration: 16s; }
.at-root .at-backdrop-square-two { --at-loop-duration: 21s; }
/* Shared effects can include a canvas, so suppress their output when the visitor pauses. */
.at-root[data-at-background-paused="true"] > .fixed:is([class~="z-[-1]"], [class~="-z-10"]) { visibility: hidden; }
@keyframes at-ambient-mint { from { transform: translate3d(-5%, -3%, 0) scale(.9); } to { transform: translate3d(25%, 22%, 0) scale(1.1); } }
@keyframes at-ambient-blue { from { transform: translate3d(8%, 7%, 0) scale(.88); } to { transform: translate3d(-25%, -22%, 0) scale(1.1); } }
@keyframes at-ambient-grid { from { transform: translate3d(0, 0, 0); } to { transform: translate3d(72px, 72px, 0); } }
@keyframes at-ambient-plane { from { translate: -12px -20px; rotate: -3deg; } to { translate: 28px 30px; rotate: 5deg; } }
@keyframes at-ambient-square { from { translate: 0 -18px; rotate: -6deg; } to { translate: 20px 28px; rotate: 10deg; } }
@media (max-width: 639px) {
  .at-root .at-backdrop-field { width: 155vw; }
  .at-root .at-backdrop-field-mint { top: -5%; left: -66%; }
  .at-root .at-backdrop-field-blue { bottom: -10%; right: -75%; }
  .at-root .at-backdrop-plane { width: 300px; background-size: 36px 36px; }
  .at-root .at-backdrop-plane-one { right: -55%; top: 14%; }
  .at-root .at-backdrop-plane-two { left: -55%; bottom: -10%; }
  .at-root .at-backdrop-square-two { display: none; }
  .at-root .at-background-toggle { bottom: max(14px, env(safe-area-inset-bottom)); left: max(14px, env(safe-area-inset-left)); width: 44px; height: 44px; padding: 0; }
  .at-root .at-background-toggle span { display: none; }
}
@media (prefers-reduced-motion: reduce) {
  .at-root .at-backdrop[data-at-motion="system"] * { animation: none !important; }
}
`
