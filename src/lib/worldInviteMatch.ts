/**
 * trusted_players JSON 에서 현재 플레이어를 UUID 또는 알려진 이름(계정명·인게임 닉)으로 찾는다.
 * 이름으로 찾은 레거시/낙관적 항목은 UUID를 즉시 채워 다음 조회부터 닉변과 무관하게 매칭한다.
 */
export function matchInvite(
  trustedJson: string | null,
  uuid: string,
  names: readonly string[]
): { matched: boolean; backfilled: string | null } {
  const sameUuid = (left: string, right: string) =>
    !!left && left.replace(/-/g, "").toLowerCase() === right.replace(/-/g, "").toLowerCase();
  let arr: Array<{ uuid?: string; name?: string }>;
  try {
    const parsed = JSON.parse(trustedJson || "[]");
    arr = Array.isArray(parsed) ? parsed : [];
  } catch {
    return { matched: false, backfilled: null };
  }

  const aliases = new Set(names.map((name) => name.trim().toLowerCase()).filter(Boolean));
  for (const member of arr) {
    const memberUuid = member?.uuid || "";
    const memberName = (member?.name || "").trim().toLowerCase();
    if (uuid && memberUuid && sameUuid(memberUuid, uuid)) {
      return { matched: true, backfilled: null };
    }
    if (!memberUuid && memberName && aliases.has(memberName)) {
      if (uuid) {
        member.uuid = uuid;
        return { matched: true, backfilled: JSON.stringify(arr) };
      }
      return { matched: true, backfilled: null };
    }
  }
  return { matched: false, backfilled: null };
}
