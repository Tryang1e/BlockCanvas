'use client'

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useGSAP } from '@gsap/react'
import { gsap } from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'

gsap.registerPlugin(useGSAP, ScrollTrigger)

// Sortable roots stay still. Each boundary owns separate entry/exit variables.
const SECTION = '[data-at-section-id], [id^="section-"]'
const CONTENT = '[data-at-surface], :scope > .w-full > .transform-gpu'
const GRID = '[id^="grid-"].grid'
const CELL = ':scope > div:has(> .break-inside-avoid)'
const SURFACE = ':scope > .break-inside-avoid > div > .overflow-hidden'
const EDITOR = '.fixed.inset-0:has(input[aria-label="본문 폭(픽셀)"]), .at-structure-dialog[open]'
type Box = { left: number; top: number; width: number; height: number }
type Scene = { id: string; type: string; root: HTMLElement; surface: HTMLElement; entry: HTMLElement; exit: HTMLElement }
type Handoff = { from: Scene; to: Scene; timeline: gsap.core.Timeline }
type GridRow = { center: number; surfaces: HTMLElement[] }
const mix = (a: number, b: number, p: number) => a + (b - a) * p
const interpolate = (from: Box, to: Box, p: number): Box => ({
  left: mix(from.left, to.left, p), top: mix(from.top, to.top, p),
  width: mix(from.width, to.width, p), height: mix(from.height, to.height, p),
})
// A shared curve lets the surface and its frame enter/leave a handoff gently.
const smoothProgress = (progress: number) => {
  const p = Math.max(0, Math.min(1, progress))
  return p * p * (3 - 2 * p)
}

export default function AtlasStoryMotion({ children, layoutKey, isOwner }: {
  children: ReactNode; layoutKey: number; isOwner: boolean
}) {
  const root = useRef<HTMLDivElement>(null)
  const [preview, setPreview] = useState(false)

  useEffect(() => {
    const collection = root.current
    const scope = collection?.closest<HTMLElement>('.at-root')
    if (!collection || !scope || !isOwner) return
    scope.dataset.atPreview = String(preview)
    collection.dispatchEvent(new CustomEvent('atlas-preview-change', { bubbles: true, detail: { preview } }))
    return () => {
      delete scope.dataset.atPreview
      collection.dispatchEvent(new CustomEvent('atlas-preview-change', { bubbles: true, detail: { preview: false } }))
    }
  }, [isOwner, preview])

  useGSAP(() => {
    const collection = root.current
    const scope = collection?.closest<HTMLElement>('.at-root')
    const frame = scope?.querySelector<HTMLElement>('.at-story-frame')
    if (!collection || !scope || !frame || (isOwner && !preview)) return
    const media = gsap.matchMedia()
    media.add({ motion: '(prefers-reduced-motion: no-preference)', mobile: '(max-width: 639px)' }, context => {
      if (!context.conditions?.motion) return
      const mobile = !!context.conditions.mobile
      let score: gsap.Context | undefined
      let heroTrigger: ScrollTrigger | undefined, heroTimeline: gsap.core.Timeline | undefined
      let gridTrigger: ScrollTrigger | undefined, gridTimeline: gsap.core.Timeline | undefined
      let activeGrid: HTMLElement | undefined
      let restoreFocus: HTMLElement | null = null
      let sections: HTMLElement[] = [], cards: HTMLElement[] = [], gridCells: HTMLElement[] = []
      let scenes: Scene[] = [], handoffs: Handoff[] = []
      const imageSequenceScenes = new Set<Scene>()
      const gridRows = new Map<Scene, GridRow[]>()
      let hover: HTMLElement | null = null
      let source: Box | undefined, entry: Box | undefined
      let drawFrame = 0, buildFrame = 0
      let resizeTimer: number | undefined
      let disposed = false, rebuilding = false
      let gridFinished = Boolean(window.location.hash)
      let signature = ''
      const dimensions = new WeakMap<Element, string>()
      const marked = new Set<HTMLElement>()
      const cover = scope.querySelector<HTMLElement>('[data-at-cover]')
      const stage = scope.querySelector<HTMLElement>('.at-cover-stage')
      const banner = scope.querySelector<HTMLElement>('[data-at-banner]')
      const contact = scope.querySelector<HTMLElement>('[data-at-contact-surface]')
      const docBox = (el: HTMLElement): Box => {
        const r = el.getBoundingClientRect()
        return { left: r.left, top: r.top + window.scrollY, width: r.width, height: r.height }
      }
      const mark = (el: HTMLElement, value: string) => { el.dataset.atStorySurface = value; marked.add(el) }
      const resetMarks = () => {
        marked.forEach(el => { delete el.dataset.atStorySurface; delete el.dataset.atStoryStrip; delete el.dataset.atSceneActive })
        marked.clear()
      }
      const fingerprint = () => Array.from(collection.querySelectorAll<HTMLElement>(SECTION)).map(section =>
        [section.dataset.atSectionId || section.id, section.dataset.atSectionType, section.dataset.atSectionPublic,
          section.dataset.atContentPresent, section.querySelector<HTMLElement>(CONTENT)?.textContent?.trim()].join(':')
      ).join('|')
      const sceneBox = (scene: Scene, side: 'entry' | 'exit'): Box => {
        const r = scene[side].getBoundingClientRect()
        const height = Math.min(r.height, window.innerHeight * .48)
        return { left: r.left, top: side === 'exit' ? r.bottom - height : r.top, width: r.width, height }
      }
      const rowBox = (row: GridRow): Box => {
        const bounds = row.surfaces.map(surface => surface.getBoundingClientRect())
        const left = Math.min(...bounds.map(box => box.left)), top = Math.min(...bounds.map(box => box.top))
        return { left, top, width: Math.max(...bounds.map(box => box.right)) - left, height: Math.max(...bounds.map(box => box.bottom)) - top }
      }
      // Image-to-image chapters share a row-wide frame. Its reading position
      // continues through the boundary instead of jumping between corner cards.
      const readingBox = (scene: Scene): Box => {
        const rows = gridRows.get(scene)
        if (!rows?.length) return sceneBox(scene, 'entry')
        const readingY = window.innerHeight * .48 - scene.surface.getBoundingClientRect().top
        const next = rows.findIndex(row => row.center >= readingY)
        if (next <= 0) return rowBox(rows[next === 0 ? 0 : rows.length - 1])
        const from = rows[next - 1], to = rows[next]
        return interpolate(rowBox(from), rowBox(to), gsap.utils.clamp(0, 1, (readingY - from.center) / Math.max(1, to.center - from.center)))
      }
      const draw = () => {
        drawFrame = 0
        if (disposed || rebuilding || document.hidden || scope.querySelector(EDITOR)) { frame.style.opacity = '0'; return }
        const activeHandoff = handoffs.find(handoff => handoff.timeline.scrollTrigger?.isActive ||
          (handoff.timeline.progress() > .001 && handoff.timeline.progress() < .999))
        if (heroTrigger?.isActive || gridTrigger?.isActive || activeHandoff) delete frame.dataset.atFollowing
        const vh = window.innerHeight
        let box: Box | undefined
        if (heroTrigger && source && entry && window.scrollY <= heroTrigger.end) {
          const p = heroTimeline?.progress() ?? heroTrigger.progress
          const top = source.top - window.scrollY + (heroTrigger.pin && heroTrigger.isActive ? window.scrollY - heroTrigger.start : 0)
          box = interpolate({ ...source, top }, { ...entry, top: entry.top - window.scrollY, height: Math.min(entry.height, vh * .66) }, p)
        } else if (!heroTrigger && banner && banner.getBoundingClientRect().bottom > vh * .28) box = banner.getBoundingClientRect()
        else if ((gridTrigger?.isActive || (gridTimeline && gridTimeline.progress() > .001 && gridTimeline.progress() < .999)) && cards.length) {
          const p = gridTimeline?.progress() ?? gridTrigger?.progress ?? 0
          box = interpolate(cards[0].getBoundingClientRect(), cards[Math.min(1, cards.length - 1)].getBoundingClientRect(), Math.sin(Math.PI * p))
          const gridScene = scenes.find(scene => activeGrid && scene.root.contains(activeGrid))
          if (gridScene && imageSequenceScenes.has(gridScene) && p > .82) {
            box = interpolate(box, readingBox(gridScene), smoothProgress((p - .82) / .18))
          }
        } else if (activeHandoff) {
          const imageSequence = activeHandoff.from.type === 'image_grid' && activeHandoff.to.type === 'image_grid'
          const from = imageSequence ? readingBox(activeHandoff.from) : sceneBox(activeHandoff.from, 'exit')
          const to = imageSequence ? readingBox(activeHandoff.to) : sceneBox(activeHandoff.to, 'entry')
          const progress = activeHandoff.timeline.progress()
          box = interpolate(from, to, imageSequence ? smoothProgress(progress) : progress)
        } else if (hover?.isConnected && hover.getBoundingClientRect().bottom > 140 && hover.getBoundingClientRect().top < vh * .8) box = hover.getBoundingClientRect()
        else if (contact && contact.getBoundingClientRect().top < vh * .7) box = contact.getBoundingClientRect()
        else {
          // Once a handoff completes, keep its destination until it leaves view.
          const arrived = [...handoffs].reverse().find(handoff => handoff.timeline.progress() >= .999 && handoff.timeline.scrollTrigger?.progress === 1)?.to
          const arrivedBox = arrived?.root.getBoundingClientRect()
          const visible = arrived && arrivedBox && arrivedBox.bottom > 150 && arrivedBox.top < vh * .72 ? arrived
            : scenes.find(scene => { const r = scene.root.getBoundingClientRect(); return r.bottom > 150 && r.top < vh * .72 })
          if (visible) {
            const card = Array.from(visible.root.querySelectorAll<HTMLElement>(`${GRID} > div`))
              .map(cell => cell.querySelector<HTMLElement>(SURFACE)).find(el => el && el.getBoundingClientRect().bottom > 140)
            box = imageSequenceScenes.has(visible) ? readingBox(visible) : (card || visible.surface).getBoundingClientRect()
          }
        }
        if (!box || box.width < 1 || box.top >= vh - 20 || box.top + box.height <= 90) { frame.style.opacity = '0'; return }
        const top = Math.max(92, box.top - 7), bottom = Math.min(vh - 24, box.top + box.height + 7)
        const left = Math.max(8, box.left - 7), right = Math.min(window.innerWidth - 8, box.left + box.width + 7)
        if (bottom <= top || right <= left) { frame.style.opacity = '0'; return }
        frame.style.transform = `translate3d(${left}px,${top}px,0)`
        frame.style.width = `${right - left}px`; frame.style.height = `${bottom - top}px`; frame.style.opacity = '1'
      }
      const requestDraw = () => { if (!drawFrame) drawFrame = requestAnimationFrame(draw) }
      const resizeObserver = new ResizeObserver(entries => {
        let changed = false
        for (const item of entries) {
          const size = `${Math.round(item.contentRect.width)}:${Math.round(item.contentRect.height)}`
          const before = dimensions.get(item.target)
          dimensions.set(item.target, size)
          if (before !== undefined && before !== size) changed = true
        }
        if (changed && !rebuilding) scheduleResizeBuild()
      })
      const build = () => {
        buildFrame = 0
        if (disposed) return
        rebuilding = true
        const anchor = window.scrollY > 120 ? scenes.find(scene => scene.root.isConnected && scene.root.getBoundingClientRect().bottom > 130) : undefined
        const anchorTop = anchor?.root.getBoundingClientRect().top
        resizeObserver.disconnect(); score?.revert(); resetMarks()
        delete scope.dataset.atStory
        heroTrigger = undefined; heroTimeline = undefined; gridTrigger = undefined; gridTimeline = undefined
        source = undefined; entry = undefined; hover = null; handoffs = []
        sections = Array.from(collection.querySelectorAll<HTMLElement>(SECTION))
        signature = fingerprint()
        gridCells = Array.from(collection.querySelectorAll<HTMLElement>(`${GRID} > div:has(> .break-inside-avoid)`))
        scenes = sections.flatMap(section => {
          const surface = section.querySelector<HTMLElement>(CONTENT)
          if (!surface || section.dataset.atSectionPublic === 'false' || section.dataset.atContentPresent === 'false' ||
            !section.getClientRects().length || surface.offsetHeight < 2) return []
          const anchors = Array.from(section.querySelectorAll<HTMLElement>(`${GRID} > div`))
            .map(cell => cell.querySelector<HTMLElement>(SURFACE)).filter((el): el is HTMLElement => !!el)
          return [{ id: section.dataset.atSectionId || section.id, type: section.dataset.atSectionType || (anchors.length ? 'image_grid' : 'text'),
            root: section, surface, entry: anchors[0] || surface, exit: anchors[anchors.length - 1] || surface }]
        })
        if (contact) scenes.push({ id: 'atlas-contact', type: 'contact', root: contact.parentElement || contact, surface: contact, entry: contact, exit: contact })
        imageSequenceScenes.clear(); gridRows.clear()
        scenes.slice(1).forEach((scene, index) => {
          const previous = scenes[index]
          if (previous.type === 'image_grid' && scene.type === 'image_grid') {
            imageSequenceScenes.add(previous); imageSequenceScenes.add(scene)
          }
        })
        imageSequenceScenes.forEach(scene => {
          const surfaceTop = scene.surface.getBoundingClientRect().top
          const rows = new Map<number, HTMLElement[]>()
          scene.root.querySelectorAll<HTMLElement>(`${GRID} > div`).forEach(cell => {
            const card = cell.querySelector<HTMLElement>(SURFACE)
            if (!card) return
            const row = rows.get(cell.offsetTop) || []
            row.push(card); rows.set(cell.offsetTop, row)
          })
          gridRows.set(scene, Array.from(rows.values()).map(surfaces => {
            const bounds = surfaces.map(surface => surface.getBoundingClientRect())
            return { surfaces, center: (Math.min(...bounds.map(box => box.top)) + Math.max(...bounds.map(box => box.bottom))) / 2 - surfaceTop }
          }).sort((a, b) => a.center - b.center))
        })
        const firstScene = scenes[0]
        const firstContent = firstScene?.surface
        const firstGrid = scenes.map(scene => scene.root.querySelector<HTMLElement>(GRID)).find(grid => grid && grid.querySelectorAll(CELL).length > 1)
        activeGrid = firstGrid || undefined
        const cells = firstGrid ? Array.from(firstGrid.querySelectorAll<HTMLElement>(CELL)) : []
        cards = cells.slice(0, 4).map(cell => cell.querySelector<HTMLElement>(SURFACE)).filter((el): el is HTMLElement => !!el)
        if (scope.querySelector(EDITOR)) { rebuilding = false; frame.style.opacity = '0'; return }
        scope.dataset.atStory = 'motion'
        score = gsap.context(() => {
          scenes.forEach(scene => {
            mark(scene.surface, 'content')
            gsap.set(scene.surface, { x: 0, y: 0, scale: 1, opacity: 1, filter: 'none',
              '--at-entry-x': '0px', '--at-entry-y': '0px', '--at-entry-cut': '0%', '--at-exit-x': '0px', '--at-exit-cut': '0%' })
          })
          if (cover && stage && banner && firstContent) {
            const coverBox = docBox(cover)
            source = docBox(banner); entry = docBox(firstScene.entry)
            const firstBox = docBox(firstContent)
            const start = Math.max(0, coverBox.top - 104)
            const end = Math.max(start + 100, firstBox.top - window.innerHeight * .38)
            const canPin = !mobile && coverBox.height <= window.innerHeight - 150 && end - start < window.innerHeight * 1.5
            const shade = banner.querySelector('.at-hero-shade')
            if (canPin) {
              const imageSectionFirst = !!firstGrid && firstContent.contains(firstGrid)
              if (!imageSectionFirst) mark(firstContent, 'entry')
              const timeline = gsap.timeline({ onUpdate: requestDraw, scrollTrigger: {
                id: `atlas:hero:${firstScene.id}`, trigger: stage, start, end, pin: stage, pinSpacing: false, scrub: .35,
                onUpdate: requestDraw, onRefresh: requestDraw,
              } })
              timeline.to(cover, { x: -window.innerWidth * 1.02, duration: 1, ease: 'power1.inOut' }, 0)
              if (!imageSectionFirst) timeline.fromTo(firstContent,
                { '--at-entry-x': `${window.innerWidth}px`, '--at-entry-y': `${Math.max(-window.innerHeight * .5, coverBox.top - firstBox.top)}px` },
                { '--at-entry-x': '0px', '--at-entry-y': '0px', duration: 1, ease: 'power1.inOut' }, 0)
              if (shade) timeline.to(shade, { opacity: 0, duration: .5 }, 0)
              heroTrigger = timeline.scrollTrigger; heroTimeline = timeline
            } else {
              // Never scale the cover image during load, resize, or scroll.
              const timeline = gsap.timeline({ onUpdate: requestDraw, scrollTrigger: {
                id: `atlas:hero:${firstScene.id}`, trigger: stage, start: 'top top', end: 'bottom 35%', scrub: .3,
              } })
              timeline.to(cover, { x: mobile ? -18 : -48, duration: 1, ease: 'none' }, 0)
              if (shade) timeline.to(shade, { opacity: 0, duration: 1 }, 0)
              heroTrigger = timeline.scrollTrigger; heroTimeline = timeline
            }
          }
          if (firstGrid && cards.length > 1 && !mobile && !gridFinished) {
            const gridBox = firstGrid.getBoundingClientRect(), vw = window.innerWidth, vh = window.innerHeight
            const stripWidth = Math.min(gridBox.width * .57, 640), gap = Math.min(32, vw * .022)
            const poses = cards.map(card => { const box = card.getBoundingClientRect(); return {
              x: box.left - gridBox.left, y: box.top - gridBox.top, height: box.height,
              scale: Math.min(2.6, stripWidth / Math.max(1, box.width)),
            } })
            const surfaceHeight = Math.min(vh * .59, Math.max(...poses.map(pose => pose.height * pose.scale)))
            const hiddenBottom = Math.max(0, gridBox.height - surfaceHeight)
            const gridScene = scenes.find(scene => scene.root.contains(firstGrid))
            if (gridScene) gridScene.surface.dataset.atStoryStrip = 'true'
            gridTimeline = gsap.timeline({ onUpdate: requestDraw, scrollTrigger: {
              id: `atlas:strip:${gridScene?.id || firstGrid.id}`, trigger: firstGrid, start: 'top 25%', end: `+=${Math.min(440, vh * .52)}`, pin: firstGrid,
              pinType: 'transform', pinSpacing: true, scrub: .4, anticipatePin: 1, onUpdate: requestDraw, onRefresh: requestDraw,
            } })
            cards.forEach((card, index) => {
              mark(card, 'card')
              const pose = poses[index], stripX = index * (stripWidth + gap) - pose.x
              gridTimeline!.fromTo(card, { x: stripX + vw * .2, y: -pose.y, scale: pose.scale, transformOrigin: '0 0', zIndex: 5 }, {
                x: stripX - stripWidth * .56, y: -pose.y, scale: pose.scale, duration: .46, ease: 'none',
              }, 0).to(card, { x: 0, y: 0, scale: 1, duration: .54, ease: 'power2.inOut' }, .46)
            })
            gsap.set(cells.slice(0, 4), { zIndex: 2 })
            if (cells.length > 4) gridTimeline.fromTo(cells.slice(4), { autoAlpha: 0 }, { autoAlpha: 1, duration: .18 }, .82)
            gridTimeline.fromTo(firstGrid, { clipPath: `inset(-20px -100vw ${hiddenBottom}px -100vw)` },
              { clipPath: 'inset(-20px -100vw 0px -100vw)', duration: .54, ease: 'power2.inOut' }, .46)
            gridTrigger = gridTimeline.scrollTrigger
          }
          // One clock couples departure and arrival; no extra scroll length or pins.
          scenes.slice(1).forEach((to, index) => {
            const from = scenes[index]
            const isVideo = from.type === 'video_slider' || to.type === 'video_slider'
            const imageSequence = from.type === 'image_grid' && to.type === 'image_grid'
            const distance = mobile ? 16 : to.type === 'contact' ? 36 : from.type === 'image_grid' ? 64 : 46
            const length = () => Math.max(48, Math.min(window.innerHeight * (imageSequence ? .46 : mobile ? .2 : .28), from.root.offsetHeight * (imageSequence ? .5 : .38), to.root.offsetHeight * (imageSequence ? .5 : .38)))
            const timeline = gsap.timeline({ onUpdate: requestDraw, scrollTrigger: {
              id: `atlas:join:${from.id}:${to.id}`, trigger: to.root,
              start: () => Math.max(0, docBox(to.root).top - window.innerHeight * .83,
                firstGrid && from.root.contains(firstGrid) ? gridTrigger?.end || 0 : 0,
                index === 0 ? heroTrigger?.end || 0 : handoffs[index - 1]?.timeline.scrollTrigger?.end || 0),
              end: () => `+=${length()}`,
              scrub: imageSequence ? .58 : mobile ? .16 : .24, invalidateOnRefresh: true, onUpdate: requestDraw, onRefresh: requestDraw,
            } })
            if (imageSequence) {
              // Keep both grids on the same horizontal baseline. The next
              // chapter rises as a single surface while the frame carries on.
              timeline.fromTo(from.surface, { '--at-exit-x': '0px', '--at-exit-cut': '0%' }, {
                '--at-exit-x': '0px', '--at-exit-cut': '0%', duration: 1, ease: 'none', immediateRender: false,
              }, 0)
              timeline.fromTo(to.surface, { '--at-entry-x': '0px', '--at-entry-y': `${mobile ? 8 : 18}px`, '--at-entry-cut': '0%' }, {
                '--at-entry-x': '0px', '--at-entry-y': '0px', '--at-entry-cut': '0%', duration: 1, ease: smoothProgress,
              }, 0)
              handoffs.push({ from, to, timeline })
              return
            }
            timeline.fromTo(from.surface, { '--at-exit-x': '0px', '--at-exit-cut': '0%' }, {
              '--at-exit-x': `${isVideo ? 0 : -distance}px`, '--at-exit-cut': isVideo ? '0%' : mobile ? '2%' : '5%',
              duration: 1, ease: 'power1.inOut', immediateRender: false,
            }, 0)
            timeline.fromTo(to.surface, { '--at-entry-x': `${isVideo ? 0 : distance}px`, '--at-entry-cut': isVideo ? '0%' : mobile ? '8%' : '18%' }, {
              '--at-entry-x': '0px', '--at-entry-cut': '0%', duration: 1, ease: 'power1.inOut',
            }, 0)
            handoffs.push({ from, to, timeline })
          })
        }, scope)
        ;[cover, ...sections, contact].forEach(el => { if (el) resizeObserver.observe(el) })
        rebuilding = false
        ScrollTrigger.refresh()
        if (anchor && anchorTop !== undefined && anchor.root.isConnected && !restoreFocus) {
          const delta = anchor.root.getBoundingClientRect().top - anchorTop
          if (Math.abs(delta) > 1) window.scrollBy({ top: delta, behavior: 'instant' })
        }
        requestDraw()
        if (restoreFocus?.isConnected) {
          restoreFocus.focus({ preventScroll: true })
          restoreFocus.scrollIntoView({ block: 'nearest', behavior: 'instant' })
        }
        restoreFocus = null
      }
      function scheduleBuild() { cancelAnimationFrame(buildFrame); buildFrame = requestAnimationFrame(build) }
      function scheduleResizeBuild() {
        window.clearTimeout(resizeTimer)
        resizeTimer = window.setTimeout(scheduleBuild, 200)
      }
      const focus = (event: Event) => {
        const target = event.target
        if (!(target instanceof Element)) return
        if (event.type === 'focusin' && target.matches(':focus-visible') && gridTrigger && !gridFinished && activeGrid?.contains(target)) {
          gridFinished = true; restoreFocus = target instanceof HTMLElement ? target : null; scheduleBuild()
        }
        const cell = target.closest<HTMLElement>(`${GRID} > div`)
        hover = cell?.querySelector<HTMLElement>(SURFACE) || null
        if (hover) frame.dataset.atFollowing = 'true'
        else delete frame.dataset.atFollowing
        requestDraw()
      }
      const leave = () => { hover = null; delete frame.dataset.atFollowing; requestDraw() }
      const press = (event: Event) => {
        const target = event.target
        if (target instanceof Element && isOwner && target.closest('[contenteditable="true"], .cursor-grab, [data-at-edit-action]')) setPreview(false)
      }
      const anchorNavigation = (event: Event) => {
        const target = event.target
        if (!(target instanceof Element) || !target.closest('a[href^="#section-"], a[href="#contact"], a[href="#portfolio-start"]')) return
        if (!gridFinished) { gridFinished = true; scheduleBuild() }
      }
      const playback = (event: Event) => {
        const target = event.target
        if (!(target instanceof HTMLMediaElement)) return
        const surface = target.closest<HTMLElement>('[data-at-story-surface]')
        if (surface) surface.dataset.atSceneActive = String(event.type === 'play')
      }
      const observer = new MutationObserver(() => {
        if (scope.querySelector(EDITOR)) { if (isOwner) setPreview(false); return }
        const next = Array.from(collection.querySelectorAll<HTMLElement>(SECTION))
        const nextCells = Array.from(collection.querySelectorAll<HTMLElement>(`${GRID} > div:has(> .break-inside-avoid)`))
        if (signature !== fingerprint() || next.length !== sections.length || next.some((section, i) => section !== sections[i]) ||
          nextCells.length !== gridCells.length || nextCells.some((cell, i) => cell !== gridCells[i]) || cards.some(card => !card.isConnected)) scheduleBuild()
      })
      observer.observe(collection, { subtree: true, childList: true, characterData: true, attributes: true,
        attributeFilter: ['open', 'data-at-section-type', 'data-at-section-public', 'data-at-content-present'] })
      // Fixed-ratio lazy images do not change geometry. Rebuild only on real size changes.
      scope.addEventListener('click', anchorNavigation, true)
      collection.addEventListener('pointerover', focus); collection.addEventListener('pointerleave', leave)
      collection.addEventListener('focusin', focus); collection.addEventListener('focusout', leave)
      collection.addEventListener('pointerdown', press, true)
      collection.addEventListener('play', playback, true); collection.addEventListener('pause', playback, true); collection.addEventListener('ended', playback, true)
      window.addEventListener('scroll', requestDraw, { passive: true }); window.addEventListener('resize', scheduleResizeBuild)
      void document.fonts.ready.then(() => { if (!disposed) scheduleBuild() })
      build()
      return () => {
        disposed = true; cancelAnimationFrame(buildFrame); cancelAnimationFrame(drawFrame); window.clearTimeout(resizeTimer)
        resizeObserver.disconnect(); observer.disconnect(); score?.revert(); resetMarks()
        delete scope.dataset.atStory
        frame.removeAttribute('style'); delete frame.dataset.atFollowing
        scope.removeEventListener('click', anchorNavigation, true)
        collection.removeEventListener('pointerover', focus); collection.removeEventListener('pointerleave', leave)
        collection.removeEventListener('focusin', focus); collection.removeEventListener('focusout', leave)
        collection.removeEventListener('pointerdown', press, true)
        collection.removeEventListener('play', playback, true); collection.removeEventListener('pause', playback, true); collection.removeEventListener('ended', playback, true)
        window.removeEventListener('scroll', requestDraw); window.removeEventListener('resize', scheduleResizeBuild)
      }
    })
    return () => media.revert()
  }, { scope: root, dependencies: [layoutKey, isOwner, preview], revertOnUpdate: true })

  return <div ref={root} className="at-card-motion" data-at-preview={preview ? 'true' : 'false'}>
    {isOwner && <div className="at-story-preview-controls">
      <span className="at-story-reduced-note">모션 감소 설정으로 정적인 미리보기를 표시합니다.</span>
      <button type="button" className="at-story-preview" aria-pressed={preview} onClick={() => {
        if (!preview) window.scrollTo({ top: 0, behavior: 'instant' })
        setPreview(value => !value)
      }}>{preview ? '편집 보기로 돌아가기' : '방문자 미리보기'}</button>
    </div>}
    {children}
  </div>
}
