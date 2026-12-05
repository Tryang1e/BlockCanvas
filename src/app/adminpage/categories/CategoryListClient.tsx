'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Loader2, GitMerge, Trash2 } from 'lucide-react'
import { deleteCategoryAction, mergeCategoryAction } from '@/app/actions/admin'
import { Button, Badge, EmptyState, TableShell, Thead, Th, Tbody, Tr, Td } from '@/components/admin/ui'

type Usage = { id: string; name: string; slug: string; count: number }

export default function CategoryListClient({ usage, orphan }: { usage: Usage[]; orphan: number }) {
  const router = useRouter()
  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [mergeFrom, setMergeFrom] = useState('')
  const [mergeTo, setMergeTo] = useState('')

  async function del(c: Usage) {
    if (!confirm(`'${c.name}' 카테고리를 삭제할까요?${c.count > 0 ? `\n⚠ 게시물 ${c.count}개가 이 카테고리를 참조 중입니다(미분류가 됩니다). 병합을 먼저 고려하세요.` : ''}`)) return
    setBusy(c.id); setMsg(null)
    try {
      const res = await deleteCategoryAction(c.id)
      if (res?.error) setMsg({ ok: false, text: res.error })
      else { setMsg({ ok: true, text: '삭제했습니다.' }); router.refresh() }
    } finally { setBusy(null) }
  }

  async function merge() {
    if (!mergeFrom || !mergeTo) { setMsg({ ok: false, text: '병합할 카테고리(원본→대상)를 선택하세요.' }); return }
    if (mergeFrom === mergeTo) { setMsg({ ok: false, text: '서로 다른 카테고리를 선택하세요.' }); return }
    const from = usage.find((u) => u.id === mergeFrom)
    const to = usage.find((u) => u.id === mergeTo)
    if (!confirm(`'${from?.name}'(게시물 ${from?.count}개) → '${to?.name}' 로 병합하고 '${from?.name}'을 삭제할까요?`)) return
    setBusy('merge'); setMsg(null)
    try {
      const res = await mergeCategoryAction(mergeFrom, mergeTo)
      if (res?.error) setMsg({ ok: false, text: res.error })
      else { setMsg({ ok: true, text: res.message || '병합됨' }); setMergeFrom(''); setMergeTo(''); router.refresh() }
    } finally { setBusy(null) }
  }

  return (
    <div>
      {msg && <div className={`m-4 rounded-lg px-3 py-2 text-xs font-medium ${msg.ok ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`}>{msg.text}</div>}

      {/* 병합 도구 */}
      <div className="flex flex-wrap items-center gap-2 border-b border-neutral-200 bg-neutral-50/70 p-4">
        <span className="inline-flex items-center gap-1.5 text-xs font-bold text-neutral-500"><GitMerge className="h-4 w-4" /> 병합</span>
        <select value={mergeFrom} onChange={(e) => setMergeFrom(e.target.value)} className="rounded-lg border border-neutral-300 px-2 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-blue-500">
          <option value="">원본(삭제됨)</option>
          {usage.map((u) => <option key={u.id} value={u.id}>{u.name} ({u.count})</option>)}
        </select>
        <span className="text-xs text-neutral-400">→</span>
        <select value={mergeTo} onChange={(e) => setMergeTo(e.target.value)} className="rounded-lg border border-neutral-300 px-2 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-blue-500">
          <option value="">대상</option>
          {usage.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
        </select>
        <Button size="sm" variant="secondary" onClick={merge} disabled={busy === 'merge' || !mergeFrom || !mergeTo}>{busy === 'merge' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : '병합 실행'}</Button>
        {orphan > 0 && <span className="ml-auto"><Badge tone="warning">미분류 게시물 {orphan}개</Badge></span>}
      </div>

      {usage.length === 0 ? (
        <EmptyState title="생성된 카테고리가 없습니다." description="오른쪽에서 새 카테고리를 추가하세요." />
      ) : (
        <TableShell>
          <Thead><tr><Th>카테고리 이름</Th><Th>슬러그</Th><Th align="right">게시물 수</Th><Th align="right">관리</Th></tr></Thead>
          <Tbody>
            {usage.map((c) => (
              <Tr key={c.id}>
                <Td className="font-bold text-neutral-800">{c.name}</Td>
                <Td className="font-mono text-xs text-neutral-500">{c.slug}</Td>
                <Td align="right"><Badge tone={c.count > 0 ? 'primary' : 'neutral'}>{c.count.toLocaleString()}개</Badge></Td>
                <Td align="right">
                  <Button size="sm" variant="danger" onClick={() => del(c)} disabled={busy === c.id}>
                    {busy === c.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                  </Button>
                </Td>
              </Tr>
            ))}
          </Tbody>
        </TableShell>
      )}
    </div>
  )
}
