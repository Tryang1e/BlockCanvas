'use client'

import { useState } from 'react'

/** An absent/broken image becomes a quiet architectural drawing, never a fake project. */
export default function AtlasImage({ src, alt, eager = false }: { src: string | null; alt: string; eager?: boolean }) {
  const [failedSource, setFailedSource] = useState<string | null>(null)
  return (
    <div className="at-image">
      {src && failedSource !== src ? (
        // Existing portfolios accept arbitrary user image hosts; use their original asset URL.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt={alt} loading={eager ? 'eager' : 'lazy'} fetchPriority={eager ? 'high' : undefined} decoding="async" onError={() => setFailedSource(src)} />
      ) : (
        <div className="at-image-placeholder" role="img" aria-label={`${alt} · 등록된 이미지 없음`}>
          <svg viewBox="0 0 220 180" fill="none" aria-hidden="true"><path d="m110 15 78 45v70l-78 45-78-45V60Z M32 60l78 45 78-45 M110 105v70 M110 15v90 M32 130l78-45 78 45 M71 37v70l78 46 M149 37v70l-78 46" stroke="currentColor" strokeWidth=".8" /></svg>
        </div>
      )}
    </div>
  )
}
