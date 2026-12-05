import { prisma } from '@/lib/prisma'
import { ShieldCheck, UserCheck, UserX, Fingerprint } from 'lucide-react'
import { currentAdminRole } from '@/lib/admin-auth'
import { isSuperAdmin, hasFullVerification, isDiscordOnlyAccount } from '@/lib/roles'
import { AdminPageHeader, StatCard, StatGrid, Panel, PanelHeader } from '@/components/admin/ui'
import MembersOverviewClient, { type MemberRow } from './MembersOverviewClient'

export const dynamic = 'force-dynamic'

// 회원 현황 — 3종 인증(웹가입+디스코드 길드+마크) 퍼널 · 2FA 도입 현황 · 길드 이탈 감지.
// "왜 건축이 안 되냐" 문의의 원인을 한 화면에서 파악한다(개별 회원을 열지 않고 전수 조회).
export default async function AdminMembersPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>
}) {
  const params = await searchParams
  const filter = typeof params.filter === 'string' ? params.filter : 'issues'
  const canSuper = isSuperAdmin(await currentAdminRole())

  const profiles = await prisma.profile.findMany({
    select: {
      id: true, creator_name: true, display_name: true, role: true,
      email: true, password: true, discord_id: true, discord_in_guild: true,
      minecraft_uuid: true, minecraft_username: true, minecraft_nick: true, two_factor_enabled: true,
      created_at: true, last_seen_at: true,
    },
    orderBy: { created_at: 'desc' },
  })

  // 웹 가입: 이메일·비밀번호, 또는 Discord 가입 계정(이메일 인증 생략 — roles.hasFullVerification 과 같은 규칙)
  const hasWeb = (p: (typeof profiles)[number]) => !!(p.email && p.password) || isDiscordOnlyAccount(p)
  const hasDiscord = (p: (typeof profiles)[number]) => !!p.discord_id
  const inGuild = (p: (typeof profiles)[number]) => !!p.discord_id && p.discord_in_guild
  const hasMc = (p: (typeof profiles)[number]) => !!p.minecraft_uuid
  const fullVerified = (p: (typeof profiles)[number]) => hasFullVerification(p)
  const isPrivileged = (p: (typeof profiles)[number]) => ['admin', 'manager'].includes((p.role || '').toLowerCase())

  const total = profiles.length
  const webCount = profiles.filter(hasWeb).length
  const discordCount = profiles.filter(hasDiscord).length
  const guildCount = profiles.filter(inGuild).length
  const mcCount = profiles.filter(hasMc).length
  const fullCount = profiles.filter(fullVerified).length
  const leftGuild = profiles.filter((p) => hasDiscord(p) && !p.discord_in_guild)
  const twoFaCount = profiles.filter((p) => p.two_factor_enabled).length
  const privNo2fa = profiles.filter((p) => isPrivileged(p) && !p.two_factor_enabled && p.creator_name !== 'admin')

  // 목록 필터: issues(길드이탈+미완성) | left-guild | incomplete | priv-no-2fa | all
  let listed = profiles
  if (filter === 'left-guild') listed = leftGuild
  else if (filter === 'incomplete') listed = profiles.filter((p) => !fullVerified(p))
  else if (filter === 'priv-no-2fa') listed = privNo2fa
  else if (filter === 'issues') listed = profiles.filter((p) => (hasDiscord(p) && !p.discord_in_guild) || (!fullVerified(p) && (p.role || 'user').toLowerCase() === 'user'))

  const rows: MemberRow[] = listed.slice(0, 200).map((p) => ({
    id: p.id,
    name: p.creator_name,
    display: p.display_name,
    role: p.role,
    web: hasWeb(p),
    discord: hasDiscord(p),
    inGuild: inGuild(p),
    mc: hasMc(p),
    mcName: p.minecraft_nick || p.minecraft_username,
    twoFa: p.two_factor_enabled,
    full: fullVerified(p),
    lastSeen: p.last_seen_at ? p.last_seen_at.toISOString() : null,
  }))

  const pct = (n: number) => (total > 0 ? Math.round((n / total) * 100) : 0)

  return (
    <div>
      <AdminPageHeader
        icon={<UserCheck className="h-5 w-5" />}
        title="회원 현황"
        description="웹 가입·디스코드 참여·마인크래프트 연동 상태와 2차 인증 설정을 확인합니다."
      />

      <StatGrid cols={4} className="mb-6">
        <StatCard tone="primary" icon={<UserCheck className="h-5 w-5" />} label="3종 인증 완료" value={`${fullCount.toLocaleString()}명`} hint={`전체 ${total}명 중 ${pct(fullCount)}%`} />
        <StatCard tone="neutral" icon={<Fingerprint className="h-5 w-5" />} label="인증 단계별" value={`${pct(webCount)}·${pct(guildCount)}·${pct(mcCount)}%`} hint={`웹 ${webCount} · 디스코드 ${guildCount}(연동 ${discordCount}) · 마크 ${mcCount}`} />
        <StatCard tone="danger" icon={<UserX className="h-5 w-5" />} label="디스코드 이탈(연동자 중)" value={`${leftGuild.length.toLocaleString()}명`} hint="건축권한·대시보드 회수 상태" />
        <StatCard tone="warning" icon={<ShieldCheck className="h-5 w-5" />} label="2FA 활성" value={`${pct(twoFaCount)}%`} hint={privNo2fa.length > 0 ? `⚠ 관리자·스태프 미설정 ${privNo2fa.length}명` : '관리자·스태프 전원 설정됨'} />
      </StatGrid>

      <Panel className="overflow-hidden">
        <PanelHeader
          title="회원 목록"
          description={`${listed.length.toLocaleString()}명 (최대 200명 표시) — 각 단계의 인증 여부를 확인하고 디스코드 참여 상태를 다시 조회할 수 있습니다.`}
        />
        <MembersOverviewClient rows={rows} currentFilter={filter} canSuper={canSuper} />
      </Panel>
    </div>
  )
}
