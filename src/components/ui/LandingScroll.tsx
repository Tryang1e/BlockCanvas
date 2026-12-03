'use client'

import React from 'react'

/**
 * Dedicated Scroll Configuration for the Main Landing Page (craftopia.work)
 * Restores Native CSS Section Snap Scroll functionality and resets global scroll styles.
 */
export default function LandingScroll({ children }: { children: React.ReactNode }) {
  return (
    <>
      <style dangerouslySetInnerHTML={{
        __html: `
        /* Reset and enable native snap scroll behaviors */
        html, body {
          scroll-behavior: smooth !important;
          overflow-y: auto !important;
          overflow-x: hidden !important;
          height: auto !important;
          width: 100% !important;
        }

        /* Essential snap section configurations */
        .snap-section {
          height: 100vh !important;
          height: 100dvh !important;
          position: relative !important;
          overflow: hidden !important;
          /* Ensure snapping works if parent container is configured for it */
        }

        .landing-hub-section {
          display: flex;
          align-items: center;
          padding: 100px clamp(24px, 5vw, 80px) 32px;
          background: #faf9f5;
          border-bottom: 1px solid #e5e5dc;
        }

        html:has([data-landing-modal][open]) {
          overflow-y: hidden !important;
        }

        @media (max-width: 1099px), (max-height: 799px), (prefers-reduced-motion: reduce) {
          .snap-section:not(#hero-section) {
            height: auto !important;
            min-height: 100dvh;
            overflow: visible !important;
          }
          .landing-hub-section {
            padding-top: 108px;
            padding-bottom: 64px;
          }
          #about-section, #staff-section {
            padding-top: 100px;
            padding-bottom: 64px;
            transform: none !important;
          }
          #footer-section {
            position: relative !important;
            transform: none !important;
            opacity: 1 !important;
            pointer-events: auto !important;
            transition: none !important;
          }
        }

        @media (prefers-reduced-motion: reduce) {
          html, body { scroll-behavior: auto !important; }
        }
      `}} />
      {children}
    </>
  )
}
