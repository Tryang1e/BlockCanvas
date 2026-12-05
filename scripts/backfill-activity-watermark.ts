/**
 * 활동 보상 진행도 백필 — 마일스톤 '횟수' → 보상 완료 '분/개수' 워터마크(Profile.playtime_minutes_paid · block_units_paid).
 *
 * 배경: 진행도를 floor(누적/step) 횟수로 저장하던 탓에, 어드민이 step(간격)을 바꾸면 과거 이력 전체가 재계산됐다.
 *       2026-07-31 접속 마일스톤 60분→30분 변경 때 4명에게 11,760 코인이 5분 만에 소급 지급됐고, 반대로 step 을
 *       늘리면 카운터가 앞서 있어 수십 시간 동안 보상이 조용히 멈춘다. 워터마크는 절대량이라 step 과 무관하다.
 *
 * 실행: npx tsx scripts/backfill-activity-watermark.ts       (--dry 로 미리보기)
 *   - DB: 루트 dev.db (lib/prisma.ts 와 동일 libsql 어댑터)
 *   - 워터마크 = max(원장에 기록된 최대 보고치, 레거시 횟수 × 현재 step)
 *       · 원장 우선: 각 지급의 reason 에 그때 보고된 누적치가 그대로 남아있어 "여기까지는 이미 보상함"의 실측 근거다.
 *         레거시 횟수 × step 은 그 유저가 마지막으로 지급받을 당시의 step 을 알 수 없어(60분 시절/30분 시절 혼재)
 *         단독으로 쓰면 과소평가 → 재지급 위험이 있다.
 *       · max: 원장 행이 없는(유실/캡) 경우의 하한 보호. 둘 중 큰 값이라 어느 쪽이든 이중지급이 나지 않는다.
 *   - **최초 이관 전용**: 워터마크가 이미 0 보다 큰 유저는 건너뛴다(값 보존). 재실행은 아직 이관 안 된 유저만
 *     처리하는 완전한 no-op 이라 안전하지만, 이미 이관된 유저를 원장으로 다시 덮지는 않는다(자투리 보호).
 */
import { PrismaClient } from '@prisma/client'
import { PrismaLibSql } from '@prisma/adapter-libsql'
import path from 'path'

const adapter = new PrismaLibSql({ url: 'file:' + path.join(process.cwd(), 'dev.db') })
const prisma = new PrismaClient({ adapter })
const DRY = process.argv.includes('--dry')

/** SiteSetting 의 현재 step(economyConfig 와 동일 키·기본값). 레거시 횟수 환산에만 쓰인다. */
async function currentStep(key: string, fallback: number): Promise<number> {
  const row = await prisma.siteSetting.findUnique({ where: { key } })
  const n = row ? parseInt(String(row.value).replace(/[^0-9-]/g, ''), 10) : NaN
  return Number.isFinite(n) && n > 0 ? n : fallback
}

async function main() {
  const playtimeStep = await currentStep('economy_playtime_step', 60)
  const blockStep = await currentStep('economy_block_step', 100)
  console.log(`현재 step — 접속 ${playtimeStep}분 / 블록 ${blockStep}개`)

  // 원장에서 유저별 '보고된 누적치' 최대값 수집. reason 예: "누적접속 4709분", "블록 순설치 5684 (구독 부스트 +100%)"
  const awards = await prisma.coinAward.findMany({
    where: { source: { in: ['playtime', 'block_place'] } },
    select: { profile_id: true, minecraft_uuid: true, source: true, reason: true },
  })
  const seen = { playtime: new Map<string, number>(), block_place: new Map<string, number>() }
  for (const a of awards) {
    const m = a.reason?.match(a.source === 'playtime' ? /누적접속\s+(\d+)\s*분/ : /블록 순설치\s+(\d+)/)
    if (!m) continue
    const v = parseInt(m[1], 10)
    if (!Number.isFinite(v)) continue
    const bucket = seen[a.source as 'playtime' | 'block_place']
    for (const k of [a.profile_id, a.minecraft_uuid]) {
      if (!k) continue
      if ((bucket.get(k) ?? 0) < v) bucket.set(k, v)
    }
  }

  const profiles = await prisma.profile.findMany({
    select: {
      id: true, minecraft_uuid: true, minecraft_username: true,
      playtime_milestones_paid: true, block_milestones_paid: true,
      playtime_minutes_paid: true, block_units_paid: true,
    },
  })

  let changed = 0
  for (const p of profiles) {
    const ledgerOf = (b: Map<string, number>) => Math.max(b.get(p.id) ?? 0, p.minecraft_uuid ? b.get(p.minecraft_uuid) ?? 0 : 0)
    // ⚠ 이미 워터마크가 있는(=마이그레이션 끝난) 유저는 건드리지 않는다. 원장값은 '그때 보고된 누적치'라
    //    워터마크(=지급 경계까지 내림)보다 항상 크거나 같다 → 덮어쓰면 아직 보상 안 된 자투리(<step)가 날아간다.
    //    실제로 2026-07-31 재실행에서 7680 → 7683 으로 3분을 깎았다. 이 스크립트는 '최초 이관' 전용이다.
    const playMark = p.playtime_minutes_paid > 0
      ? p.playtime_minutes_paid
      : Math.max(ledgerOf(seen.playtime), p.playtime_milestones_paid * playtimeStep)
    const blockMark = p.block_units_paid > 0
      ? p.block_units_paid
      : Math.max(ledgerOf(seen.block_place), p.block_milestones_paid * blockStep)
    if (playMark === p.playtime_minutes_paid && blockMark === p.block_units_paid) continue
    changed++
    console.log(
      `${(p.minecraft_username ?? p.id).padEnd(20)} 접속 ${p.playtime_minutes_paid} → ${playMark}분` +
      `   블록 ${p.block_units_paid} → ${blockMark}개`
    )
    if (!DRY) {
      await prisma.profile.update({
        where: { id: p.id },
        data: { playtime_minutes_paid: playMark, block_units_paid: blockMark },
      })
    }
  }
  console.log(`\n${DRY ? '[dry-run] ' : ''}대상 ${profiles.length}명 중 ${changed}명 갱신${DRY ? ' 예정' : ' 완료'}.`)
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1 })
  .finally(() => prisma.$disconnect())
