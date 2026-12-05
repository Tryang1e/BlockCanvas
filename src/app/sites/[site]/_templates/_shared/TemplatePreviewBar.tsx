'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { PORTFOLIO_TEMPLATES, type PortfolioTemplateId } from '@/lib/portfolioTemplates'

/**
 * 템플릿 미리보기 바 — 소유자가 `?template=` 로 페이지를 열었을 때만 뜬다.
 *
 * ── 왜 필요했나 ───────────────────────────────────────────────────────────────
 * 그전에는 템플릿을 확인할 방법이 **저장뿐**이었다. 즉 고르는 순간 공개 사이트가 바뀌고,
 * 마음에 안 들면 방문자가 이미 본 뒤에 되돌려야 했다. 그래서 아무도 안 바꿨다(라이브 7명
 * 전원 classic). 저장하지 않고 갈아 끼워 보는 길을 열어 준다.
 *
 * ⚠ 소유자 판정은 서버(page.tsx)가 한다 — 이 컴포넌트는 뜰지 말지를 스스로 정하지 않는다.
 *   방문자에게 `?template=` 은 아무 효과가 없다(주소를 공유해도 남의 화면은 안 바뀐다).
 * ⚠ z 는 내비(z-[9999])보다 위. 아래쪽에 두는 이유는 표지 위 편집 버튼(설정·테마·배너)이
 *   전부 상단에 몰려 있어서다.
 * ⚠ 여기서 '적용'을 직접 하지 않는다. 저장은 설정 폼 한 곳이 소유해야 값이 갈리지 않는다.
 */
export default function TemplatePreviewBar({
  active,
  saved,
}: {
  /** 지금 화면에 그려지고 있는 템플릿 */
  active: PortfolioTemplateId
  /** DB 에 저장된 값 — '원래대로' 로 돌아갈 기준 */
  saved: PortfolioTemplateId
}) {
  const pathname = usePathname()
  const meta = PORTFOLIO_TEMPLATES.find(t => t.id === active)

  return (
    <div className="fixed inset-x-0 bottom-0 z-[10000] flex justify-center px-3 pb-3 pointer-events-none">
      <div className="pointer-events-auto w-full max-w-3xl rounded-2xl bg-neutral-900/95 text-white shadow-[0_20px_60px_rgba(0,0,0,0.45)] backdrop-blur-xl border border-white/10">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
          <span className="text-[9px] font-black uppercase tracking-[0.22em] bg-amber-400 text-neutral-900 px-2 py-1 rounded">
            미리보기
          </span>
          <span className="text-xs font-bold">{meta?.name ?? active}</span>
          <span className="text-[11px] text-white/50 font-medium hidden sm:inline">
            저장되지 않았습니다 · 방문자에게는 {PORTFOLIO_TEMPLATES.find(t => t.id === saved)?.name ?? saved} 이(가) 보입니다
          </span>

          <span className="ml-auto flex items-center gap-2">
            <Link
              href="/dashboard/settings"
              className="text-[11px] font-bold px-3 py-1.5 rounded-lg bg-white text-neutral-900 hover:bg-neutral-200 transition-colors"
            >
              설정에서 적용
            </Link>
            <Link
              href={pathname}
              className="text-[11px] font-bold px-3 py-1.5 rounded-lg text-white/70 hover:text-white hover:bg-white/10 transition-colors"
            >
              닫기
            </Link>
          </span>
        </div>

        {/* 갈아끼우기 — 저장 없이 5종을 그대로 넘겨 볼 수 있어야 미리보기가 쓸모 있다 */}
        <div className="flex flex-wrap items-center gap-1.5 px-4 pb-3 border-t border-white/10 pt-2.5">
          {PORTFOLIO_TEMPLATES.map(tpl => {
            const on = tpl.id === active
            return (
              <Link
                key={tpl.id}
                href={`${pathname}?template=${tpl.id}`}
                className={`text-[11px] font-bold px-2.5 py-1.5 rounded-lg transition-colors ${
                  on ? 'bg-white text-neutral-900' : 'text-white/65 hover:text-white hover:bg-white/10'
                }`}
              >
                {tpl.name}
                {tpl.id === saved && <span className="ml-1.5 text-[9px] opacity-60">적용중</span>}
              </Link>
            )
          })}
        </div>
      </div>
    </div>
  )
}
