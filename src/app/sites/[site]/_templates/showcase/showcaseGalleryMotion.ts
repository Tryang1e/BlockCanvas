import { gsap } from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'

const gridSelector = '[id^="grid-"]:not([id^="grid-wrapper-"])'

/** Animate inside the sortable cards; their layout and hit targets stay native. */
export function animateShowcaseGallery(root: HTMLElement, rail: HTMLElement, small: boolean) {
  const disposers: (() => void)[] = []
  const number = rail.querySelector<HTMLElement>('[data-sc-folio-number]')!
  const title = rail.querySelector<HTMLElement>('[data-sc-folio-title]')!
  const total = rail.querySelector<HTMLElement>('[data-sc-folio-total]')!
  const grids = Array.from(root.querySelectorAll<HTMLElement>(gridSelector)).map(grid => ({
    grid,
    cards: Array.from(grid.querySelectorAll<HTMLElement>(':scope > div > div')).filter(card => card.querySelector('.border.overflow-hidden')),
  })).filter(group => group.cards.length)
  const count = grids.reduce((sum, group) => sum + group.cards.length, 0)
  total.textContent = String(count).padStart(2, '0')
  const labelChange = gsap.fromTo([number, title], { yPercent: 75, opacity: 0 }, {
    yPercent: 0, opacity: 1, duration: .42, stagger: .035, ease: 'power3.out', paused: true,
  })
  let current = -1
  let currentGrid: HTMLElement | undefined
  let offset = 0

  for (const { grid, cards } of grids) {
    const base = offset
    offset += cards.length
    let centers: number[] = []
    const measure = () => { centers = cards.map(card => card.getBoundingClientRect().top + window.scrollY + card.offsetHeight / 2) }
    const updateFolio = (trigger: ScrollTrigger) => {
      if (!trigger.isActive) {
        if (currentGrid === grid) { rail.removeAttribute('data-active'); currentGrid = undefined }
        return
      }
      currentGrid = grid
      rail.dataset.active = 'true'
      const readingLine = trigger.scroll() + window.innerHeight * .54
      const nearest = centers.reduce((best, center, index) => Math.abs(center - readingLine) < Math.abs(centers[best] - readingLine) ? index : best, 0)
      rail.style.setProperty('--sc-folio-progress', String((base + trigger.progress * cards.length) / count))
      if (current === base + nearest) return
      current = base + nearest
      number.textContent = String(current + 1).padStart(2, '0')
      title.textContent = cards[nearest].querySelector('.pointer-events-none.z-20 h3')?.textContent?.trim()
        || cards[nearest].querySelector('iframe')?.title || cards[nearest].querySelector('h3')?.textContent?.trim() || 'Selected work'
      labelChange.restart()
    }

    cards.forEach((card, index) => {
      const surface = card.querySelector<HTMLElement>('.border.overflow-hidden')!
      // ScrollReveal is the un-clipped, full-size wrapper around the image.
      // Moving it keeps the outboard frame clear of the photograph at all times.
      const frame = surface.parentElement!
      const caption = surface.querySelector<HTMLElement>('.pointer-events-none.z-20')
      const image = surface.querySelector<HTMLImageElement>('img:not([aria-hidden="true"])')
      const imageLayer = image?.parentElement
      const direction = index % 2 ? 1 : -1
      const passage = gsap.timeline({
        scrollTrigger: { trigger: card, start: 'top bottom', end: 'bottom top', scrub: .6, invalidateOnRefresh: true },
      })
      passage.fromTo(surface, {
        clipPath: small ? 'inset(10% 7% 10% 7%)' : direction > 0 ? 'inset(16% 0% 16% 24%)' : 'inset(16% 24% 16% 0%)',
      }, { clipPath: 'inset(0% 0% 0% 0%)', duration: .4, ease: 'power2.out' }, 0)
      passage.fromTo(frame, {
        '--sc-frame-x': `${small ? 0 : direction * 4}%`, '--sc-frame-y': `${small ? 26 : 64}px`,
        '--sc-frame-scale': small ? .96 : .9, '--sc-frame-rotation': `${small ? 0 : direction * 1.8}deg`,
        '--sc-frame-top': '0%', '--sc-frame-right': '0%', '--sc-frame-bottom': '0%', '--sc-frame-left': '0%',
      }, {
        '--sc-frame-x': '0%', '--sc-frame-y': '0px', '--sc-frame-scale': 1, '--sc-frame-rotation': '0deg',
        duration: .4, ease: 'power2.out',
      }, 0)
      passage.to(frame, { '--sc-frame-y': `${small ? -12 : -38}px`, '--sc-frame-scale': small ? 1 : .975, duration: .6, ease: 'none' }, .4)
      // Trace the perimeter as the photographic crop opens. Keeping these
      // variables in the passage gives the frame the same reversible rhythm.
      ;(['top', 'right', 'bottom', 'left'] as const).forEach((edge, edgeIndex) => {
        passage.to(frame, { [`--sc-frame-${edge}`]: '100%', duration: .14, ease: 'power1.inOut' }, .18 + edgeIndex * .1)
      })
      passage.fromTo(frame, { '--sc-frame-opacity': .28 }, { '--sc-frame-opacity': .74, duration: .4, ease: 'none' }, .18)
        .to(frame, { '--sc-frame-opacity': .32, duration: .42, ease: 'none' }, .58)
      if (imageLayer) passage.fromTo(imageLayer, {
        scale: small ? 1.12 : 1.22, yPercent: small ? -3 : -6,
      }, { scale: small ? 1.06 : 1.12, yPercent: small ? 2 : 5, duration: 1, ease: 'none' }, 0)
      if (caption) passage.fromTo(caption, { y: small ? 14 : 32 }, { y: 0, duration: .48, ease: 'power2.out' }, .08)

      // Keyboard navigation settles the entire card, including its continuous drift.
      const settle = () => {
        passage.scrollTrigger?.kill(false)
        passage.progress(1).pause()
        gsap.set(surface, { clipPath: 'inset(0% 0% 0% 0%)' })
        gsap.set(frame, {
          '--sc-frame-x': '0%', '--sc-frame-y': '0px', '--sc-frame-scale': 1, '--sc-frame-rotation': '0deg',
          '--sc-frame-top': '100%', '--sc-frame-right': '100%', '--sc-frame-bottom': '100%', '--sc-frame-left': '100%',
        })
        if (imageLayer) gsap.set(imageLayer, { scale: 1.08, yPercent: 0 })
      }
      card.addEventListener('focusin', settle)
      disposers.push(() => card.removeEventListener('focusin', settle))
      if (card.contains(document.activeElement)) settle()
    })

    measure()
    ScrollTrigger.create({
      // One shared viewport boundary prevents adjacent grids from competing
      // for the folio while both have cards visible on screen.
      trigger: grid, start: 'top 140px', end: 'bottom 140px',
      onUpdate: updateFolio, onToggle: updateFolio,
      onRefresh: trigger => { measure(); updateFolio(trigger) },
    })
  }

  return () => {
    disposers.forEach(dispose => dispose())
    rail.removeAttribute('data-active')
    rail.style.removeProperty('--sc-folio-progress')
  }
}
