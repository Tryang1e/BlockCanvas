'use client'

import { useState } from 'react'
import Link from 'next/link'
import Image from 'next/image'
import { usePathname } from 'next/navigation'
import { Menu, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { roleLabel } from '@/lib/roles'
import { ADMIN_NAV, resolveActiveHref } from './nav'

// 어드민 그룹형 내비게이션(데스크톱 고정 사이드바 + 모바일 드로어).
// 인증/권한 판정은 서버 layout.tsx 가 담당하고, 여기엔 표시 프롭(canSuper·viewer*)만 내려온다.

function NavList({
  canSuper,
  pathname,
  onNavigate,
}: {
  canSuper: boolean
  pathname: string
  onNavigate?: () => void
}) {
  const activeHref = resolveActiveHref(pathname)
  return (
    <nav className="flex-1 space-y-5 overflow-y-auto px-3 py-4">
      {ADMIN_NAV.map((group) => {
        const items = group.items.filter((it) => !it.super || canSuper)
        if (items.length === 0) return null
        return (
          <div key={group.label}>
            <p className="px-3 pb-1.5 text-[11px] font-bold uppercase tracking-wider text-neutral-400">
              {group.label}
            </p>
            <ul className="space-y-0.5">
              {items.map((item) => {
                const active = item.href === activeHref
                const Icon = item.icon
                return (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      onClick={onNavigate}
                      aria-current={active ? 'page' : undefined}
                      className={cn(
                        'group flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition-colors',
                        active
                          ? 'bg-blue-50 text-blue-700'
                          : 'text-neutral-600 hover:bg-neutral-100 hover:text-neutral-900',
                      )}
                    >
                      <Icon
                        className={cn(
                          'h-[18px] w-[18px] shrink-0',
                          active ? 'text-blue-600' : 'text-neutral-400 group-hover:text-neutral-500',
                        )}
                      />
                      <span className="truncate">{item.label}</span>
                      {item.super && (
                        <span
                          className="ml-auto rounded bg-purple-50 px-1 text-[9px] font-bold uppercase tracking-wide text-purple-500"
                          title="최종 관리자 전용"
                        >
                          super
                        </span>
                      )}
                    </Link>
                  </li>
                )
              })}
            </ul>
          </div>
        )
      })}
    </nav>
  )
}

function Brand() {
  return (
    <div className="flex items-center gap-2">
      <Image
        src="/logo_text.png"
        alt="BLOCK CANVAS"
        width={133}
        height={16}
        className="h-4 w-auto object-contain"
      />
      <span className="text-[10px] font-mono font-bold uppercase tracking-widest text-neutral-400">
        Admin
      </span>
    </div>
  )
}

function ViewerCard({ viewerName, viewerRole }: { viewerName: string; viewerRole: string }) {
  return (
    <div className="border-t border-neutral-200 p-3">
      <div className="flex items-center gap-2.5 rounded-lg px-2 py-1.5">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-neutral-900 text-xs font-bold text-white">
          {(viewerName || 'A').charAt(0).toUpperCase()}
        </span>
        <div className="min-w-0">
          <p className="truncate text-sm font-bold text-neutral-800">{viewerName}</p>
          <p className="truncate text-[11px] text-neutral-500">{roleLabel(viewerRole)}</p>
        </div>
      </div>
    </div>
  )
}

export default function AdminSidebar({
  canSuper,
  viewerName,
  viewerRole,
}: {
  canSuper: boolean
  viewerName: string
  viewerRole: string
}) {
  const pathname = usePathname() || '/adminpage'
  const [open, setOpen] = useState(false)

  return (
    <>
      {/* ── 데스크톱 고정 사이드바 ── */}
      <aside className="fixed inset-y-0 left-0 z-40 hidden w-64 flex-col border-r border-neutral-200 bg-white lg:flex">
        <div className="flex h-14 shrink-0 items-center px-5">
          <Brand />
        </div>
        <NavList canSuper={canSuper} pathname={pathname} />
        <ViewerCard viewerName={viewerName} viewerRole={viewerRole} />
      </aside>

      {/* ── 모바일 상단바 ── */}
      <div className="fixed inset-x-0 top-0 z-40 flex h-14 items-center gap-3 border-b border-neutral-200 bg-white/95 px-4 backdrop-blur lg:hidden">
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label="메뉴 열기"
          className="flex h-9 w-9 items-center justify-center rounded-lg text-neutral-600 hover:bg-neutral-100"
        >
          <Menu className="h-5 w-5" />
        </button>
        <Brand />
      </div>

      {/* ── 모바일 드로어 ── */}
      {open && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div
            className="absolute inset-0 bg-black/40 backdrop-blur-sm"
            onClick={() => setOpen(false)}
            aria-hidden
          />
          <aside className="absolute inset-y-0 left-0 flex w-72 flex-col border-r border-neutral-200 bg-white shadow-xl">
            <div className="flex h-14 shrink-0 items-center justify-between px-5">
              <Brand />
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="메뉴 닫기"
                className="flex h-9 w-9 items-center justify-center rounded-lg text-neutral-500 hover:bg-neutral-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <NavList
              canSuper={canSuper}
              pathname={pathname}
              onNavigate={() => setOpen(false)}
            />
            <ViewerCard viewerName={viewerName} viewerRole={viewerRole} />
          </aside>
        </div>
      )}
    </>
  )
}
