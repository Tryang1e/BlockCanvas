import { gsap } from 'gsap'

/** Section-specific rhythms, kept separate from sortable roots and form fields. */
export function animateShowcaseSections(root: HTMLElement, small: boolean) {
  const cleanups: (() => void)[] = []
  const settleOnFocus = (target: HTMLElement, animations: gsap.core.Animation[], settle?: () => void) => {
    const finish = () => {
      animations.forEach(animation => { animation.scrollTrigger?.kill(false); animation.progress(1).pause() })
      settle?.()
    }
    target.addEventListener('focusin', finish)
    cleanups.push(() => target.removeEventListener('focusin', finish))
    if (target.contains(document.activeElement)) finish()
  }

  const works = root.querySelector<HTMLElement>('.sc-works-title')
  if (works) {
    gsap.fromTo(works, { y: small ? 10 : 18, opacity: .35 }, {
      y: 0, opacity: 1, duration: .65, ease: 'power2.out',
      scrollTrigger: { trigger: works, start: 'top 93%', toggleActions: 'play none none reverse' },
    })
  }

  for (const journal of root.querySelectorAll<HTMLElement>('[data-sc-journal]')) {
    const header = journal.querySelector<HTMLElement>('.sc-journal-heading-row h2')
    if (header && !header.classList.contains('sr-only')) gsap.fromTo(header, { x: small ? -16 : -42, opacity: .35 }, {
      x: 0, opacity: 1, ease: 'power2.out',
      scrollTrigger: { trigger: journal, start: 'top 90%', end: 'top 52%', scrub: .65 },
    })
    for (const item of journal.querySelectorAll<HTMLElement>('[data-sc-journal-entry]')) {
      const media = item.querySelector<HTMLElement>('.sc-journal-media')
      const copy = item.querySelector<HTMLElement>('.sc-journal-copy')
      const textOnly = item.dataset.hasMedia === 'false'
      const mark = textOnly ? item.querySelector<HTMLElement>('.sc-journal-monogram, .sc-journal-item-mark') : null
      const arrival = gsap.timeline({
        scrollTrigger: { trigger: item, start: 'top 92%', end: 'top 48%', scrub: .6, invalidateOnRefresh: true },
      })
      if (media) arrival.fromTo(media, { clipPath: 'inset(8% 10% 8% 10%)', y: small ? 18 : 32 }, {
        clipPath: 'inset(0% 0% 0% 0%)', y: 0, duration: 1, ease: 'power2.out',
      }, 0)
      if (textOnly && copy) {
        // Preserve the row, date and editing controls; let only its reading
        // surfaces settle while the hairline draws across the entry.
        arrival.fromTo(item, { '--sc-entry-reveal': 0 }, {
          '--sc-entry-reveal': 1, duration: 1, ease: 'power2.out',
        }, 0)
        const title = copy.querySelector<HTMLElement>('h3')
        const details = copy.querySelectorAll<HTMLElement>('.sc-journal-description, .sc-journal-project, .sc-journal-links')
        if (title) arrival.fromTo(title, { x: small ? -10 : -20, y: small ? 5 : 9, opacity: .7 }, {
          x: 0, y: 0, opacity: 1, duration: .85, ease: 'power2.out',
        }, 0)
        if (details.length) arrival.fromTo(details, { y: small ? 8 : 12, opacity: .65 }, {
          y: 0, opacity: 1, duration: .7, stagger: .08, ease: 'power2.out',
        }, .14)
      } else if (copy) arrival.fromTo(copy, { y: small ? 16 : 30, opacity: .35 }, {
        y: 0, opacity: 1, duration: .75, ease: 'power2.out',
      }, media ? .18 : 0)
      const focus = gsap.timeline({
        scrollTrigger: { trigger: item, start: 'top 82%', end: 'bottom 18%', scrub: textOnly ? .8 : .5, invalidateOnRefresh: true },
      }).fromTo(item, { '--sc-entry-focus': textOnly ? .3 : .18 }, { '--sc-entry-focus': 1, duration: .3, ease: 'none' })
        .to(item, { '--sc-entry-focus': 1, duration: .35 })
        .to(item, { '--sc-entry-focus': textOnly ? .4 : .28, duration: .35, ease: 'none' })
      const animations: gsap.core.Animation[] = [arrival, focus]
      if (mark) animations.push(gsap.fromTo(mark, { y: small ? 5 : 12 }, {
        y: small ? -5 : -12, ease: 'none',
        scrollTrigger: { trigger: item, start: 'top bottom', end: 'bottom top', scrub: .9, invalidateOnRefresh: true },
      }))
      settleOnFocus(item, animations, () => {
        gsap.set(item, { '--sc-entry-focus': 1 })
        if (mark) gsap.set(mark, { y: 0 })
      })
    }
  }

  const business = root.querySelector<HTMLElement>('.sc-business')
  const card = business?.querySelector<HTMLElement>('.sc-business-card')
  if (business && card) {
    const layout = business.querySelector<HTMLElement>('.sc-business-layout')!
    const intro = business.querySelectorAll<HTMLElement>('.sc-word-mask > *')
    const details = card.querySelectorAll<HTMLElement>('.sc-card-name, .sc-avatar, .sc-card-about, .sc-card-bottom')
    const arrival = gsap.timeline({
      scrollTrigger: { trigger: layout, start: 'top 91%', end: 'top 26%', scrub: .85, invalidateOnRefresh: true },
    })
    arrival.fromTo(card, { y: small ? 32 : 100, rotation: small ? 0 : 3, rotationX: small ? 0 : 7, transformPerspective: 1000, scale: small ? .97 : .93 }, {
      y: 0, rotation: 0, rotationX: 0, scale: 1, duration: 1, ease: 'power2.out',
    }, 0)
    arrival.fromTo(intro, { yPercent: 105 }, { yPercent: 0, duration: .7, stagger: .12, ease: 'power3.out' }, 0)
    arrival.fromTo(details, { y: small ? 8 : 18, opacity: .3 }, {
      y: 0, opacity: 1, duration: .55, stagger: .08, ease: 'power2.out',
    }, .2)
    settleOnFocus(business, [arrival])
    const word = business.querySelector<HTMLElement>('.sc-business-word')
    if (word) gsap.fromTo(word, { xPercent: 5 }, {
      xPercent: -12, ease: 'none',
      scrollTrigger: { trigger: business, start: 'top bottom', end: 'bottom top', scrub: 1 },
    })
  }

  const contact = root.querySelector<HTMLElement>('.sc-contact')
  if (contact) {
    const words = contact.querySelectorAll<HTMLElement>('.sc-contact-line > span')
    const mark = contact.querySelector<HTMLElement>('.sc-contact-mark')
    const arrival = gsap.timeline({
      scrollTrigger: { trigger: contact, start: 'top 88%', end: 'top 25%', scrub: .7, invalidateOnRefresh: true },
    }).fromTo(words, { yPercent: 110 }, { yPercent: 0, duration: 1, stagger: .16, ease: 'power3.out' }, 0)
    if (mark) arrival.fromTo(mark, { rotation: -35, scale: .75, opacity: .2 }, {
      rotation: 0, scale: 1, opacity: 1, duration: 1, ease: 'power2.out',
    }, .1)
    settleOnFocus(contact, [arrival])
  }

  return () => cleanups.forEach(cleanup => cleanup())
}
