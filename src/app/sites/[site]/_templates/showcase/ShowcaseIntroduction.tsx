export type ShowcaseIntroductionCopy = {
  lead: string
  emphasis?: string
  detail?: string
  contactHref?: string
}

type Props = {
  name: string
  headline: string
  avatar: string | null
  copy: ShowcaseIntroductionCopy
}

/** Profile identity is independent of the creator's editable portfolio sections. */
export default function ShowcaseIntroduction({ name, headline, avatar, copy }: Props) {
  return (
    <section className="sc-intro-note" aria-label={`About ${name}`}>
      <div className="sc-introduction">
        <div className="sc-introduction-layout">
          <figure className="sc-introduction-profile">
            <div className="sc-introduction-portrait">
              {/* Creator uploads can use arbitrary image hosts. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={avatar || '/default_avatar.png'} alt={`${name} profile`} width={196} height={196} />
            </div>
            <figcaption><span>{name}</span>{headline && <span>{headline}</span>}</figcaption>
          </figure>
          <div className="sc-introduction-copy">
            <h2>Perspective</h2>
            <p className="sc-introduction-lead">{copy.lead}{copy.emphasis && <> <em>{copy.emphasis}</em></>}</p>
            {copy.detail && <p className="sc-introduction-detail">{copy.detail}</p>}
            <div className="sc-introduction-bottom">
              <i className="sc-introduction-rule" aria-hidden="true" />
              <a className="sc-introduction-contact" href={copy.contactHref || '#contact'}
                {...(copy.contactHref?.startsWith('https://') ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>
                Let’s talk <span aria-hidden="true">↗</span>
              </a>
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}
