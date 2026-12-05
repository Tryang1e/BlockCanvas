// The shared text editor stays inside the portfolio sheet. Raise its stacking
// context while it is open so Atlas's fixed navigation cannot cover Save/Close.
const overlay = '.at-card-motion > .w-full > .fixed.inset-0'
const widthInput = 'input[aria-label="본문 폭(픽셀)"]'
const textEditor = `${overlay}:has(${widthInput})`
const dialog = `.at-root ${textEditor}`
const header = `${dialog} > div > div:first-child`

export const atlasEditorCss = `
.at-root #content-wrapper:has(${overlay} ${widthInput}) { z-index: 10000; }
${dialog} { overscroll-behavior: contain; }
${dialog} > div {
  max-height: calc(100dvh - 48px);
}
${header} {
  position: relative;
  flex-shrink: 0;
  flex-wrap: wrap;
  gap: 12px;
}
${header} > div:last-child {
  min-width: 0;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
}
${header} button {
  min-height: 44px;
  touch-action: manipulation;
}
${header} > div:first-child > button { min-width: 44px; }
${header} > div:last-child > button {
  min-width: 80px;
  cursor: pointer;
}
${header} > div:last-child > button:disabled { cursor: default; }
${dialog} > div > [data-lenis-prevent] {
  min-height: 0;
  overscroll-behavior: contain;
}
@media (max-width: 639px) {
  ${dialog} { padding: 0; }
  ${dialog} > div {
    height: 100dvh;
    max-height: 100dvh;
    padding-top: env(safe-area-inset-top, 0px);
    padding-bottom: env(safe-area-inset-bottom, 0px);
  }
  ${header} {
    padding: 12px max(12px, env(safe-area-inset-right, 0px)) 12px max(12px, env(safe-area-inset-left, 0px));
    gap: 8px;
  }
  ${header} > div:last-child { flex: 1; }
}
`
