'use client'

import { useLayoutEffect, useRef, useState } from 'react'
import { useGSAP } from '@gsap/react'
import { gsap } from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'
import { useShowcaseMotion } from './ShowcaseMotion'

gsap.registerPlugin(useGSAP, ScrollTrigger)

type Segment = { d: string; start: number; end: number; noteX: number; noteY: number; aligned: boolean; number: string }
type Margin = { x: number; y: number; start: number; end: number }
type Geometry = { width: number; height: number; segments: Segment[]; margins: Margin[] }

/** A quiet thread through the whitespace, underneath the moving photographs. */
export default function ShowcaseGalleryThread() {
  const root = useRef<SVGSVGElement>(null)
  const active = useShowcaseMotion()
  const [geometry, setGeometry] = useState<Geometry>({ width: 1, height: 1, segments: [], margins: [] })

  // Geometry also exists in the static/owner view; only the ink is animated.
  useLayoutEffect(() => {
    const wrapper = root.current?.parentElement
    const grid = wrapper?.querySelector<HTMLElement>('[id^="grid-"]:not([id^="grid-wrapper-"])')
    if (!wrapper || !grid) return
    let frame = 0
    let live = true
    const measure = () => {
      if (!live) return
      const bounds = wrapper.getBoundingClientRect()
      const cards = Array.from(grid.children).filter((child): child is HTMLElement => child instanceof HTMLElement && !!child.querySelector('.border.overflow-hidden'))
      const boxes = cards.map(card => {
        const box = card.getBoundingClientRect()
        return { left: box.left - bounds.left, right: box.right - bounds.left, width: box.width, top: box.top - bounds.top, bottom: box.bottom - bounds.top }
      })
      const segments = boxes.slice(1).flatMap((next, index) => {
        const previous = boxes[index]
        const gap = next.top - previous.bottom
        if (gap < 8) return []
        const bend = previous.bottom + gap / 2
        const inset = Math.min(28, previous.width * .09, next.width * .09)
        const sharedLeft = Math.max(previous.left, next.left) + inset
        const sharedRight = Math.min(previous.right, next.right) - inset
        const aligned = sharedLeft <= sharedRight
        const direction = next.left + next.right > previous.left + previous.right ? 1 : -1
        // Use the common column when the photographs overlap. Otherwise take
        // the shortest route between their facing edges, with two quiet bends.
        const fromX = aligned ? (sharedLeft + sharedRight) / 2 : direction > 0 ? previous.right - inset : previous.left + inset
        const toX = aligned ? fromX : direction > 0 ? next.left + inset : next.right - inset
        const turn = Math.sign(toX - fromX)
        const radius = Math.min(12, gap * .2, Math.abs(toX - fromX) / 2)
        const fromY = previous.bottom - 52
        const toY = next.top + 52
        const d = aligned
          ? `M ${fromX} ${fromY} V ${toY}`
          : `M ${fromX} ${fromY} V ${bend - radius} Q ${fromX} ${bend} ${fromX + turn * radius} ${bend} H ${toX - turn * radius} Q ${toX} ${bend} ${toX} ${bend + radius} V ${toY}`
        return [{ d, start: previous.bottom, end: next.top, aligned, noteX: aligned ? fromX : (fromX + toX) / 2, noteY: bend, number: String(index + 2).padStart(2, '0') }]
      })
      // Only the generous side gutters receive a small registration mark.
      // Centered photographs and compact screens keep their breathing room.
      const margins = bounds.width < 820 ? [] : boxes.flatMap(box => {
        const left = box.left
        const right = bounds.width - box.right
        if (Math.max(left, right) < 260 || Math.abs(left - right) < 100) return []
        return [{ x: left > right ? left / 2 : box.right + right / 2, y: (box.top + box.bottom) / 2, start: box.top, end: box.bottom }]
      })
      const next = { width: bounds.width, height: bounds.height, segments, margins }
      setGeometry(previous => JSON.stringify(previous) === JSON.stringify(next) ? previous : next)
    }
    const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(measure) }
    const resize = new ResizeObserver(schedule)
    resize.observe(wrapper)
    const mutations = new MutationObserver(schedule)
    mutations.observe(grid, { childList: true })
    wrapper.addEventListener('load', schedule, true)
    void document.fonts.ready.then(() => { if (live) schedule() })
    measure()
    return () => {
      live = false
      cancelAnimationFrame(frame)
      resize.disconnect()
      mutations.disconnect()
      wrapper.removeEventListener('load', schedule, true)
    }
  }, [])

  useGSAP(() => {
    const svg = root.current
    if (!svg || !active) return
    const paths = svg.querySelectorAll<SVGPathElement>('.sc-thread-draw')
    const notes = svg.querySelectorAll<SVGGElement>('.sc-thread-note-motion')
    const compact = window.matchMedia('(max-width: 639px)').matches
    geometry.segments.forEach((segment, index) => {
      const passage = gsap.timeline({
        scrollTrigger: {
          trigger: svg, start: `top+=${segment.start} 95%`, end: `top+=${segment.end} 15%`,
          scrub: .65, invalidateOnRefresh: true,
        },
      })
      // A short accent passes along the permanent hairline, then recedes.
      // Keep fractional offsets because the path is normalized to length 1.
      passage.fromTo(paths[index], { strokeDashoffset: .24 }, { strokeDashoffset: -1, autoRound: false, duration: 1, ease: 'none' }, 0)
        .fromTo(paths[index], { opacity: 0 }, { opacity: 1, duration: .18, ease: 'sine.out' }, 0)
        .to(paths[index], { opacity: 0, duration: .22, ease: 'sine.in' }, .78)
        .fromTo(notes[index], { y: compact ? 3 : 8 }, { y: compact ? -3 : -8, duration: 1, ease: 'none' }, 0)
        .fromTo(notes[index], { opacity: .26 }, { opacity: .65, duration: .35, ease: 'none' }, .1)
        .to(notes[index], { opacity: .26, duration: .3, ease: 'none' }, .7)
      const tick = notes[index]?.querySelector('.sc-thread-tick')
      if (tick) passage.fromTo(tick, { scaleX: .4, transformOrigin: 'right center' }, { scaleX: 1, duration: .5, ease: 'sine.out' }, .1)
        .to(tick, { scaleX: .55, duration: .4, ease: 'sine.in' }, .6)
    })
    const margins = svg.querySelectorAll<SVGGElement>('.sc-margin-motion')
    geometry.margins.forEach((margin, index) => {
      const mark = margins[index]
      const passage = gsap.timeline({ scrollTrigger: {
        trigger: svg, start: `top+=${margin.start} bottom`, end: `top+=${margin.end} top`, scrub: .65, invalidateOnRefresh: true,
      } })
      passage.fromTo(mark, { y: 28 }, { y: -28, duration: 1, ease: 'none' }, 0)
        .fromTo(mark, { opacity: .12 }, { opacity: .5, duration: .45, ease: 'sine.out' }, 0)
        .to(mark, { opacity: .12, duration: .45, ease: 'sine.in' }, .55)
      const needle = mark.querySelector('.sc-margin-needle')
      if (needle) passage.fromTo(needle, { x: -28 }, { x: 28, duration: 1, ease: 'none' }, 0)
    })
  }, { scope: root, dependencies: [active, geometry], revertOnUpdate: true })

  return <svg ref={root} className="sc-gallery-thread" data-sc-thread aria-hidden="true" focusable="false" viewBox={`0 0 ${geometry.width} ${geometry.height}`} preserveAspectRatio="none">
    {geometry.segments.map((segment, index) => <g key={index}>
      <path className="sc-thread-base" d={segment.d} vectorEffect="non-scaling-stroke" />
      <path className="sc-thread-draw" d={segment.d} pathLength={1} vectorEffect="non-scaling-stroke" />
      <g className="sc-thread-note" transform={`translate(${segment.noteX}, ${segment.noteY})`}><g className="sc-thread-note-motion">
        {segment.aligned && <path className="sc-thread-tick" d="M -22 0 H -5" vectorEffect="non-scaling-stroke" />}
        <text x={segment.aligned ? 12 : 0} y={segment.aligned ? 3.5 : -10} textAnchor={segment.aligned ? 'start' : 'middle'}>{segment.number}</text>
      </g></g>
    </g>)}
    {geometry.margins.map((margin, index) => <g key={`margin-${index}`} className="sc-margin-mark" transform={`translate(${margin.x}, ${margin.y})`}><g className="sc-margin-motion">
      <path className="sc-margin-rule" d="M -36 0 H 36 M -36 -2 V 2 M 36 -2 V 2" vectorEffect="non-scaling-stroke" />
      <path className="sc-margin-needle" d="M 0 -6 V 6" vectorEffect="non-scaling-stroke" />
    </g></g>)}
  </svg>
}
