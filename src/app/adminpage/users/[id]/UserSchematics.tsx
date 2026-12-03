'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Loader2, FolderOpen, Trash2, FileBox } from 'lucide-react'
import { adminListUserSchematics, adminDeleteUserSchematic } from '@/app/actions/adminWorlds'
import { Panel, PanelHeader, Button, EmptyState } from '@/components/admin/ui'

type SchemFile = { name: string; path: string; sizeLabel: string; bytes: number; mtime: number }

export default function UserSchematics({ userId, mcLinked, canSuper }: { userId: string; mcLinked: boolean; canSuper: boolean }) {
  const router = useRouter()
  const [files, setFiles] = useState<SchemFile[] | null>(null)
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  async function load() {
    setLoading(true); setMsg(null)
    try {
      const res = await adminListUserSchematics(userId)
      if (res.success) { setFiles(res.files as SchemFile[]); setTotal(res.total) }
      else { setMsg({ ok: false, text: res.error || '조회 실패' }); setFiles([]) }
    } finally { setLoading(false) }
  }

  async function del(f: SchemFile) {
    const reason = prompt(`'${f.path}' 을(를) 삭제합니다. 사유(소유자 안내):`)
    if (!reason) return
    setBusy(f.path); setMsg(null)
    try {
      const res = await adminDeleteUserSchematic(userId, f.path, reason)
      if (res?.error) setMsg({ ok: false, text: res.error })
      else { setMsg({ ok: true, text: res.message || '삭제됨' }); setFiles((prev) => (prev ? prev.filter((x) => x.path !== f.path) : prev)); router.refresh() }
    } finally { setBusy(null) }
  }

  return (
    <Panel className="mt-6 overflow-hidden">
      <PanelHeader
        icon={<FileBox className="h-4 w-4" />}
        title="스키매틱 클라우드 파일"
        description="개인 스키매틱(.bp/.schem) 파일 감사 — 저작권 위반 파일 테이크다운. 쿼터에도 함께 반영됩니다."
        action={mcLinked ? <Button size="sm" variant="secondary" onClick={load} disabled={loading}>{loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FolderOpen className="h-3.5 w-3.5" />} {files ? '새로고침' : '파일 불러오기'}</Button> : undefined}
      />
      {msg && <div className={`mx-5 mt-4 rounded-lg px-3 py-2 text-xs font-medium ${msg.ok ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`}>{msg.text}</div>}
      {!mcLinked ? (
        <div className="p-5 text-xs text-neutral-400">마크 미연동 회원 — 스키매틱 클라우드가 없습니다.</div>
      ) : files === null ? (
        <div className="p-5 text-xs text-neutral-400">파일 목록은 요청 시 서버에서 조회합니다. 위 버튼으로 불러오세요.</div>
      ) : files.length === 0 ? (
        <EmptyState icon={<FileBox className="h-7 w-7" />} title="스키매틱 파일이 없습니다." />
      ) : (
        <>
          <div className="border-b border-neutral-100 px-5 py-2 text-xs text-neutral-400">총 {total.toLocaleString()}개{total > files.length ? ` (상위 ${files.length}개 표시)` : ''}</div>
          <div className="max-h-96 divide-y divide-neutral-100 overflow-y-auto">
            {files.map((f) => (
              <div key={f.path} className="flex items-center justify-between gap-3 px-5 py-2.5">
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium text-neutral-700" title={f.path}>{f.path}</div>
                  <div className="text-[11px] text-neutral-400">{f.sizeLabel} · {new Date(f.mtime).toLocaleDateString('ko-KR')}</div>
                </div>
                {/* 파일 영구삭제는 최종 관리자 전용 — 스태프는 조회(감사)까지만. */}
                {canSuper && (
                  <Button size="sm" variant="danger" onClick={() => del(f)} disabled={busy === f.path}>
                    {busy === f.path ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                  </Button>
                )}
              </div>
            ))}
          </div>
        </>
      )}
    </Panel>
  )
}
