'use client'

import { Coins, Check, Loader2, Unlock, HardDrive } from 'lucide-react'
import { gbLabel, userLevelBuyBlocker, type UserLevelSnapshot } from '@/lib/userLevel'

interface Props {
  info: UserLevelSnapshot
  balance: number | null
  linked: boolean
  busy: boolean
  onBuy: () => void
}

const num = (n: number) => n.toLocaleString('ko-KR')

function ProgressRow({ label, have, need, met, text }: { label: string; have: number; need: number; met: boolean; text: string }) {
  const pct = need > 0 ? Math.min(100, (have / need) * 100) : 100
  return (
    <div className="flex items-center gap-3 text-xs">
      <span className="w-16 shrink-0 font-semibold text-neutral-500">{label}</span>
      <div className="h-2 flex-1 overflow-hidden rounded-full bg-neutral-200">
        <div className={`h-full rounded-full ${met ? 'bg-neutral-900' : 'bg-neutral-400'}`} style={{ width: `${pct}%` }} />
      </div>
      <span className="flex w-40 shrink-0 items-center justify-end gap-1 font-bold tabular-nums text-neutral-900">
        {text}
        {met && <Check size={13} className="text-emerald-600" />}
      </span>
    </div>
  )
}

export default function UserLevelCard({ info, balance, linked, busy, onBuy }: Props) {
  const next = info.next
  const blocker = userLevelBuyBlocker({ linked, balance, next })

  return (
    <div className="rounded-2xl border border-neutral-200 bg-white p-5">
      <div className="flex items-center gap-2.5">
        <div className="grid h-10 w-10 place-items-center rounded-xl bg-neutral-900 ring-1 ring-black/10">
          <HardDrive size={20} className="text-white" />
        </div>
        <div>
          <div className="font-extrabold text-neutral-900">클라우드 레벨</div>
          <div className="text-xs font-bold text-neutral-900">지금 Lv.{info.level} · {gbLabel(info.quotaBytes)}</div>
        </div>
      </div>

      <div className="mt-4 flex flex-wrap gap-2">
        {info.levels.map((l) => {
          const have = l.level <= info.level
          const current = l.level === info.level
          return (
            <span
              key={l.level}
              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-bold ${
                current ? 'bg-neutral-900 text-white' : have ? 'bg-[#F1EFE8] text-neutral-900' : 'bg-neutral-50 text-neutral-400'
              }`}
            >
              Lv.{l.level} {gbLabel(l.quotaBytes)}
              {have && <Check size={11} />}
            </span>
          )
        })}
      </div>

      {info.subscriptionOverrides && (
        <p className="mt-3 text-[11px] font-medium text-neutral-500">
          지금은 더 큰 용량({gbLabel(info.effectiveQuotaBytes ?? Infinity)})이 적용 중이에요. 산 레벨은 구독·역할이 바뀌어도 계속 남아요.
        </p>
      )}

      {next ? (
        <div className="mt-4 space-y-3">
          <div className="text-sm font-bold text-neutral-900">다음 레벨 Lv.{next.level} → 클라우드 {gbLabel(next.quotaBytes)}</div>
          <ProgressRow
            label="접속시간"
            have={next.playtime.haveMinutes}
            need={next.playtime.needMinutes}
            met={next.playtime.met}
            text={`${num(Math.floor(next.playtime.haveMinutes / 60))} / ${num(Math.floor(next.playtime.needMinutes / 60))}시간`}
          />
          <ProgressRow
            label="블록 설치"
            have={next.blocks.have}
            need={next.blocks.need}
            met={next.blocks.met}
            text={`${num(next.blocks.have)} / ${num(next.blocks.need)}`}
          />
          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <span className="inline-flex items-center gap-1.5 text-sm font-bold text-neutral-900">
              {next.price > 0 ? <><Coins size={15} className="text-amber-500" /> {num(next.price)} 코인</> : '무료'}
            </span>
            <button
              onClick={onBuy}
              disabled={busy || blocker !== null}
              className="flex items-center justify-center gap-1.5 rounded-lg bg-black px-5 py-2 text-sm font-bold text-white transition-colors hover:bg-neutral-800 disabled:opacity-50"
            >
              {busy ? <Loader2 size={14} className="animate-spin" /> : <Unlock size={14} />}
              {busy ? '처리 중…' : '해금하기'}
            </button>
          </div>
          {blocker && <p className="text-right text-[11px] font-medium text-neutral-500">{blocker}</p>}
          <p className="text-[11px] text-neutral-400">
            메인 서버에서 손으로 놓은 블록만 세고, 부순 블록은 빠집니다 (WorldEdit·Axiom 제외) · 접속시간은 잠수 시간을 빼고 셉니다
          </p>
        </div>
      ) : (
        <p className="mt-4 text-sm font-bold text-neutral-900">
          최고 레벨이에요 (Lv.{info.level} · {gbLabel(info.quotaBytes)})
        </p>
      )}
    </div>
  )
}
