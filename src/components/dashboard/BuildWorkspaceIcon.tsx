type Workspace = 'plots' | 'schematic' | 'world'

/** Separate SVG groups let each workspace move in a way that matches its content. */
export default function BuildWorkspaceIcon({ workspace, className }: { workspace: Workspace; className?: string }) {
  return <svg className={className} viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" aria-hidden="true" focusable="false">
    {workspace === 'plots' && <>
      <path data-motion-part="plot-shadow" d="m7 27 9 3 9-3-9-3Z" fill="currentColor" stroke="none" opacity=".14" />
      <g data-motion-part="plot-block">
        <path d="m5 11 11-6 11 6-11 6Z" fill="currentColor" fillOpacity=".28" />
        <path d="m5 11 11 6v12L5 23Z" fill="currentColor" fillOpacity=".13" />
        <path d="m16 17 11-6v12l-11 6Z" fill="currentColor" fillOpacity=".36" />
        <path d="m5 15 4 2v3l4 2v-3l3 2m0 0 4-2v-3l4-2v3l3-2" strokeWidth="1.3" />
        <path d="m10 8 11 6m-9 1 10-6" opacity=".5" strokeWidth="1" />
      </g>
    </>}
    {workspace === 'schematic' && <>
      <g data-motion-part="sheet-bottom"><path d="m4 21 12-6 12 6-12 6Z" fill="currentColor" fillOpacity=".12" /></g>
      <g data-motion-part="sheet-middle"><path d="m4 16 12-6 12 6-12 6Z" fill="currentColor" fillOpacity=".2" /></g>
      <g data-motion-part="sheet-top">
        <path d="m4 11 12-6 12 6-12 6Z" fill="currentColor" fillOpacity=".12" />
        <path d="m10 8 12 6m-12 0 12-6m-9-1 12 6m-18 0 12-6" strokeWidth=".8" opacity=".65" />
        <path d="m12 11 4-2 4 2-4 2Z" fill="currentColor" strokeWidth="1" />
      </g>
    </>}
    {workspace === 'world' && <g data-motion-part="world-globe">
      <circle cx="16" cy="16" r="12" fill="currentColor" fillOpacity=".08" />
      <path d="M16 4c-7 7-7 17 0 24m0-24c7 7 7 17 0 24M4 16h24M7 8c6 4 12 4 18 0M7 24c6-4 12-4 18 0" strokeWidth="1" opacity=".42" />
      <path d="M8 10h7v3h-3v4H9v-3H6v-2h2Zm11-2h4v3h3v5h-4v4h-4v-6h-3v-3h4ZM12 21h4v3h-2v3h-2Z" fill="currentColor" fillOpacity=".62" stroke="none" />
    </g>}
  </svg>
}
