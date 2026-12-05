import { prisma } from '@/lib/prisma'
import { Globe2, HardDrive, Archive, Share2 } from 'lucide-react'
import { formatBytes, profileQuotaBytes } from '@/lib/worldQuota'
import { currentAdminRole } from '@/lib/admin-auth'
import { isSuperAdmin } from '@/lib/roles'
import { AdminPageHeader, StatCard, StatGrid, Panel, PanelHeader } from '@/components/admin/ui'
import WorldConsoleClient, { type WorldRow, type QuotaRow } from './WorldConsoleClient'

export const dynamic = 'force-dynamic'

// 전역 월드 관리 콘솔 — 전체 유저 개인 월드를 한 목록에서 정렬/검색하고 관리자 대행 조치.
// 접근=staff(상위 layout 게이트). 영구 삭제 버튼만 super 노출(서버 액션 재검증).
export default async function AdminWorldsPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>
}) {
  const params = await searchParams
  const q = typeof params.q === 'string' ? params.q.trim() : ''
  const status = typeof params.status === 'string' ? params.status : 'all'
  const viewerRole = await currentAdminRole()

  const where: Record<string, unknown> = {}
  if (status !== 'all' && ['active', 'archived', 'provisioning'].includes(status)) where.status = status
  if (q) where.OR = [
    { name: { contains: q } },
    { owner: { creator_name: { contains: q } } },
    { owner: { minecraft_username: { contains: q } } },
    { owner: { minecraft_nick: { contains: q } } },
    { owner: { minecraft_uuid: { contains: q } } },
  ]

  const [worlds, agg, statusCounts, exploreCount, quotaOwners] = await Promise.all([
    prisma.minecraftWorld.findMany({
      where,
      orderBy: [{ size_bytes: 'desc' }],
      take: 100,
      include: { owner: { select: { id: true, creator_name: true, minecraft_username: true, minecraft_nick: true, minecraft_uuid: true, world_quota_state: true } } },
    }),
    prisma.minecraftWorld.aggregate({ _sum: { size_bytes: true }, _count: true }),
    prisma.minecraftWorld.groupBy({ by: ['status'], _count: true }),
    prisma.minecraftWorld.count({ where: { explore_shared: true, explore_suspended: false } }),
    // 쿼터 주의 대상: locked/warned 유저 + 사용량 상위
    prisma.profile.findMany({
      where: { minecraft_worlds: { some: {} } },
      select: {
        id: true, creator_name: true, minecraft_username: true, minecraft_nick: true, minecraft_uuid: true, role: true, user_level: true, world_quota_state: true,
        minecraft_worlds: { select: { size_bytes: true } },
      },
    }),
  ])

  const totalBytes = Number(agg._sum.size_bytes ?? 0)
  const countBy = (s: string) => statusCounts.find((c) => c.status === s)?._count ?? 0

  // 유저별 사용량 집계(월드 합; 스키매틱은 서버 조회 비용이 커 콘솔에선 월드만) → 상위 15 + 잠금/경고 전원.
  const usageRows: QuotaRow[] = quotaOwners
    .map((p) => {
      const used = p.minecraft_worlds.reduce((s, w) => s + Number(w.size_bytes), 0)
      const total = profileQuotaBytes(p)
      return {
        id: p.id,
        name: p.minecraft_nick || p.minecraft_username || p.creator_name,
        role: p.role,
        state: p.world_quota_state,
        usedLabel: formatBytes(used),
        totalLabel: Number.isFinite(total) ? formatBytes(total) : '∞',
        pct: Number.isFinite(total) && total > 0 ? Math.min(100, Math.round((used / total) * 100)) : 0,
        used,
      }
    })
    .sort((a, b) => b.used - a.used)
  const flagged = usageRows.filter((r) => r.state !== 'ok')
  const top = usageRows.slice(0, 15)
  const quotaList = [...flagged, ...top.filter((t) => !flagged.some((f) => f.id === t.id))].slice(0, 20)

  const rows: WorldRow[] = worlds.map((w) => {
    let backupCount = 0
    try { backupCount = w.backups ? (JSON.parse(w.backups) as unknown[]).length : 0 } catch { /* 무시 */ }
    return {
      id: w.id,
      name: w.name,
      status: w.status,
      sizeLabel: formatBytes(Number(w.size_bytes)),
      ownerId: w.owner.id,
      ownerName: w.owner.minecraft_nick || w.owner.minecraft_username || w.owner.creator_name,
      ownerAccount: w.owner.creator_name,
      ownerUuid: w.owner.minecraft_uuid,
      ownerQuotaState: w.owner.world_quota_state,
      lastActive: w.last_active_at ? w.last_active_at.toISOString() : null,
      backupCount,
      hasBackup: !!w.backup_path,
      exploreShared: w.explore_shared,
      exploreSuspended: w.explore_suspended,
      mvWorld: w.mv_world,
    }
  })

  return (
    <div>
      <AdminPageHeader
        icon={<Globe2 className="h-5 w-5" />}
        title="월드 콘솔"
        description="전체 유저 개인 월드의 용량·상태를 감독하고, 관리자 대행으로 백업·보관·복구·삭제합니다."
      />

      <StatGrid cols={4} className="mb-6">
        <StatCard tone="primary" icon={<Globe2 className="h-5 w-5" />} label="전체 월드" value={agg._count.toLocaleString()} hint={`활성 ${countBy('active')} · 보관 ${countBy('archived')} · 준비중 ${countBy('provisioning')}`} />
        <StatCard tone="warning" icon={<HardDrive className="h-5 w-5" />} label="총 디스크 사용" value={formatBytes(totalBytes)} hint="월드 폴더 합(백업 zip 별도)" />
        <StatCard tone="neutral" icon={<Archive className="h-5 w-5" />} label="쿼터 주의 유저" value={flagged.length.toLocaleString()} hint="warned + locked" />
        <StatCard tone="info" icon={<Share2 className="h-5 w-5" />} label="탐방 공유 중" value={exploreCount.toLocaleString()} />
      </StatGrid>

      <Panel className="mb-6 overflow-hidden">
        <PanelHeader title="유저별 클라우드 사용량" description="잠금/경고 유저 전원 + 사용량 상위. 재평가로 잘못 잠긴 유저를 복구할 수 있습니다. (월드 용량 기준 — 스키매틱 제외)" />
        <WorldConsoleClient mode="quota" quotaRows={quotaList} worlds={[]} canSuper={isSuperAdmin(viewerRole)} currentQ={q} currentStatus={status} />
      </Panel>

      <Panel className="overflow-hidden">
        <PanelHeader title="월드 목록" description={`용량 큰 순 · 최대 100개 표시${q ? ` · 검색: "${q}"` : ''}`} />
        <WorldConsoleClient mode="worlds" quotaRows={[]} worlds={rows} canSuper={isSuperAdmin(viewerRole)} currentQ={q} currentStatus={status} />
      </Panel>
    </div>
  )
}
