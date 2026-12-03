/**
 * 유실된 Patreon 결제 소급 반영 — 웹훅이 무장되지 않았던 기간의 결제 1건을 사후에 정상 처리한다.
 *
 * 배경: Patreon 웹훅은 2026-07-21 에 코드가 들어갔지만 ①포털 웹훅 미등록 ②PATREON_WEBHOOK_SECRET 미설정
 *       ③Cloudflare 사용자 지정 규칙(국가≠KR → 대화형 챌린지)의 3중 차단으로 2026-08-15 까지 한 번도 동작하지 않았다.
 *       그동안 발생한 결제 이벤트는 Patreon 이 재전송하지 않으므로(등록 이전 이벤트는 큐에 남지 않는다) 영영 도착하지 않는다.
 *       → 그 결제를 "웹훅이 그때 도착했더라면" 과 동일하게 만들기 위해, 실제 처리 함수를 그대로 호출한다.
 *
 * 실행: npx tsx scripts/backfill-patreon-lost-charge.ts --user <patreon_user_id> --date <ISO> --tier full|lite [--dry]
 *   예) npx tsx scripts/backfill-patreon-lost-charge.ts --user 155200481 --date 2026-08-15T00:35:28.000Z --tier full --dry
 *
 *   - 청구일(--date)은 Patreon 의 member.last_charge_date 실측값을 그대로 넣는다(캠페인 멤버 API 로 확인 가능).
 *     이 값이 멱등 키다 — applyPatreonWebhookCharge 는 저장된 patreon_last_charge_date 보다 '새' 청구일일 때만 가산하므로
 *     **재실행해도 두 번 지급되지 않는다**(두 번째부터 applied=false, reason=duplicate).
 *   - 티어(--tier)는 결제 금액으로 판정한다: 350센트(BlockCanvas Membership)=full, Lite 등급=lite.
 *     patreonTierFromCents 와 동일 기준(PATREON_PREMIUM_MIN_CENTS, 기본 300).
 *   - 구독 가산·역할 승격·쿼터 재평가·인게임 동기화·CreatorLog 원장까지 웹훅 경로와 100% 동일하게 수행된다.
 */
import 'dotenv/config'
import { prisma } from '@/lib/prisma'
import { applyPatreonWebhookCharge, type PatreonTier } from '@/lib/patreonGrant'
import { subscriptionDaysLeft } from '@/lib/subscription'

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : undefined
}

const DRY = process.argv.includes('--dry')
const userId = arg('user')
const dateRaw = arg('date')
const tier = (arg('tier') || 'full') as PatreonTier

async function main() {
  if (!userId || !dateRaw) {
    console.error('사용법: npx tsx scripts/backfill-patreon-lost-charge.ts --user <patreon_user_id> --date <ISO> [--tier full|lite] [--dry]')
    process.exit(1)
  }
  const chargeDate = new Date(dateRaw)
  if (Number.isNaN(chargeDate.getTime())) {
    console.error(`청구일 파싱 실패: ${dateRaw}`)
    process.exit(1)
  }
  if (tier !== 'full' && tier !== 'lite') {
    console.error(`티어는 full 또는 lite 여야 합니다: ${tier}`)
    process.exit(1)
  }

  const before = await prisma.profile.findUnique({
    where: { patreon_user_id: userId },
    select: {
      creator_name: true, role: true, role_granted_by_sub: true,
      subscription_until: true, lite_subscription_until: true,
      patreon_granted_at: true, patreon_last_charge_date: true,
    },
  })
  if (!before) {
    console.error(`patreon_user_id=${userId} 로 연결된 프로필이 없습니다(연동 전 결제는 반영 불가).`)
    process.exit(1)
  }

  const clock = tier === 'full' ? before.subscription_until : before.lite_subscription_until
  console.log('── 반영 전 ─────────────────────────────')
  console.log(`  유저          : ${before.creator_name} (role=${before.role}, 구독승격=${before.role_granted_by_sub})`)
  console.log(`  ${tier === 'full' ? '프리미엄' : '라이트  '} 만료 : ${clock ? clock.toISOString() : '없음'}${clock ? ` (${subscriptionDaysLeft(clock)}일 남음)` : ''}`)
  console.log(`  마지막 청구일 : ${before.patreon_last_charge_date ? before.patreon_last_charge_date.toISOString() : '없음'}`)
  console.log(`  반영할 청구일 : ${chargeDate.toISOString()} (tier=${tier})`)

  if (before.patreon_last_charge_date && chargeDate.getTime() <= before.patreon_last_charge_date.getTime()) {
    console.log('\n⚠ 이미 이 청구(또는 더 최근)를 처리했습니다 — 멱등 게이트에 걸려 아무 일도 일어나지 않습니다.')
  }
  if (DRY) {
    console.log('\n--dry: 실제 반영 없이 종료합니다.')
    return
  }

  const result = await applyPatreonWebhookCharge(userId, chargeDate, tier)
  const after = await prisma.profile.findUnique({
    where: { patreon_user_id: userId },
    select: {
      role: true, subscription_until: true, lite_subscription_until: true,
      patreon_granted_at: true, patreon_last_charge_date: true,
    },
  })
  const afterClock = tier === 'full' ? after?.subscription_until : after?.lite_subscription_until

  console.log('\n── 반영 후 ─────────────────────────────')
  console.log(`  결과          : applied=${result.applied}${result.reason ? ` (reason=${result.reason})` : ''}`)
  console.log(`  role          : ${before.role} → ${after?.role}`)
  console.log(`  ${tier === 'full' ? '프리미엄' : '라이트  '} 만료 : ${clock ? clock.toISOString() : '없음'} → ${afterClock ? afterClock.toISOString() : '없음'}${afterClock ? ` (${subscriptionDaysLeft(afterClock)}일 남음)` : ''}`)
  console.log(`  마지막 청구일 : ${after?.patreon_last_charge_date ? after.patreon_last_charge_date.toISOString() : '없음'}`)
}

main()
  .catch((e) => { console.error('실패:', e instanceof Error ? e.message : String(e)); process.exit(1) })
  .finally(() => { void prisma.$disconnect() })
