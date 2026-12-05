'use client'

import { useState, useEffect, useCallback, useRef } from 'react'
import { Loader2, Gauge, Upload, Download, UserRound } from 'lucide-react'
import { adminGetTransferStats } from '@/app/actions/adminWorlds'
import { AdminPageHeader, Panel, PanelHeader, Button, Badge, EmptyState } from '@/components/admin/ui'

/* eslint-disable @typescript-eslint/no-explicit-any */

function DirPanel({ title, icon, dir }: { title: string; icon: React.ReactNode; dir: any }) {
  return (
    <Panel className="overflow-hidden">
      <PanelHeader
        icon={icon}
        title={title}
        description={dir?.configuredMbps > 0 ? `상한 ${dir.configuredMbps} MB/s (공평 큐잉)` : '비활성(무제한)'}
        action={dir?.active ? <Badge tone="primary">활성 {dir.active.activeSessions}건</Badge> : <Badge tone="neutral">유휴</Badge>}
      />
      {!dir?.active || dir.active.activeSessions === 0 ? (
        <EmptyState icon={icon} title="진행 중인 전송이 없습니다." />
      ) : (
        <div className="divide-y divide-neutral-100">
          {dir.active.users.map((u: any) => (
            <div key={u.name} className="flex items-center justify-between px-5 py-2.5">
              <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-neutral-700"><UserRound className="h-3.5 w-3.5 text-neutral-400" />{u.name}</span>
              <div className="flex items-center gap-2 text-xs text-neutral-400">
                <span>세션 {u.sessions}</span>
                <Badge tone="neutral">가중치 {u.weight}</Badge>
              </div>
            </div>
          ))}
          {dir.active.anonSessions > 0 && (
            <div className="flex items-center justify-between px-5 py-2.5 text-xs text-neutral-400">
              <span>익명(비로그인) 세션</span><span>{dir.active.anonSessions}건</span>
            </div>
          )}
        </div>
      )}
    </Panel>
  )
}

export default function TransferMonitorClient() {
  const [data, setData] = useState<any | null>(null)
  const [loading, setLoading] = useState(true)
  const [auto, setAuto] = useState(true)
  const timer = useRef<ReturnType<typeof setInterval> | null>(null)

  const fetchRows = useCallback(() => {
    return adminGetTransferStats().then((res) => {
      if (res.success) setData(res)
      setLoading(false)
    })
  }, [])
  const load = () => {  return fetchRows() }

  useEffect(() => {
    fetchRows()
    if (auto) { timer.current = setInterval(fetchRows, 3000) }
    return () => { if (timer.current) clearInterval(timer.current) }
  }, [auto, fetchRows])

  return (
    <div>
      <AdminPageHeader
        icon={<Gauge className="h-5 w-5" />}
        title="전송 스로틀 모니터"
        description="업로드/다운로드 활성 전송과 대역 상한을 실시간 확인합니다. (단일 프로세스 인메모리 관점 · 대용량 업로드가 회선 포화 시 MC 끊김 방지)"
        actions={
          <>
            <Button size="sm" variant={auto ? 'primary' : 'secondary'} onClick={() => setAuto((v) => !v)}>{auto ? '자동갱신 ON' : '자동갱신 OFF'}</Button>
            <Button size="sm" variant="secondary" onClick={load}>새로고침</Button>
          </>
        }
      />
      {loading ? (
        <div className="flex justify-center py-16 text-neutral-300"><Loader2 className="h-7 w-7 animate-spin" /></div>
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <DirPanel title="다운로드 송신" icon={<Download className="h-4 w-4" />} dir={data?.download} />
          <DirPanel title="업로드 수신" icon={<Upload className="h-4 w-4" />} dir={data?.upload} />
        </div>
      )}
      <p className="mt-4 text-xs text-neutral-400">
        상한 조정은 환경변수 <code className="rounded bg-neutral-100 px-1">WORLD_DOWNLOAD_THROTTLE_MBPS</code> / <code className="rounded bg-neutral-100 px-1">WORLD_UPLOAD_THROTTLE_MBPS</code>(재시작 반영). 값 <code className="rounded bg-neutral-100 px-1">0</code> = 무제한.
      </p>
    </div>
  )
}
