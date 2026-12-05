'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { usePathname } from 'next/navigation'
import { PORTFOLIO_TEMPLATES, type PortfolioTemplateId } from '@/lib/portfolioTemplates'
import styles from './SettingsForm.module.css'

/**
 * 레이아웃 템플릿 선택기 — 평소엔 '요약 행', 고를 때만 '모달 갤러리'.
 *
 * ⚠ 템플릿이 5종이 되면서 카드를 설정 폼에 전부 펼치면 다른 설정이 화면 밖으로 밀린다.
 *   그래서 폼에는 현재 템플릿 한 줄만 두고, 선택은 모달에서 한다.
 * ⚠ 모달의 선택은 `draft` 에만 쌓이고 '이 템플릿 선택'을 눌러야 폼 값이 바뀐다 — 취소로
 *   빠져나갈 수 있어야 하기 때문이다. 폼 저장은 여전히 바깥 '변경사항 저장하기'가 한다.
 *
 * 썸네일은 스크린샷이 아니라 '와이어프레임'이다 — 스크린샷은 크리에이터마다 배너·작품·테마색이
 * 전부 달라 자기 사이트와 다르게 보이는 반면, 와이어프레임은 실제로 달라지는 것(배치)만 보여준다.
 * 캡처 파일을 관리할 필요도 없어 템플릿이 늘어도 유지비가 0이다.
 */

function ClassicWireframe() {
  return (
    <svg viewBox="0 0 200 120" className="w-full h-full" aria-hidden>
      {/* 배너 */}
      <rect x="0" y="0" width="200" height="38" fill="currentColor" opacity="0.16" />
      {/* 가운데 아바타 + 가운데 정렬 텍스트 */}
      <circle cx="100" cy="38" r="11" fill="#fff" stroke="currentColor" strokeOpacity="0.45" strokeWidth="2" />
      <rect x="76" y="54" width="48" height="5" rx="2.5" fill="currentColor" opacity="0.55" />
      <rect x="86" y="63" width="28" height="3" rx="1.5" fill="currentColor" opacity="0.3" />
      <rect x="70" y="71" width="60" height="3" rx="1.5" fill="currentColor" opacity="0.18" />
      {/* 작품 그리드 */}
      <rect x="18" y="84" width="52" height="28" rx="2" fill="currentColor" opacity="0.22" />
      <rect x="74" y="84" width="52" height="28" rx="2" fill="currentColor" opacity="0.22" />
      <rect x="130" y="84" width="52" height="28" rx="2" fill="currentColor" opacity="0.22" />
    </svg>
  )
}

function MonographWireframe() {
  return (
    <svg viewBox="0 0 200 120" className="w-full h-full" aria-hidden>
      {/* 전면 사진 표지 — 화면을 꽉 채운다 */}
      <rect x="0" y="0" width="200" height="64" fill="currentColor" opacity="0.2" />
      {/* 판권 블록 — 발행처 → 룰 → 절제된 표제 → 저자 (전부 작게, 왼쪽 아래) */}
      <rect x="12" y="36" width="22" height="2" rx="1" fill="#fff" opacity="0.55" />
      <rect x="12" y="42" width="8" height="1" fill="#fff" opacity="0.45" />
      <rect x="12" y="46" width="52" height="7" rx="1" fill="#fff" opacity="0.85" />
      <circle cx="15" cy="58" r="2.5" fill="#fff" opacity="0.7" />
      <rect x="21" y="57" width="18" height="2" rx="1" fill="#fff" opacity="0.5" />
      <rect x="164" y="57" width="22" height="2" rx="1" fill="#fff" opacity="0.4" />
      {/* 장 표제 — 전시장 벽면 라벨처럼 작게, **왼쪽 정렬**, 위에 테마색 짧은 룰
          ⚠ 예전엔 이 와이어프레임이 표제를 가운데로 그렸는데 실물과 달랐다. 가운데 정렬은
            2026-08-12 에 사장님이 반려한 것("전반적으로 가운데 정렬되어있는데 거슬림")이라
            실제 레이아웃은 왼쪽 정렬이다 — 미리보기가 실물을 속이면 고르는 의미가 없다. */}
      <rect x="8" y="80" width="12" height="2" rx="1" fill="currentColor" opacity="0.8" />
      <rect x="8" y="87" width="32" height="3" rx="1" fill="currentColor" opacity="0.42" />
      {/* 전폭 2열 대형 도판 — 테두리 없이 화면 끝까지 */}
      <rect x="4" y="95" width="94" height="22" fill="currentColor" opacity="0.26" />
      <rect x="102" y="95" width="94" height="22" fill="currentColor" opacity="0.26" />
    </svg>
  )
}

function MagazineWireframe() {
  return (
    <svg viewBox="0 0 200 120" className="w-full h-full" aria-hidden>
      {/* 표지 밴드 + 발행정보 띠 */}
      <rect x="0" y="0" width="200" height="22" fill="currentColor" opacity="0.2" />
      <rect x="0" y="16" width="200" height="6" fill="currentColor" opacity="0.42" />
      <rect x="6" y="18" width="16" height="2" rx="1" fill="#fff" opacity="0.8" />
      {/* 마스트헤드 */}
      <rect x="12" y="28" width="12" height="2" rx="1" fill="currentColor" opacity="0.8" />
      <circle cx="17" cy="38" r="4" fill="#fff" stroke="currentColor" strokeOpacity="0.4" strokeWidth="1.5" />
      <rect x="25" y="35" width="30" height="5" rx="1" fill="currentColor" opacity="0.6" />
      <rect x="112" y="33" width="3" height="12" rx="1" fill="currentColor" opacity="0.7" />
      <rect x="119" y="35" width="60" height="2.5" rx="1" fill="currentColor" opacity="0.3" />
      <rect x="119" y="41" width="44" height="2.5" rx="1" fill="currentColor" opacity="0.3" />
      <rect x="12" y="52" width="176" height="1" fill="currentColor" opacity="0.28" />
      {/* 좌측 목차 레일 */}
      <rect x="12" y="60" width="3" height="7" rx="1" fill="currentColor" opacity="0.75" />
      <rect x="19" y="61" width="22" height="2.5" rx="1" fill="currentColor" opacity="0.5" />
      <rect x="19" y="68" width="18" height="2.5" rx="1" fill="currentColor" opacity="0.22" />
      <rect x="19" y="75" width="24" height="2.5" rx="1" fill="currentColor" opacity="0.22" />
      {/* 4열 소형 작품 */}
      {[0, 1].map((row) =>
        [0, 1, 2, 3].map((col) => (
          <rect
            key={`${row}-${col}`}
            x={54 + col * 34}
            y={60 + row * 26}
            width={30}
            height={21}
            rx="1.5"
            fill="none"
            stroke="currentColor"
            strokeOpacity={0.32 - row * 0.06}
            strokeWidth="1"
          />
        ))
      )}
    </svg>
  )
}

function AtlasWireframe() {
  return (
    <svg viewBox="0 0 200 120" className="w-full h-full" aria-hidden>
      <rect width="200" height="120" fill="#eeeee5" />
      {/* 큰 아바타와 이름·헤드라인을 한 번만 보여주는 프로필 */}
      <circle cx="24" cy="22" r="12" fill="#9fae90" stroke="#fff" strokeWidth="2" />
      <path d="m18 25 6-11 6 11Z" stroke="#56694b" strokeWidth="1.5" fill="none" />
      <text x="10" y="48" fill="#252822" fontFamily="Arial, sans-serif" fontWeight="700" fontSize="14" letterSpacing="-0.7">CREATOR<tspan fill="#73883b">.</tspan></text>
      <rect x="10" y="54" width="51" height="2.5" fill="#252822" opacity="0.42" />
      <rect x="10" y="64" width="34" height="8" rx="1.5" fill="#cee595" />
      <path d="M34 67h3v3m0-3-3 3" stroke="#252822" strokeWidth="0.7" fill="none" />
      <path d="M52 69h15" stroke="#252822" strokeOpacity="0.45" strokeWidth="1" />
      {/* 데스크톱에서는 프로필 옆에 배너를 배치한다 */}
      <rect x="91" y="10" width="99" height="64" rx="2" fill="#596653" />
      <path d="m91 65 16-15 11 6 18-20 18 16 18-10 18 12v20H91Z" fill="#89997d" />
      <path d="M131 74V47h8V35h7v12h8v27m13 0V54h10v20" stroke="#c6d0b6" strokeWidth="0.8" fill="#67795b" />
      {/* 별도 전시 공간 없이 작품 그리드로 이어진다. 기본 3열 예시. */}
      <path d="M10 83h180" stroke="#252822" strokeOpacity="0.18" strokeWidth="0.5" />
      <rect x="10" y="88" width="20" height="3" fill="#252822" opacity="0.65" />
      {[10, 71, 132].map(x => <rect key={x} x={x} y="98" width="58" height="22" rx="1" fill="#67795b" opacity="0.35" />)}
    </svg>
  )
}

function ShowcaseWireframe() {
  return (
    <svg viewBox="0 0 200 120" className="w-full h-full" aria-hidden>
      <rect width="200" height="120" fill="#eeeae0" />
      {/* 전면 사진과 크게 겹치는 세리프 표제. */}
      <rect width="200" height="51" fill="#252a26" />
      <path d="M0 40 31 20l31 12 37-23 43 24 29-17 29 21v14H0Z" fill="#60655b" />
      <path d="M97 51V22h12V11h10v11h13v29m23 0V29h17v22" fill="#8a8e7b" />
      <rect width="200" height="51" fill="#10110f" opacity="0.2" />
      <text x="9" y="12" fill="#eeeae0" fontFamily="Georgia, serif" fontSize="4" letterSpacing="1.2">PORTFOLIO</text>
      <text x="9" y="38" fill="#f5f0e4" fontFamily="Georgia, serif" fontSize="25" letterSpacing="-0.7">A world of</text>
      <text x="74" y="53" fill="#f5f0e4" fontFamily="Georgia, serif" fontStyle="italic" fontSize="21" letterSpacing="-0.8">possibilities.</text>
      {/* 표지 다음에는 소개 문장과 사진 세 장이 펼쳐진다. */}
      <rect x="37" y="62" width="126" height="2" fill="#3f4139" />
      <rect x="51" y="67" width="98" height="2" fill="#3f4139" opacity="0.65" />
      <rect x="17" y="78" width="45" height="23" fill="#6c7568" />
      <rect x="72" y="74" width="56" height="31" fill="#383f37" />
      <rect x="138" y="80" width="45" height="22" fill="#a2a28c" />
      <path d="m17 96 14-10 14 5 17-8v18H17m55-5 15-10 14 8 27-13v25H72m66-9 13-10 12 6 20-8v23h-45" fill="#d2d0bc" opacity="0.45" />
      {/* 이후 작품은 크기와 시작점이 다른 편집 지면처럼 흐른다. */}
      <rect x="9" y="113" width="102" height="7" fill="#4b5148" />
      <rect x="144" y="111" width="47" height="1.5" fill="#3f4139" opacity="0.6" />
      <rect x="151" y="115" width="40" height="1.5" fill="#3f4139" opacity="0.35" />
    </svg>
  )
}

const WIREFRAMES: Record<PortfolioTemplateId, () => React.ReactElement> = {
  classic: ClassicWireframe,
  monograph: MonographWireframe,
  magazine: MagazineWireframe,
  atlas: AtlasWireframe,
  showcase: ShowcaseWireframe,
}

export default function TemplatePicker({
  value,
  savedValue,
  onChange,
}: {
  value: PortfolioTemplateId
  /** 마지막으로 저장된 값 — '현재 적용 중' 배지와 미저장 안내를 띄우는 기준 */
  savedValue: PortfolioTemplateId
  onChange: (id: PortfolioTemplateId) => void
}) {
  const [open, setOpen] = useState(false)
  /** 모달 안에서만 도는 임시 선택 — '취소'로 빠져나갈 수 있어야 하므로 확정값과 분리한다 */
  const [draft, setDraft] = useState<PortfolioTemplateId>(value)
  const pathname = usePathname()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const openerRef = useRef<HTMLButtonElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const backdropPointerDown = useRef(false)
  const dialogId = useId()

  /**
   * 포트폴리오 첫 화면 주소 + 미리보기 파라미터.
   * ⚠ '/' 로 박으면 안 된다 — 서브도메인(craftopia.work)에서는 '/' 가 맞지만 로컬 개발에서는
   *   `/sites/<크리에이터>/dashboard/settings` 라 루트가 다른 사이트가 된다. 지금 주소에서
   *   대시보드 꼬리만 떼어 내면 두 환경이 같이 맞는다.
   */
  const previewHref = (id: PortfolioTemplateId) =>
    `${pathname.replace(/\/dashboard\/settings\/?$/, '') || '/'}?template=${id}`

  // Native modality traps focus; preserve the existing body-scroll restoration.
  useEffect(() => {
    const dialog = dialogRef.current
    if (!open || !dialog) return
    const previous = document.activeElement instanceof HTMLElement && document.activeElement !== document.body
      ? document.activeElement : openerRef.current
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    if (!dialog.open) dialog.showModal()
    closeRef.current?.focus({ preventScroll: true })
    return () => {
      if (dialog.open) dialog.close()
      document.body.style.overflow = prevOverflow
      if (previous?.isConnected && !previous.closest('[hidden], [inert]')) previous.focus({ preventScroll: true })
    }
  }, [open])

  const current = PORTFOLIO_TEMPLATES.find(t => t.id === value) ?? PORTFOLIO_TEMPLATES[0]
  const CurrentWireframe = WIREFRAMES[current.id]
  const dirty = value !== savedValue

  return (
    <div>
      {/* 실제로 폼에 실려 가는 값 — 모달을 닫아도 이건 남는다 */}
      <input type="hidden" name="template" value={value} />

      {/* ── 요약 행 ─────────────────────────────────────────────────────────
          템플릿이 5종이 되면서 카드를 전부 펼치면 설정 폼이 통째로 밀린다.
          평소엔 '지금 무엇을 쓰는지'만 보여주고, 고르는 일은 모달에서 한다. */}
      <div className="flex flex-wrap sm:flex-nowrap items-center gap-4 rounded-xl border-2 border-neutral-200 bg-white p-3 sm:p-4">
        <div className="w-24 sm:w-28 h-16 sm:h-20 shrink-0 rounded-lg overflow-hidden border border-neutral-100 bg-neutral-50 text-neutral-500">
          <CurrentWireframe />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-sm font-bold text-neutral-900">{current.name}</span>
            <span className="text-[10px] font-bold text-neutral-600 bg-neutral-100 px-2 py-0.5 rounded-full">
              {current.gridLabel}
            </span>
            {dirty && (
              <span className="text-[9px] font-bold uppercase tracking-widest bg-amber-100 text-amber-700 px-1.5 py-0.5 rounded">
                미저장
              </span>
            )}
          </div>
          <p className="text-[11px] text-neutral-500 font-medium mt-1 line-clamp-2">{current.tagline}</p>
        </div>
        <button
          ref={openerRef}
          type="button"
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => {
            // 매번 현재 값으로 시작해 이전에 취소한 선택이 남지 않게 한다.
            setDraft(value)
            setOpen(true)
          }}
          className={`${styles.templateControl} ${styles.templatePrimary} basis-full sm:basis-auto shrink-0 px-4 py-2.5 rounded-lg bg-black text-white text-xs font-bold transition-colors`}
        >
          템플릿 변경
        </button>
      </div>

      {dirty && (
        <p className="mt-3 text-[11px] font-bold text-amber-600 animate-in fade-in slide-in-from-top-1">
          아직 저장되지 않았습니다 — 오른쪽 아래 &lsquo;변경사항 저장하기&rsquo;를 눌러야 사이트에 적용됩니다.
        </p>
      )}

      {/* ── 선택 모달 ───────────────────────────────────────────────────────
          ⚠ 이 컴포넌트는 <form> 안에 있다. 안쪽 버튼은 전부 type="button" 이어야 한다 —
            하나라도 빠지면 카드를 고르는 순간 폼이 제출된다.
          Native dialog의 top layer가 내비게이션보다 앞에 표시된다. */}
      {open && (
          <dialog
            ref={dialogRef}
            aria-modal="true"
            aria-labelledby={`${dialogId}-title`}
            aria-describedby={`${dialogId}-description`}
            className={styles.templateDialog}
            onCancel={event => { event.preventDefault(); setOpen(false) }}
            onClose={event => { if (!event.currentTarget.open) setOpen(false) }}
            onPointerDown={event => {
              const rect = event.currentTarget.getBoundingClientRect()
              backdropPointerDown.current = event.target === event.currentTarget && (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom)
            }}
            onPointerCancel={() => { backdropPointerDown.current = false }}
            onClick={event => {
              const fromBackdrop = backdropPointerDown.current
              backdropPointerDown.current = false
              if (!fromBackdrop || event.target !== event.currentTarget) return
              const rect = event.currentTarget.getBoundingClientRect()
              if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) setOpen(false)
            }}
          >
            <div className="flex items-start justify-between gap-4 px-5 sm:px-6 py-4 border-b border-neutral-100">
              <div className="min-w-0">
                <h3 id={`${dialogId}-title`} className="text-base font-bold text-neutral-900">레이아웃 템플릿</h3>
                <p id={`${dialogId}-description`} className="text-[11px] text-neutral-500 font-medium mt-0.5">
                  작품이 몇 열로 깔리는지가 가장 크게 달라집니다. 바꿔도 작품·섹션·설정은 그대로입니다.
                </p>
              </div>
              <button
                ref={closeRef}
                type="button"
                onClick={() => setOpen(false)}
                aria-label="닫기"
                className={`${styles.templateControl} ${styles.templateSecondary} shrink-0 w-8 h-8 rounded-full flex items-center justify-center text-neutral-500 transition-colors`}
              >
                <svg viewBox="0 0 14 14" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M2 2l10 10M12 2L2 12" strokeLinecap="round" />
                </svg>
              </button>
            </div>

            <div className="min-h-0 overflow-y-auto px-5 sm:px-6 py-5" data-lenis-prevent>
              <div role="radiogroup" aria-labelledby={`${dialogId}-title`} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {PORTFOLIO_TEMPLATES.map(tpl => {
                  const selected = draft === tpl.id
                  const Wireframe = WIREFRAMES[tpl.id]
                  return (
                    <button
                      key={tpl.id}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      onClick={() => setDraft(tpl.id)}
                      className={`${styles.templateOption} group relative text-left rounded-xl border-2 overflow-hidden transition-colors ${
                        selected
                          ? 'border-black bg-white shadow-md'
                          : 'border-neutral-200 bg-white'
                      }`}
                    >
                      <span
                        className={`absolute top-3 right-3 z-10 w-5 h-5 rounded-full border-2 flex items-center justify-center transition-colors ${
                          selected ? 'bg-black border-black' : 'bg-white border-neutral-300 group-hover:border-neutral-400'
                        }`}
                      >
                        {selected && (
                          <svg viewBox="0 0 12 12" className="w-3 h-3 text-white" fill="none" stroke="currentColor" strokeWidth="2.5">
                            <path d="M2.5 6.5L5 9l4.5-5.5" strokeLinecap="round" strokeLinejoin="round" />
                          </svg>
                        )}
                      </span>

                      <div
                        className={`h-32 overflow-hidden border-b transition-colors ${
                          selected ? 'bg-neutral-50 border-neutral-200 text-neutral-900' : 'bg-neutral-50/60 border-neutral-100 text-neutral-500'
                        }`}
                      >
                        <Wireframe />
                      </div>

                      <div className="p-4">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-sm font-bold text-neutral-900">{tpl.name}</span>
                          {savedValue === tpl.id && (
                            <span className="text-[9px] font-bold uppercase tracking-widest bg-neutral-100 text-neutral-500 px-1.5 py-0.5 rounded">
                              현재 적용 중
                            </span>
                          )}
                        </div>
                        <div className="mt-1.5">
                          <span className="text-[10px] font-bold text-neutral-600 bg-neutral-100 px-2 py-0.5 rounded-full">
                            {tpl.gridLabel}
                          </span>
                        </div>
                        <p className="text-[11px] text-neutral-500 font-medium mt-2">{tpl.tagline}</p>
                        <ul className="mt-3 space-y-1">
                          {tpl.points.map(point => (
                            <li key={point} className="text-[11px] text-neutral-500 leading-relaxed flex gap-1.5">
                              <span className="text-neutral-300 select-none">·</span>
                              <span>{point}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    </button>
                  )
                })}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 px-5 sm:px-6 py-4 border-t border-neutral-100">
              {/* 와이어프레임만으로는 실제 지면이 어떻게 되는지 알 수 없다. 저장하지 않고
                  내 작품으로 확인하는 통로 — 새 탭이라 고르던 자리를 잃지 않는다.
                  ⚠ 여기서 <a> 를 쓰는 이유: 카드 자체는 <button> 이라 그 안에 링크를 넣을 수 없다
                    (버튼 안 링크는 무효 마크업 + 클릭이 서로를 먹는다). */}
              <a
                href={previewHref(draft)}
                target="_blank"
                rel="noopener noreferrer"
                className={`${styles.templateControl} ${styles.templateSecondary} basis-full sm:basis-auto mr-auto px-3 py-2.5 rounded-lg text-xs font-bold text-neutral-600 transition-colors inline-flex items-center gap-1.5`}
              >
                내 작품으로 미리보기 ↗
              </a>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className={`${styles.templateControl} ${styles.templateSecondary} px-4 py-2.5 rounded-lg text-xs font-bold text-neutral-600 transition-colors`}
              >
                취소
              </button>
              <button
                type="button"
                onClick={() => { onChange(draft); setOpen(false) }}
                className={`${styles.templateControl} ${styles.templatePrimary} px-5 py-2.5 rounded-lg bg-black text-white text-xs font-bold transition-colors`}
              >
                이 템플릿 선택
              </button>
            </div>
          </dialog>
      )}
    </div>
  )
}
