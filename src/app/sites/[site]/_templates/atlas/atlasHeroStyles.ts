export const atlasHeroCss = `
.at-root .at-about p { margin-top: 0; }
.at-root .at-hero-trace { position: absolute; inset: 20px; width: calc(100% - 40px); height: calc(100% - 40px); overflow: visible; pointer-events: none; }
.at-root .at-hero-trace rect { fill: none; stroke: var(--at-accent); stroke-width: 1; stroke-opacity: .48; stroke-dasharray: none; vector-effect: non-scaling-stroke; }
.at-root .at-hero-actions .at-primary-link { transition: background .35s, box-shadow .35s, transform .35s cubic-bezier(.22, 1, .36, 1); }
.at-root .at-primary-link > span { display: inline-block; transition: transform .4s cubic-bezier(.22, 1, .36, 1); }
.at-root .at-primary-link:is(:hover, :focus-visible) > span { transform: translate(3px, -3px); }
.at-root .at-hero-actions .at-primary-link:is(:hover, :focus-visible) { box-shadow: 0 6px 18px color-mix(in srgb, var(--at-accent) 35%, transparent); transform: translateY(-2px); }
.at-root .at-hero-actions .at-text-link { position: relative; border-bottom-color: transparent; }
.at-root .at-hero-actions .at-text-link::after { content: ''; position: absolute; left: 0; bottom: 0; width: 100%; height: 1px; background: currentColor; transform: scaleX(.45); transform-origin: left; transition: transform .45s cubic-bezier(.22, 1, .36, 1); }
.at-root .at-hero-actions .at-text-link:is(:hover, :focus-visible)::after { transform: scaleX(1); }
@media (max-width: 639px) {
  .at-root .at-hero-trace { inset: 14px; width: calc(100% - 28px); height: calc(100% - 28px); }
}
@media (prefers-reduced-motion: reduce) {
  .at-root .at-hero-actions .at-text-link::after { transition: none; }
  .at-root .at-hero-actions .at-primary-link:is(:hover, :focus-visible),
  .at-root .at-primary-link:is(:hover, :focus-visible) > span { transform: none; }
}
`
