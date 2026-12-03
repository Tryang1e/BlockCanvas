export const atlasManagementCss = `
.at-root .at-grid-settings { margin: 0 0 16px; padding: 20px 24px; background: #ffffffa6; border: 1px solid var(--at-line); border-radius: 16px; scroll-margin-top: 104px; }
.at-root .at-grid-settings-heading { display: flex; align-items: center; gap: 12px; margin-bottom: 10px; }
.at-root .at-grid-settings-heading strong { font-size: 16px; }
.at-root .at-grid-settings-heading span { font-size: 12px; color: var(--at-muted); }
.at-root .at-grid-controls { justify-content: flex-start; flex-wrap: wrap; }
.at-root .at-grid-controls button { min-width: 56px; min-height: 44px; }
.at-root .at-management-toolbar { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 16px; padding: 20px 24px; margin: 16px 0 38px; border: 1px solid var(--at-line); border-radius: 16px; background: #ffffffa6; }
.at-root .at-management-toolbar > div:first-child { display: grid; gap: 4px; }
.at-root .at-management-toolbar strong { font-size: 16px; }
.at-root .at-management-toolbar span { font-size: 12px; color: var(--at-muted); }
.at-root .at-manager-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.at-root .at-management-toolbar button, .at-root .at-section-manage { display: inline-flex; align-items: center; justify-content: center; gap: 8px; padding: 10px 14px; min-height: 44px; font-size: 13px; font-weight: 600; border: 1px solid var(--at-line); border-radius: 10px; background: var(--at-paper); cursor: pointer; }
.at-root .at-management-toolbar button:hover, .at-root .at-section-manage:hover { background: var(--at-accent); }
.at-root [data-portfolio-management="atlas"] .at-section-header { flex-wrap: wrap; gap: 12px; }
.at-root [data-portfolio-management="atlas"] .at-section-header > div:first-child { min-width: 0; flex: 1 1 200px; }
.at-root .at-section-header h2 { overflow-wrap: anywhere; }
.at-root .at-section-manage { flex-shrink: 0; }
body:has(.at-structure-dialog[open]) { overflow: hidden; }
.at-root .at-structure-dialog { inset: 0; margin: auto; width: min(1080px, calc(100vw - 32px)); max-width: none; max-height: calc(100dvh - 32px); padding: 0; border: 1px solid var(--at-line); border-radius: 20px; background: #f6f6f0; color: var(--at-ink); box-shadow: 0 32px 100px #17211544; overflow: hidden; }
.at-root .at-structure-dialog[open] { display: flex; flex-direction: column; }
.at-root .at-structure-dialog::backdrop { background: #11191099; backdrop-filter: blur(6px); }
.at-root .at-structure-dialog button { min-height: 44px; display: inline-flex; align-items: center; justify-content: center; gap: 8px; padding: 9px 14px; border: 1px solid #cdd1c4; border-radius: 10px; background: #fff; font-size: 13px; line-height: 1.4; font-weight: 600; cursor: pointer; }
.at-root .at-structure-dialog button:hover:not(:disabled) { background: #e9eddf; }
.at-root .at-structure-dialog button:disabled, .at-root .at-structure-dialog fieldset:disabled button { opacity: .42; cursor: default; }
.at-root .at-structure-dialog :is(input,select):focus-visible { outline: 2px solid #536e26; outline-offset: 2px; }
.at-root .at-manager-header { display: flex; justify-content: space-between; align-items: center; padding: 22px 28px 18px; gap: 16px; flex-shrink: 0; }
.at-root .at-manager-header span { font-size: 10px; letter-spacing: .15em; color: #717964; }
.at-root .at-manager-header h2 { font-size: 23px; font-weight: 650; margin: 4px 0 0; letter-spacing: -.04em; }
.at-root .at-manager-header > button { width: 44px; padding: 0; background: transparent; }
.at-root .at-manager-tabs { display: flex; gap: 6px; padding: 0 28px 18px; flex-shrink: 0; border-bottom: 1px solid #d8ddcf; }
.at-root .at-manager-tabs button { background: transparent; border-color: transparent; }
.at-root .at-manager-tabs button[aria-pressed="true"] { background: #273321; color: #fff; }
.at-root .at-manager-tabs button[aria-pressed="true"]:hover { background: #36432e; }
.at-root .at-manager-body { padding: 24px 28px; margin: 0; border: 0; min-width: 0; min-height: 0; overflow-y: auto; overscroll-behavior: contain; }
.at-root .at-manager-fields { min-width: 0; margin: 0; padding: 0; border: 0; }
.at-root .at-manager-body h3 { font-size: 18px; font-weight: 650; margin: 0; overflow-wrap: anywhere; }
.at-root .at-manager-body label:not(.at-manager-check) { display: grid; gap: 8px; font-size: 13px; font-weight: 550; min-width: 0; }
.at-root .at-manager-body :is(input:not([type="checkbox"]),select) { width: 100%; min-width: 0; min-height: 46px; border: 1px solid #c9cfbe; border-radius: 10px; background: white; color: #25291f; padding: 10px 12px; font-size: 14px; font-weight: 400; }
.at-root .at-manager-body input[type="checkbox"] { width: 18px; height: 18px; flex-shrink: 0; accent-color: #506b2b; cursor: pointer; }
.at-root .at-manager-hint { color: #657057; font-size: 12px; line-height: 1.7; margin: 0; }
.at-root .at-manager-columns { display: grid; grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr); gap: 28px; }
.at-root .at-manager-section-list { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.at-root .at-manager-section-list > p { margin-bottom: 4px; }
.at-root .at-manager-section-row { display: flex; align-items: center; border: 1px solid #d5dacb; border-radius: 12px; background: #ffffff80; padding: 6px; gap: 4px; }
.at-root .at-manager-section-row[data-selected="true"], .at-root .at-manager-project-row[data-selected="true"] { background: #e5efd7; border-color: #809969; }
.at-root .at-manager-section-row .at-manager-section-select { flex: 1; min-width: 0; display: flex; text-align: left; justify-content: flex-start; border: 0; background: transparent; padding: 10px 6px; gap: 12px; }
.at-root .at-manager-section-select > span:last-child { min-width: 0; display: grid; gap: 4px; }
.at-root .at-manager-section-select strong { font-size: 14px; overflow-wrap: anywhere; }
.at-root .at-manager-section-select small { font-size: 11px; color: #68745c; font-weight: 400; }
.at-root .at-manager-number { font-size: 11px; color: #6d7960; font-variant-numeric: tabular-nums; }
.at-root .at-manager-arrows { display: flex; gap: 3px; flex-shrink: 0; }
.at-root .at-manager-arrows button { min-width: 44px; width: 44px; padding: 0; background: transparent; border-color: transparent; }
.at-root .at-manager-section-list .at-manager-add { border-style: dashed; background: transparent; margin-top: 6px; }
.at-root .at-manager-detail { align-self: start; display: flex; flex-direction: column; gap: 18px; padding: 24px; border-radius: 14px; background: #fff; border: 1px solid #d8ddcf; min-width: 0; }
.at-root .at-manager-detail-title span { display: block; font-size: 11px; color: #68745c; margin-bottom: 6px; }
.at-root .at-manager-check { display: flex; align-items: center; gap: 10px; min-height: 44px; font-size: 13px; cursor: pointer; }
.at-root .at-structure-dialog .at-manager-primary { background: #273321; color: #fff; border-color: #273321; }
.at-root .at-structure-dialog .at-manager-primary:hover:not(:disabled) { background: #415437; }
.at-root .at-manager-placement { display: grid; grid-template-columns: minmax(0, 1.65fr) minmax(0, 1fr); gap: 24px; }
.at-root .at-manager-projects { min-width: 0; display: flex; flex-direction: column; gap: 12px; }
.at-root .at-manager-filters { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.at-root .at-manager-selection { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.at-root .at-manager-selection > span { font-size: 12px; color: #61734d; }
.at-root .at-manager-selection > button { margin-left: auto; background: transparent; border: 0; padding: 4px 8px; font-size: 12px; }
.at-root .at-manager-project-list { display: flex; flex-direction: column; gap: 6px; max-height: 400px; overflow-y: auto; overscroll-behavior: contain; padding: 3px; }
.at-root .at-manager-project-row { flex-shrink: 0; }
.at-root .at-manager-project-row { border: 1px solid #d8ddcf; border-radius: 10px; padding: 6px 8px; display: flex; align-items: center; gap: 4px; background: #fff; }
.at-root .at-manager-project-row label { flex: 1; min-width: 0; display: flex !important; align-items: center; gap: 10px !important; cursor: pointer; min-height: 48px; }
.at-root .at-manager-project-row label > span:last-child { overflow-wrap: anywhere; line-height: 1.5; font-size: 12px; font-weight: 500; }
.at-root .at-manager-project-row img, .at-root .at-manager-thumbnail { width: 48px; height: 40px; flex-shrink: 0; border-radius: 5px; object-fit: cover; background: #e8ebdf; }
.at-root .at-manager-thumbnail { display: grid; place-items: center; }
.at-root .at-manager-move { display: flex; flex-direction: column; align-self: start; gap: 16px; padding: 22px; background: #e9eddf; border-radius: 14px; min-width: 0; position: sticky; top: 0; }
.at-root .at-manager-new-fields { display: grid; gap: 16px; }
.at-root .at-manager-empty { text-align: center; padding: 36px 18px; font-size: 13px; line-height: 1.8; color: #68745c; }
.at-root .at-manager-create { max-width: 480px; margin: 0 auto; display: grid; gap: 20px; padding: 12px 0 24px; }
.at-root .at-manager-footer { border-top: 1px solid #d8ddcf; background: #f6f6f0; padding: 16px 28px; display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-shrink: 0; }
.at-root .at-manager-footer > div:first-child { font-size: 12px; line-height: 1.65; color: #516441; }
.at-root .at-manager-footer [role="alert"] { color: #a42d24; }
.at-root .at-manager-footer > button { flex-shrink: 0; }
@media (max-width: 767px) {
  .at-root .at-grid-settings, .at-root .at-management-toolbar { padding: 16px; }
  .at-root .at-management-toolbar .at-manager-actions { width: 100%; }
  .at-root .at-management-toolbar .at-manager-actions button { flex: 1 1 auto; }
  .at-root .at-grid-settings-heading { align-items: flex-start; flex-direction: column; gap: 4px; }
  .at-root .at-structure-dialog { width: calc(100vw - 16px); max-height: calc(100dvh - 16px); border-radius: 16px; }
  .at-root .at-manager-header { padding: 16px; }
  .at-root .at-manager-header h2 { font-size: 20px; }
  .at-root .at-manager-tabs { padding: 0 12px 12px; gap: 2px; }
  .at-root .at-manager-tabs button { flex: 1; padding: 8px 6px; font-size: 12px; }
  .at-root .at-manager-body { padding: 16px; }
  .at-root .at-manager-columns, .at-root .at-manager-placement { grid-template-columns: 1fr; gap: 20px; }
  .at-root .at-manager-detail, .at-root .at-manager-move { padding: 16px; position: static; }
  .at-root .at-manager-filters { grid-template-columns: 1fr; }
  .at-root .at-manager-project-list { max-height: 310px; }
  .at-root .at-manager-project-row img, .at-root .at-manager-thumbnail { width: 32px; height: 32px; }
  .at-root .at-manager-project-row label { gap: 6px !important; }
  .at-root .at-manager-footer { padding: 12px 16px; flex-wrap: wrap; }
  .at-root .at-manager-footer > div:first-child { flex: 1; min-width: 150px; }
  .at-root .at-manager-footer .at-manager-actions { width: 100%; }
  .at-root .at-manager-footer .at-manager-actions button { flex: 1; }
}
`
