import { prisma } from "@/lib/prisma";
import { flushPendingCoins } from "@/lib/economyConfig";

/**
 * 미지급(delivered=false) 코인 주기 정산 스윕 — 접속 훅(role-sync)에만 매달려 있던 정산에 2차 그물을 둔다.
 *
 * 배경: deliverCoins 의 CMI 입금 실패는 예외가 아니라 정상 경로다 — "서버에 아직 한 번도 접속 안 한 유저"는
 * CMI 계정이 없어 입금이 409(unknown player)로 거절되고, 3종 인증 가입 보너스(웹에서 인증 → 첫 접속 전)가
 * 정확히 이 케이스다. 원장은 delivered=false 로 남고 나중에 정산되면 된다.
 * 문제는 그 유일한 재시도 지점인 flushPendingCoins 가 role-sync(접속 시) 한 곳에서만 불렸다는 것이다.
 * 그리고 그 role-sync push 는 플러그인이 접속 순간 LuckPerms 그룹을 못 읽으면 통째로 스킵됐는데(첫 접속
 * 레이스), 하필 같은 유저층에 겹쳐서 — 접속을 해도 정산이 안 돌아 보너스가 영구히 뜬 채 남았다.
 * 플러그인 쪽 트리거는 RoleSyncListener 에서 고쳤고, 이 스윕은 그와 독립적으로 도는 두 번째 그물이다
 * (접속 훅을 한 번 놓쳐도 코인이 유실되지 않게).
 *
 * 안전성:
 *  - 재시도는 원장 행 id 를 멱등키로 쓴다 → 이미 입금된 건이면 플러그인이 재입금 없이 성공만 반환(이중 발행 없음).
 *  - delivered=false 는 구조적으로 '입금 대기 중인 유입'만 뜻한다(스키마 기본값 true, 유출/이체는 항상 true).
 *  - 여전히 미접속이면 다시 실패해 delivered=false 로 남고 다음 사이클에 재시도한다(무해·자연 수렴).
 * 월드 스윕 라우트(/api/world/sweep)에서 주기 호출.
 */

const GRACE_MS = 10 * 60 * 1000; // 방금 생성된 건은 원 지급이 아직 진행 중일 수 있어 건드리지 않는다.
const MAX_USERS = 50; // 한 사이클 정산 유저 상한(유저당 순차 HTTP) — 초과분은 다음 사이클로 밀린다.

export async function sweepPendingCoins(): Promise<{ coinFlushUsers: number; coinFlushSettled: number }> {
  const stale = new Date(Date.now() - GRACE_MS);
  // 밀린 유저 목록 — 가장 오래 밀린 순. 유저 단위로 모아야 flushPendingCoins 를 1회씩만 부른다.
  const groups = await prisma.coinAward.groupBy({
    by: ["minecraft_uuid"],
    where: { delivered: false, minecraft_uuid: { not: null }, created_at: { lt: stale } },
    _min: { created_at: true },
    orderBy: { _min: { created_at: "asc" } },
    take: MAX_USERS,
  });

  const uuids = groups.map((g) => g.minecraft_uuid).filter((u): u is string => !!u);
  if (uuids.length === 0) return { coinFlushUsers: 0, coinFlushSettled: 0 };

  const pendingBefore = await prisma.coinAward.count({
    where: { delivered: false, minecraft_uuid: { in: uuids } },
  });

  for (const uuid of uuids) {
    // flushPendingCoins 는 건별 실패를 스스로 삼키고 delivered=false 로 남긴다(다음 사이클 재시도).
    // 여기서 잡는 건 그 위의 예외(DB/네트워크) — 한 유저가 던져도 나머지 유저는 계속 정산한다.
    await flushPendingCoins(uuid).catch(() => {});
  }

  const pendingAfter = await prisma.coinAward.count({
    where: { delivered: false, minecraft_uuid: { in: uuids } },
  });

  return { coinFlushUsers: uuids.length, coinFlushSettled: Math.max(0, pendingBefore - pendingAfter) };
}
