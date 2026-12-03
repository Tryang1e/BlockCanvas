'use client'

import { useState } from 'react'

/** The fallback is an architectural block drawing, never an invented project. */
export default function ShowcaseImage({ src, alt, eager = false }: { src: string | null; alt: string; eager?: boolean }) {
  const [failedSource, setFailedSource] = useState<string | null>(null)
  return (
    <div className="sc-image">
      {src && failedSource !== src ? (
        // Keep the existing portfolio's unrestricted user-uploaded image hosts.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt={alt} fetchPriority={eager ? 'high' : undefined} loading={eager ? 'eager' : 'lazy'} decoding="async" onError={() => setFailedSource(src)} data-sc-image />
      ) : (
        <div className="sc-image-fallback" role={alt ? 'img' : undefined} aria-label={alt ? `${alt} · 등록된 이미지 없음` : undefined} aria-hidden={!alt || undefined}>
          <svg viewBox="0 0 560 320" fill="none" aria-hidden="true">
            <g stroke="currentColor" strokeWidth="1.5" strokeLinejoin="miter">
              <path d="m80 190 200-115 200 115-200 115Z M80 190v-40l200 115 200-115v40 M280 265v40" opacity=".3" />
              <path d="m160 144 80-46 80 46-80 46Z M160 144v68l80 46 80-46v-68 M240 190v68" />
              <path d="m240 98 80-46 80 46-80 46Z M320 144v68l80-46V98" />
              <path d="m320 166 80-46 80 46-80 46Z M400 212v46l80-46v-46 M320 212l80 46" opacity=".55" />
              <path d="m80 236 80-46 M400 75l40-23 M440 52v24 M440 52h-24" opacity=".4" />
            </g>
          </svg>
        </div>
      )}
    </div>
  )
}
