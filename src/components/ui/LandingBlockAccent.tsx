'use client'

import { useEffect, useRef } from 'react'
import { gsap } from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'
import styles from './LandingBlockAccent.module.css'

if (typeof window !== 'undefined') {
  gsap.registerPlugin(ScrollTrigger)
}

type Variant = 'about' | 'creators'
type Cube = { x: number; y: number; z: number; top: boolean }

// Fixed heights keep the server render and hydration identical.
const HEIGHTS: Record<Variant, number[][]> = {
  about: [
    [0, 1, 1, 0],
    [1, 3, 2, 1],
    [1, 2, 2, 1],
    [0, 0, 1, 0],
  ],
  creators: [
    [0, 1, 1, 0],
    [1, 2, 3, 1],
    [1, 1, 2, 1],
    [0, 1, 0, 0],
  ],
}

const CUBES = Object.fromEntries(
  Object.entries(HEIGHTS).map(([variant, rows]) => {
    const cubes: Cube[] = []
    rows.forEach((row, y) => row.forEach((height, x) => {
      for (let z = 0; z < height; z++) {
        cubes.push({ x, y, z, top: z === height - 1 })
      }
    }))
    // Paint back to front; entrance order is independently sorted by layer.
    cubes.sort((a, b) => a.x + a.y - b.x - b.y || a.z - b.z)
    return [variant, cubes]
  }),
) as Record<Variant, Cube[]>

export default function LandingBlockAccent({ variant }: { variant: Variant }) {
  const rootRef = useRef<HTMLDivElement>(null)
  const sceneRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const root = rootRef.current
    const scene = sceneRef.current
    const section = root?.closest('section')
    if (!root || !scene || !section) return

    const mm = gsap.matchMedia(root)

    mm.add('(prefers-reduced-motion: no-preference)', () => {
      const cubes = Array.from(root.querySelectorAll<SVGSVGElement>('[data-block-cube]'))
        .sort((a, b) => Number(a.dataset.layer) - Number(b.dataset.layer))

      gsap.fromTo(cubes, { y: 48, opacity: 0 }, {
        y: 0,
        opacity: 1,
        duration: 0.5,
        stagger: 0.045,
        ease: 'steps(6)',
        scrollTrigger: {
          trigger: section,
          start: 'top 70%',
          toggleActions: 'play none none reverse',
        },
      })
    })

    mm.add('(prefers-reduced-motion: no-preference) and (min-width: 1024px)', () => {
      // Separate wrapper keeps scroll drift from replacing each cube's build transform.
      gsap.fromTo(scene, { y: 14 }, {
        y: -10,
        ease: 'none',
        scrollTrigger: {
          trigger: section,
          start: 'top bottom',
          end: 'bottom top',
          scrub: 0.8,
        },
      })
    })

    return () => mm.revert()
  }, [variant])

  return (
    <div ref={rootRef} className={`${styles.root} ${styles[variant]}`} aria-hidden="true">
      <div ref={sceneRef} className={styles.scene}>
        <svg className={styles.footprint} viewBox="0 0 180 150" fill="none" focusable="false">
          <path d="M80 59 152 95 80 131 8 95Z" />
          <path d="M44 77 116 113M116 77 44 113" />
        </svg>
        {CUBES[variant].map(({ x, y, z, top }) => (
          <svg
            key={`${x}-${y}-${z}`}
            className={styles.cube}
            data-block-cube
            data-layer={z}
            viewBox="0 0 32 36"
            fill="none"
            focusable="false"
            style={{ left: 64 + (x - y) * 16, top: 44 + (x + y) * 8 - z * 20 }}
          >
            <path d="M0 8 16 16V36L0 28Z" fill="#D6D2C5" />
            <path d="M16 16 32 8V28L16 36Z" fill="#BEBCAF" />
            <path d="M16 0 32 8 16 16 0 8Z" fill={top ? '#ABB6A0' : '#E5E2D8'} />
            <path d="M16 0 32 8 16 16 0 8Z" stroke="#FAF9F5" strokeOpacity="0.35" strokeWidth="0.5" />
            <path d="M16 16V36" stroke="#FAF9F5" strokeOpacity="0.25" strokeWidth="0.5" />
            <rect x="4" y="17" width="3" height="3" fill="#BAB7AA" opacity="0.4" />
            <rect x="10" y="25" width="2" height="2" fill="#F4F1E7" opacity="0.6" />
            <rect x="24" y="18" width="3" height="3" fill="#989D8C" opacity="0.3" />
            {top && <path d="M9 7 13 5 17 7 13 9ZM20 8 23 6.5 26 8 23 9.5Z" fill="#D4DACB" opacity="0.55" />}
          </svg>
        ))}
      </div>
    </div>
  )
}
