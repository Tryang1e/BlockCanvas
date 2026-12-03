import { prisma } from "@/lib/prisma";

// 디스코드 ↔ 마인크래프트 채팅 브릿지 공용 헬퍼.
//  - playerHeadUrl: 디스코드 웹훅 아바타(플레이어 머리). UUID 기반이라 닉변과 무관하게 항상 정확.
//  - defangMentions: @everyone/@here 무력화(디스코드 전체 핑 방지).
//  - recordRelayMessage / lookupRelayTarget: 릴레이한 디스코드 메시지 ↔ 플레이어 매핑.
//    디스코드에서 그 메시지에 "답장"하면 discord_message_id 로 player_uuid 를 역추적해 인게임 @멘션으로 배달한다(Phase 4).
//  - reactionLabel / shouldDeliverReaction: 같은 매핑을 "반응(이모지)" 에도 재사용 — 인게임 유저의 채팅 메시지에
//    디스코드에서 반응을 남기면 그 유저에게만 액션바로 알린다(공개 라인 없음). 도배 방지는 여기서 판정한다.

/** 플레이어 머리(헬멧 오버레이 포함) 아바타 URL — 디스코드가 avatar_url 로 직접 fetch. */
export function playerHeadUrl(uuid: string, size = 64): string {
  const nodash = uuid.replace(/-/g, "");
  return `https://minotar.net/helm/${nodash}/${size}.png`;
}

/**
 * @everyone / @here 를 무력화한다(@ 와 키워드 사이에 제로폭 공백 U+200B 삽입) — 릴레이 텍스트가 디스코드 전체 핑을
 * 일으키지 못하게. 인게임→디코 방향의 이중 방어(웹훅 allowed_mentions:{parse:[]} 와 함께). 역할/유저 멘션
 * 구문(<@&id> 등)은 allowed_mentions 로 이미 차단되고 인게임에서 재현 불가라 여기서는 @everyone/@here 만 무력화한다.
 */
export function defangMentions(s: string): string {
  const zwsp = String.fromCharCode(0x200b); // 제로폭 공백(소스에 보이지 않는 문자를 두지 않으려고 코드로 생성)
  return s.replace(/@(everyone|here)/gi, (_m, kw) => "@" + zwsp + kw);
}

/**
 * 마크다운 **위장 링크**(`[보이는텍스트](https://실제주소)`)를 무력화한다 — 인게임 채팅은 누구나 칠 수 있어
 * 그대로 릴레이하면 디스코드에서 클릭 가능한 위장 링크(피싱)로 렌더된다.
 * `](` 사이에 제로폭 공백을 넣어 링크 문법만 깨뜨린다 — 괄호·대괄호 자체는 남으므로 일반 대화체는 그대로 보인다.
 * (URL 자체는 막지 않는다. 디스코드가 평문 URL 을 그대로 보여주므로 목적지가 사용자에게 노출된다.)
 */
export function defangMarkdownLinks(s: string): string {
  const zwsp = String.fromCharCode(0x200b);
  return s.replace(/\]\(/g, "]" + zwsp + "(");
}

/**
 * 자주 쓰는 유니코드 반응 이모지 → 인게임 표기용 한글 이름.
 * ⚠ 마인크래프트 기본 폰트에는 대부분의 이모지 글리프가 없어 이모지 자체는 ▯(두부)로 보일 수 있다.
 *   그래서 이모지 + 이름을 <b>병기</b>한다("👍 좋아요") — 폰트가 없어도 무슨 반응인지 읽을 수 있게.
 *   표에 없는 이모지는 문자만 보낸다(두부로 보일 수 있으나 디스코드에서 확인 가능).
 */
const REACTION_LABELS: Record<string, string> = {
  "👍": "좋아요", "👎": "싫어요", "❤": "하트", "🧡": "하트", "💛": "하트", "💚": "하트", "💙": "하트", "💜": "하트",
  "🔥": "최고", "💯": "백점", "⭐": "별", "🌟": "별", "✨": "반짝", "🚀": "로켓",
  "😂": "웃음", "🤣": "폭소", "😅": "머쓱", "😆": "웃음", "🙂": "미소", "😊": "미소", "😍": "반함", "🥰": "반함",
  "😭": "눈물", "😢": "슬픔", "😮": "놀람", "😱": "경악", "🤯": "충격", "🤔": "생각", "😡": "화남", "😴": "졸림",
  "😎": "멋짐", "🤩": "감탄", "🥳": "축하", "🎉": "축하", "🎊": "축하", "🎂": "생일",
  "👀": "주목", "👏": "박수", "🙌": "만세", "🙏": "부탁", "💪": "화이팅", "🤝": "악수", "🫡": "경례", "🖐": "손인사",
  "✅": "확인", "❌": "거절", "⭕": "동의", "❓": "물음", "❗": "주의", "💤": "자리비움",
  "🧱": "블록", "⛏": "곡괭이", "🏠": "집", "🏗": "건축", "📷": "사진", "💰": "코인",
};

/** 이모지 변이 선택자(U+FE0F)·ZWJ(U+200D) — 표 조회 전에 떼어낸다. 소스에 보이지 않는 문자를 두지 않으려고 이스케이프로 만든다. */
const EMOJI_JOINERS = new RegExp("[\\uFE0F\\u200D]", "g");

/**
 * 디스코드 반응 → 인게임 액션바에 쓸 라벨.
 * 유니코드 이모지면 "문자 + 이름"(표에 있으면), 커스텀 이모지(`<:name:id>`)는 <b>인게임 렌더가 원천 불가</b>하므로
 * 이름만 `:name:` 형태로 보여준다. 둘 다 없으면 "반응".
 */
export function reactionLabel(emojiChar: string | null, emojiName: string | null): string {
  const raw = (emojiChar || "").trim().slice(0, 16);
  if (raw) {
    // 변이 선택자·ZWJ·피부톤은 표 조회에서만 제거한다(표시는 원문 그대로 — "❤️" 가 와도 "❤" 로 조회된다).
    const key = raw.replace(EMOJI_JOINERS, "").replace(/[\u{1F3FB}-\u{1F3FF}]/gu, "");
    const label = REACTION_LABELS[key];
    return label ? `${raw} ${label}` : raw;
  }
  // 커스텀 이모지 이름 — 인게임 채팅에 그대로 나가므로 영숫자/한글/밑줄만 남긴다.
  const name = (emojiName || "").replace(/[^A-Za-z0-9_가-힣]/g, "").slice(0, 24);
  return name ? `:${name}:` : "반응";
}

// ── 반응 알림 도배 방지(인메모리) ─────────────────────────────────────
//  반응은 껐다 켜는 게 공짜라 그대로 흘리면 액션바 폭격이 된다. 두 겹으로 막는다:
//   ① 같은 (메시지, 반응한 사람, 이모지) 조합은 TTL 안에 1회만 — 껐다 켜기 반복이 무의미해진다.
//   ② 대상 1인당 쿨다운 — 여러 사람이 동시에 반응해도 액션바가 밀려 덮이지 않는다.
//  단일 인스턴스 전제(배포 구조상 웹은 1개). 재시작 시 초기화되지만 실시간 알림이라 무해하다.
const REACTION_DEDUPE_TTL_MS = 10 * 60 * 1000;
const REACTION_TARGET_COOLDOWN_MS = 3000;
const reactionSeen = new Map<string, number>();
const reactionCooldown = new Map<string, number>();

function pruneReactionState(now: number): void {
  if (reactionSeen.size > 200) {
    for (const [k, t] of reactionSeen) if (now - t > REACTION_DEDUPE_TTL_MS) reactionSeen.delete(k);
  }
  if (reactionCooldown.size > 200) {
    for (const [k, t] of reactionCooldown) if (now - t > REACTION_TARGET_COOLDOWN_MS) reactionCooldown.delete(k);
  }
}

/**
 * 이 반응을 인게임에 알릴지 판정하고, 통과하면 곧바로 소비 기록을 남긴다(호출 1회 = 알림 1회).
 * 반환 reason: `duplicate`(같은 반응 재발화) / `cooldown`(대상 쿨다운 중).
 */
export function shouldDeliverReaction(
  messageId: string,
  reactorId: string,
  emojiKey: string,
  targetUuid: string
): { ok: boolean; reason?: "duplicate" | "cooldown" } {
  const now = Date.now();
  pruneReactionState(now);

  const cd = reactionCooldown.get(targetUuid);
  if (cd !== undefined && now - cd < REACTION_TARGET_COOLDOWN_MS) return { ok: false, reason: "cooldown" };

  const key = `${messageId}|${reactorId}|${emojiKey}`;
  const seen = reactionSeen.get(key);
  if (seen !== undefined && now - seen < REACTION_DEDUPE_TTL_MS) return { ok: false, reason: "duplicate" };

  reactionSeen.set(key, now);
  reactionCooldown.set(targetUuid, now);
  return { ok: true };
}

/** 릴레이 메시지 ↔ 플레이어 매핑 저장(답장 역추적용). best-effort — 실패해도 릴레이 자체는 성공 처리. */
export async function recordRelayMessage(
  discordMessageId: string,
  playerUuid: string,
  playerName: string | null
): Promise<void> {
  try {
    await prisma.chatRelayMessage.create({
      data: { discord_message_id: discordMessageId, player_uuid: playerUuid, player_name: playerName },
    });
  } catch {
    /* 매핑 저장 실패 → 그 메시지 답장은 일반 릴레이로 폴백(무해). 릴레이 자체는 이미 성공. */
  }
}

/** 디스코드 메시지 id → 그 메시지가 대변하는 플레이어. 없거나 조회 실패면 null. */
export async function lookupRelayTarget(
  discordMessageId: string
): Promise<{ uuid: string; name: string | null } | null> {
  try {
    const row = await prisma.chatRelayMessage.findUnique({ where: { discord_message_id: discordMessageId } });
    if (!row) return null;
    return { uuid: row.player_uuid, name: row.player_name };
  } catch {
    return null;
  }
}
