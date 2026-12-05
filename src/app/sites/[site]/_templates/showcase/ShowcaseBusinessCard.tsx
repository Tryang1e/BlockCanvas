import type { ReactNode } from 'react'

type Props = { name: string; handle: string; headline: string; about: string; email: string; avatar: ReactNode }

export default function ShowcaseBusinessCard({ name, handle, headline, about, email, avatar }: Props) {
  return <section className="sc-biography sc-business" id="sc-about" aria-label="Creator profile and business card">
    <div className="sc-chapter-label"><span>02 / Profile</span><span>Business card</span></div>
    <div className="sc-business-word" aria-hidden="true">The maker.</div>
    <div className="sc-business-layout">
      <div className="sc-business-intro">
        <span className="sc-business-eyebrow">BEHIND THE WORLDS</span>
        <h2><span className="sc-word-mask"><span>The</span></span><span className="sc-word-mask"><em>maker.</em></span></h2>
        <span className="sc-business-caption">Profile <i aria-hidden="true">↘</i></span>
      </div>
      <article className="sc-business-card" aria-label={`${name} business card`}>
        <div className="sc-card-topline"><span>CREATOR / PORTFOLIO</span><span aria-hidden="true">↗</span></div>
        <div className="sc-card-identity">
          <div className="sc-card-name"><span className="sc-card-handle">@{handle}</span><h3>{name}</h3>{headline && <p>{headline}</p>}</div>
          <div className="sc-avatar">{avatar}</div>
        </div>
        {about && <p className="sc-card-about">{about}</p>}
        <div className="sc-card-bottom">
          <div><span>LET’S MAKE SOMETHING.</span>{email ? <a href={`mailto:${email}`}>{email}</a> : <span className="sc-card-signature">{name}</span>}</div>
          <a className="sc-card-contact" href="#contact">Get in touch<span aria-hidden="true">↗</span></a>
        </div>
      </article>
    </div>
  </section>
}
