'use client'

import { useId, useState } from 'react'
import { usePathname } from 'next/navigation'
import Link from 'next/link'

type PostSection = { id: string; name: string; section_type?: string; is_visible?: boolean }

export function showcaseEditorHref(pathname: string, creatorName: string, sectionId: string) {
  const base = pathname.startsWith('/sites/') ? `/sites/${encodeURIComponent(creatorName)}` : ''
  return `${base}/editor?section_id=${encodeURIComponent(sectionId)}`
}

/** An owner-only entry to the existing editor, with an explicit destination. */
export default function ShowcasePostTools({ creatorName, sections, onCreateSection }: {
  creatorName: string; sections: PostSection[]; onCreateSection: () => void
}) {
  const pathname = usePathname()
  const selectId = useId()
  const [selectedId, setSelectedId] = useState('')
  const destinations = sections.filter(section => (section.section_type || 'image_grid') === 'image_grid')
  const selected = destinations.find(section => section.id === selectedId) || destinations.find(section => section.is_visible !== false) || destinations[0]

  return <section id="sc-post-tools" className="sc-post-tools" aria-label="게시글 추가">
    <div className="sc-post-intro">
      <span>MY PORTFOLIO · 나에게만 표시</span>
      <h3>{selected ? '다음 작품을 올려보세요.' : '첫 작품을 위한 공간부터.'}</h3>
      <p>{selected ? '게시 위치를 고르고, 사진과 글로 작품을 소개하세요.' : '게시글을 담을 섹션을 만들면 바로 작성을 시작할 수 있습니다.'}</p>
    </div>
    <div className="sc-post-compose">
      {selected ? <>
        <label htmlFor={selectId}>게시 위치</label>
        <div className="sc-post-compose-row">
          <select id={selectId} value={selected.id} onChange={event => setSelectedId(event.target.value)}>
            {destinations.map(section => <option key={section.id} value={section.id}>{section.name}{section.is_visible === false ? ' · 비공개' : ''}</option>)}
          </select>
          <Link className="sc-post-primary" href={showcaseEditorHref(pathname, creatorName, selected.id)}>게시글 작성 <span aria-hidden="true">＋</span></Link>
        </div>
        <p className="sc-post-hint">{selected.is_visible === false ? '비공개 섹션입니다. 이곳의 게시글은 방문자에게 보이지 않습니다.' : '각 작품 목록 위에서도 바로 게시글을 추가할 수 있습니다.'}</p>
      </> : <button type="button" className="sc-post-primary" onClick={onCreateSection}>게시글 섹션 만들기 <span aria-hidden="true">＋</span></button>}
    </div>
  </section>
}
