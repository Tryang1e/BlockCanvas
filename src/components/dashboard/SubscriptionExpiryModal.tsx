'use client'

import { useEffect, useState } from 'react'
import { Crown, ExternalLink, RefreshCw, ShoppingBag, X } from 'lucide-react'
import CreatorSiteLink from './CreatorSiteLink'

const PATREON_PAGE_URL = 'https://www.patreon.com/cw/BlockCanvas'
const PATREON_COLOR = '#FF424D'

interface Props {
  creatorName: string
  daysLeft: number
  untilIso: string
  hasPatreon: boolean
  /** Patreon 재반영(OAuth 재연결) 시작 URL — Patreon 연동자이고 OAuth 설정된 경우에만 주어짐. */
  patreonReflectUrl?: string | null
}

/** YYYY-MM-DD (로컬) — 하루 1회 억제 키. */
function todayKey(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/**
 * 구독 만료 임박(≤3일) 고지 모달 — 모든 구독자(코인·Patreon) 대상. 대시보드 레이아웃이 만료 3일 이내일 때만 마운트한다.
 *  - 억제: "오늘 하루 보지 않기" = localStorage(당일), 우상단 X = sessionStorage(탭 세션). 둘 중 하나면 렌더 생략.
 *  - CTA: Patreon 연동자 → 자동연장 안내 + '지금 반영'(재연결) 폴백 / 그 외 → 상점 구독권 안내.
 */
export default function SubscriptionExpiryModal({ creatorName, daysLeft, untilIso, hasPatreon, patreonReflectUrl }: Props) {
  const dayStoreKey = `bc_sub_expiry_dismiss_${creatorName}`
  const sessStoreKey = `bc_sub_expiry_closed_${creatorName}`
  // 서버/클라 하이드레이션 불일치를 막기 위해 처음엔 숨김으로 시작하고, 마운트 후 억제 여부를 확인해 표시한다.
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    // 마이크로태스크로 미뤄 effect 동기 구간 밖에서 setState (PatreonSubscribeCard 와 동일 — 불필요 재렌더/린트 회피).
    Promise.resolve().then(() => {
      try {
        if (localStorage.getItem(dayStoreKey) === todayKey()) return // 오늘 이미 "그만 보기"
        if (sessionStorage.getItem(sessStoreKey) === '1') return // 이번 탭 세션에서 닫음
      } catch {
        /* 스토리지 접근 불가(프라이빗 모드 등)면 그냥 표시 */
      }
      setVisible(true)
    })
  }, [dayStoreKey, sessStoreKey])

  if (!visible) return null

  const untilLabel = (() => {
    const d = new Date(untilIso)
    return Number.isNaN(d.getTime())
      ? ''
      : d.toLocaleDateString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric' })
  })()

  const closeForSession = () => {
    try { sessionStorage.setItem(sessStoreKey, '1') } catch { /* 무시 */ }
    setVisible(false)
  }
  const dismissForToday = () => {
    try { localStorage.setItem(dayStoreKey, todayKey()) } catch { /* 무시 */ }
    setVisible(false)
  }

  return (
    <div className="fixed inset-0 z-[9998] flex items-center justify-center bg-neutral-900/50 backdrop-blur-sm p-4 animate-in fade-in duration-300">
      <div className="bg-white w-full max-w-md rounded-2xl shadow-2xl border border-neutral-100 overflow-hidden animate-in zoom-in-95 duration-300">
        {/* Header */}
        <div className="p-5 border-b border-neutral-100 bg-neutral-50 flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl flex items-center justify-center text-white shrink-0" style={{ backgroundColor: PATREON_COLOR }}>
            <Crown size={20} />
          </div>
          <div className="flex-1 min-w-0">
            <h2 className="text-base font-black text-neutral-900 tracking-tight">구독이 곧 만료됩니다</h2>
            <p className="text-xs text-neutral-500 font-medium mt-0.5">
              구독 혜택(포트폴리오·클라우드 용량 등)을 유지하려면 갱신이 필요해요.
            </p>
          </div>
          <button
            type="button"
            onClick={closeForSession}
            aria-label="닫기"
            className="shrink-0 text-neutral-400 hover:text-neutral-900 transition-colors"
          >
            <X size={18} />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4">
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-4">
            <p className="text-sm text-amber-900 font-bold">
              약 <span className="bc-stat-num">{daysLeft}</span>일 후 만료
            </p>
            {untilLabel && (
              <p className="text-xs text-amber-800 font-medium mt-0.5">{untilLabel}까지</p>
            )}
          </div>

          {hasPatreon ? (
            <div className="space-y-3">
              <p className="text-xs text-neutral-600 font-medium leading-relaxed">
                Patreon 후원이 유지되고 있다면 <strong className="text-neutral-800">결제일에 맞춰 자동으로 연장</strong>됩니다.
                결제를 갱신했는데 반영이 안 됐다면 아래에서 지금 반영하세요.
              </p>
              <div className="flex flex-col gap-2">
                {patreonReflectUrl && (
                  <a
                    href={patreonReflectUrl}
                    className="inline-flex items-center justify-center gap-1.5 w-full py-2.5 text-white text-xs font-bold rounded-xl transition-all shadow-sm hover:opacity-90"
                    style={{ backgroundColor: PATREON_COLOR }}
                  >
                    <RefreshCw size={13} />
                    지금 반영하기
                  </a>
                )}
                <a
                  href={PATREON_PAGE_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center justify-center gap-1.5 w-full py-2.5 text-xs font-bold rounded-xl border transition-all hover:bg-neutral-50"
                  style={{ color: PATREON_COLOR, borderColor: '#FFB3B8' }}
                >
                  Patreon에서 관리 <ExternalLink size={12} />
                </a>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <p className="text-xs text-neutral-600 font-medium leading-relaxed">
                구독 기간을 연장하려면 상점에서 <strong className="text-neutral-800">구독권</strong>을 구매하거나 Patreon 후원으로 자동 연장을 설정하세요.
              </p>
              <CreatorSiteLink
                href="/dashboard/shop"
                prefetch={false}
                onNavigate={() => setVisible(false)}
                className="inline-flex items-center justify-center gap-1.5 w-full py-2.5 bg-black text-white text-xs font-bold rounded-xl hover:bg-neutral-800 transition-colors"
              >
                <ShoppingBag size={14} />
                상점에서 구독권 구매
              </CreatorSiteLink>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-neutral-100 bg-neutral-50/50 flex items-center justify-end">
          <button
            type="button"
            onClick={dismissForToday}
            className="text-[11px] font-bold text-neutral-400 hover:text-neutral-700 transition-colors"
          >
            오늘 하루 보지 않기
          </button>
        </div>
      </div>
    </div>
  )
}
