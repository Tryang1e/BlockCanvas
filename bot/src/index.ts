import "dotenv/config";
import {
  Client,
  GatewayIntentBits,
  EmbedBuilder,
  AttachmentBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  Events,
  MessageFlags,
  AuditLogEvent,
  Partials,
  ChannelType,
  type ChatInputCommandInteraction,
  type ButtonInteraction,
  type MessageReaction,
  type PartialMessageReaction,
  type Message,
  type User,
  type PartialUser,
  type AnyThreadChannel,
} from "discord.js";
import crypto from "node:crypto";

const TOKEN = process.env.DISCORD_BOT_TOKEN ?? "";
const WEB_API_URL = (process.env.WEB_API_URL ?? "http://localhost:3000").replace(/\/$/, "");
const GUILD_ID = process.env.DISCORD_GUILD_ID ?? ""; // 멤버 이탈/재가입 감지 대상 길드(설정 시 그 길드만 처리)
const BRIDGE_CHANNEL_ID = process.env.BRIDGE_CHANNEL_ID ?? ""; // 채팅 브릿지 채널(이 채널 메시지만 인게임으로 릴레이)
const DEFAULT_SECRET = "blockcanvas-discord-secret";
const SECRET = process.env.DISCORD_API_SECRET ?? DEFAULT_SECRET;

if (!TOKEN) {
  console.error("DISCORD_BOT_TOKEN 이 설정되지 않았습니다. bot/.env 를 확인하세요.");
  process.exit(1);
}

// 기본(공개) 시크릿/너무 짧은 키로는 웹이 위조를 막을 수 없다 — 봇도 fail-closed 로 기동을 거부한다
// (웹 lib/discordApiSecret.ts 와 동일 규약). 개발(NODE_ENV!=='production')에서는 경고만.
if (SECRET === DEFAULT_SECRET || SECRET.length < 16) {
  if (process.env.NODE_ENV === "production") {
    console.error(
      "DISCORD_API_SECRET 이 미설정/기본값/너무 짧습니다 — 운영에서는 강력한 무작위 키(>=16자)가 필수입니다(웹 DISCORD_API_SECRET 과 동일값). bot/.env 를 확인하세요."
    );
    process.exit(1);
  }
  console.warn("[bot] DISCORD_API_SECRET 이 기본값/미설정/짧음입니다 — 개발 전용. 운영에선 강력한 무작위 키(>=16자) 필수.");
}

/** 웹 인바운드 API 와 동일한 HMAC 서명: HMAC-SHA256(`${timestamp}.${body}`). */
function sign(timestamp: string, body: string): string {
  return crypto.createHmac("sha256", SECRET).update(`${timestamp}.${body}`).digest("hex");
}

interface WebResponse {
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  data: any;
}

// 웹/터널이 응답을 멈춰도 봇이 무한 대기(요청 적체)하지 않도록 하는 응답 상한.
const WEB_TIMEOUT_MS = 15000;
// 연결 자체가 성립하지 않은 = 요청이 웹에 **전달되지 않은 것이 확실한** 오류 코드.
//   웹 재시작/빌드 중이면 포트가 닫혀 ECONNREFUSED 가 난다. 전달되지 않았으므로 재시도해도
//   코인 이중지급·채팅 이중 릴레이 같은 부작용이 없다.
const RETRIABLE_CONNECT_CODES = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"]);
const RETRY_DELAYS_MS = [500, 2000, 5000];

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * fetch 실패에서 네트워크 오류 코드를 추출한다.
 * undici 는 `TypeError: fetch failed` 로 감싸고 실제 원인은 cause 에 있다. 게다가 localhost 처럼
 * 주소가 여럿(::1, 127.0.0.1)이면 cause 가 AggregateError(errors[]) 라 한 겹 더 들어가야 한다.
 */
function networkErrorCode(err: unknown): string | null {
  const seen = new Set<unknown>();
  const walk = (e: unknown): string | null => {
    if (!e || typeof e !== "object" || seen.has(e)) return null;
    seen.add(e);
    const o = e as { code?: unknown; name?: unknown; cause?: unknown; errors?: unknown };
    if (typeof o.code === "string") return o.code;
    if (o.name === "TimeoutError") return "ETIMEDOUT"; // AbortSignal.timeout → DOMException
    if (Array.isArray(o.errors)) {
      for (const sub of o.errors) {
        const c = walk(sub);
        if (c) return c;
      }
    }
    return walk(o.cause);
  };
  return walk(err);
}

/**
 * 서명 헤더를 붙여 웹에 POST. 연결 실패(웹 재시작 등)면 짧은 백오프로 재시도한다.
 * ⚠ 서명은 시도마다 새로 만든다 — 웹은 '이미 처리한 서명'을 리플레이로 보고 401 하므로(lib/minecraft.ts)
 *   같은 서명을 재사용하면 재시도가 조용히 거부된다.
 */
async function signedPost(path: string, body: string): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const timestamp = Math.floor(Date.now() / 1000).toString();
    try {
      return await fetch(`${WEB_API_URL}${path}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Timestamp": timestamp,
          "X-Signature": sign(timestamp, body),
        },
        body,
        signal: AbortSignal.timeout(WEB_TIMEOUT_MS),
      });
    } catch (e) {
      // 연결 불가만 재시도한다. 타임아웃/연결 끊김은 웹이 이미 처리했을 수 있어(중복 위험) 그대로 던진다.
      const code = networkErrorCode(e);
      if (attempt >= RETRY_DELAYS_MS.length || !code || !RETRIABLE_CONNECT_CODES.has(code)) throw e;
      await sleep(RETRY_DELAYS_MS[attempt]);
    }
  }
}

/**
 * 웹 호출 실패 로그. 연결 불가(웹 재시작 등)는 undici 스택 대신 한 줄로 요약한다 —
 * 반응 8개가 8줄이 아니라 80줄 스택으로 쏟아지면 진짜 오류가 묻힌다.
 */
function logWebError(label: string, e: unknown) {
  const code = networkErrorCode(e);
  if (code && RETRIABLE_CONNECT_CODES.has(code)) {
    console.warn(`${label}: 웹(${WEB_API_URL})에 연결할 수 없습니다(${code}) — 웹 서버가 실행 중인지, WEB_API_URL 이 맞는지 확인하세요.`);
    return;
  }
  if (code === "ETIMEDOUT" || code === "UND_ERR_HEADERS_TIMEOUT" || code === "UND_ERR_CONNECT_TIMEOUT") {
    console.warn(`${label}: 웹(${WEB_API_URL}) 응답이 ${WEB_TIMEOUT_MS}ms 안에 오지 않았습니다(${code}).`);
    return;
  }
  console.error(`${label}:`, e);
}

async function postToWeb(path: string, payload: unknown): Promise<WebResponse> {
  const res = await signedPost(path, JSON.stringify(payload));
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    /* 비 JSON 응답 */
  }
  return { status: res.status, data };
}

type ImageResult =
  | { ok: true; buffer: Buffer; headers: Headers }
  | { ok: false; status: number; message?: string };

/** 이미지(PNG) 응답 전용 — 서명 POST 후 image/* 면 버퍼, 아니면 JSON 에러(message/error)를 돌려준다. */
async function postToWebImage(path: string, payload: unknown): Promise<ImageResult> {
  // 타임아웃·연결 재시도는 signedPost 공통. abort 는 상위 catch 가 처리.
  const res = await signedPost(path, JSON.stringify(payload));
  const contentType = res.headers.get("content-type") ?? "";
  if (res.ok && contentType.includes("image/")) {
    // 헤더도 넘긴다 — /일퀘 카드가 "받을 게 남았는지"를 X-Quest-* 헤더로 실어 보낸다(본문은 PNG 라 자리가 없다).
    return { ok: true, buffer: Buffer.from(await res.arrayBuffer()), headers: res.headers };
  }
  let message: string | undefined;
  try {
    const j = (await res.json()) as { message?: string; error?: string } | null;
    message = j?.message ?? j?.error;
  } catch {
    /* 비 JSON 응답 */
  }
  return { ok: false, status: res.status, message };
}

// Discord 역할 ID → 웹 role 매핑(.env 에서 지정, 미설정 항목은 무시).
// 우선순위: 배열 앞쪽(official)이 높음 — 멤버가 여러 역할을 가지면 가장 높은 것을 적용.
// ⚠️ admin 은 의도적으로 제외(웹 관리자 권한은 어드민 패널에서만 — 권한 상승 차단).
const ROLE_MAP: { roleId: string; web: string }[] = [
  { roleId: process.env.DISCORD_ROLE_OFFICIAL ?? "", web: "official" },
  { roleId: process.env.DISCORD_ROLE_CREATOR ?? "", web: "creator" },
].filter((r) => r.roleId);

/** 멤버의 현재 역할 집합에서 가장 높은 웹 role 을 도출(매칭 없으면 'user'). */
function resolveWebRole(roleIds: Set<string>): string {
  for (const { roleId, web } of ROLE_MAP) {
    if (roleIds.has(roleId)) return web;
  }
  return "user";
}

const client = new Client({
  // GuildMembers 는 **PRIVILEGED** intent — 개발자 포털에서 활성화해야 한다. 멤버 이탈/재가입
  //   (GuildMemberRemove/Add)을 실시간 감지해 건축 권한을 자동 회수/복구하는 데 필요하다.
  // GuildModeration 은 비-privileged. 역할 변경은 감사 로그 이벤트로 감지한다(봇에 "감사 로그 보기" 권한 필요).
  // GuildMessageReactions: 갤러리 포럼 글 👍 반응 카운트용(비-privileged).
  // Partials: 캐시되지 않은 포럼 시작 메시지/반응에도 이벤트가 전달되도록.
  // GuildMessages: 브릿지 채널 메시지 수신(디코→인게임 릴레이). MessageContent 는 **PRIVILEGED** —
  //   개발자 포털에서 활성화해야 답장/메시지 '내용'을 읽을 수 있다(미활성 시 content 가 항상 빈 문자열).
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildModeration,
    GatewayIntentBits.GuildMessageReactions,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ],
  partials: [Partials.Message, Partials.Channel, Partials.Reaction, Partials.User],
});

client.once(Events.ClientReady, (c) => {
  console.log(`BlockCanvas 봇 준비 완료: ${c.user.tag}`);
  if (ROLE_MAP.length === 0) {
    console.warn("DISCORD_ROLE_* 매핑이 비어 역할 자동 동기화가 비활성화됩니다. bot/.env 를 확인하세요.");
  }
});

// 3중 역할 동기화 1티어: **감사 로그**로 역할 변경(MEMBER_ROLE_UPDATE)을 감지 →
// 대상 멤버를 단건 REST 조회해 현재 역할을 도출 → 웹에 알림(웹이 다시 마크 서버로 전파).
// privileged 인텐트 불필요. 봇은 미연동 계정이면 웹에서 조용히 no-op.
client.on(Events.GuildAuditLogEntryCreate, async (entry, guild) => {
  if (ROLE_MAP.length === 0) return;
  if (entry.action !== AuditLogEvent.MemberRoleUpdate) return;
  const targetId = entry.targetId;
  if (!targetId) return;

  try {
    // 단건 멤버 조회는 REST 라 privileged(GuildMembers) 인텐트가 필요 없다(전체 fetch 와 다름).
    const member = await guild.members.fetch(targetId);
    const role = resolveWebRole(new Set(member.roles.cache.keys()));
    const { status } = await postToWeb("/api/discord/role", { discord_id: targetId, role });
    if (status === 200) {
      console.log(`역할 동기화: ${member.user.tag} → ${role}`);
    } else {
      console.warn(`역할 동기화 실패(${status}): ${targetId} → ${role}`);
    }
  } catch (e) {
    logWebError("역할 동기화 오류", e);
  }
});

// 길드 멤버 이탈/재가입 → 웹에 통지해 인게임 건축권한(builder) + 웹 건축 대시보드 접근을 자동 회수/복구.
//   - GuildMemberRemove: 자발적 이탈·추방(kick)·차단(ban) 모두 공통 발화 → in_guild=false(강등).
//   - GuildMemberAdd: 재가입 → in_guild=true(3종 인증 충족 시 자동 복구).
//   둘 다 PRIVILEGED GuildMembers 인텐트가 있어야 전달된다. 웹은 미연동 계정이면 조용히 no-op.
//   봇 오프라인 중 놓친 이탈은 웹의 정기 재조정 스윕(discordGuildSweep)이 최종 정리한다.
async function reportGuildMembership(userId: string, guildId: string, inGuild: boolean) {
  if (GUILD_ID && guildId !== GUILD_ID) return; // 대상 길드만(멀티 길드 봇 보호)
  try {
    const { status } = await postToWeb("/api/discord/membership", { discord_id: userId, in_guild: inGuild });
    if (status === 200) {
      console.log(`멤버십 동기화: ${userId} in_guild=${inGuild}`);
    } else {
      console.warn(`멤버십 동기화 실패(${status}): ${userId} in_guild=${inGuild}`);
    }
  } catch (e) {
    logWebError("멤버십 동기화 오류", e);
  }
}
client.on(Events.GuildMemberRemove, (member) => {
  void reportGuildMembership(member.id, member.guild.id, false);
});
client.on(Events.GuildMemberAdd, (member) => {
  void reportGuildMembership(member.id, member.guild.id, true);
});

// 갤러리 포럼 글의 👍 반응 → 웹에 전달. 👍(:thumbsup:)만 인식, 봇 자기 반응 무시.
// 카운트/보상/게이트(웹 회원·작성자 제외·고유 원장)는 웹(/api/gallery/reaction)에서 처리한다.
async function handleGalleryReaction(
  reaction: MessageReaction | PartialMessageReaction,
  user: User | PartialUser,
  added: boolean,
) {
  try {
    if (user.bot) return;
    if (reaction.partial) {
      try {
        await reaction.fetch();
      } catch {
        return; // 삭제된 메시지 등
      }
    }
    if (reaction.emoji.name !== "👍") return; // :thumbsup: 만 인식
    const messageId = reaction.message.id;
    if (!messageId) return;
    // 일반 포럼 게시물 반응 보상(전시관 등)용: 글 작성자 + 채널/부모 포럼 채널 id 도 함께 전송(best-effort).
    // (블루프린트 갤러리 반응은 message_id 만으로도 동작하므로 여기 실패해도 무방)
    let messageAuthorId: string | null = null;
    let channelId: string | null = reaction.message.channelId ?? null;
    let parentId: string | null = null;
    try {
      const m = reaction.message.partial ? await reaction.message.fetch() : reaction.message;
      messageAuthorId = m.author?.id ?? null;
      channelId = m.channelId ?? channelId;
      const ch = m.channel ?? (channelId ? await client.channels.fetch(channelId).catch(() => null) : null);
      parentId = (ch as { parentId?: string | null } | null)?.parentId ?? null;
    } catch {
      /* best-effort */
    }
    await postToWeb("/api/gallery/reaction", { message_id: messageId, user_id: user.id, added, message_author_id: messageAuthorId, channel_id: channelId, parent_id: parentId });
  } catch (e) {
    logWebError("갤러리 반응 동기화 오류", e);
  }
}
// 브릿지 채널의 반응 → 그 메시지를 대변하는 인게임 유저에게 액션바 알림(웹이 대상을 역추적한다).
//   - 봇은 전달만 한다: 대상 판정(ChatRelayMessage)·도배 방지·차단/알림토글은 웹·플러그인 몫.
//   - 커스텀 이모지(<:name:id>)는 인게임에서 렌더가 불가능하므로 문자 대신 이름만 보낸다(웹이 `:name:` 으로 표기).
async function handleBridgeReaction(
  reaction: MessageReaction | PartialMessageReaction,
  user: User | PartialUser,
) {
  try {
    if (user.bot) return; // 봇 자기 반응(오프라인 💤 표시 등) 무시
    if (reaction.partial) {
      try {
        await reaction.fetch();
      } catch {
        return; // 삭제된 메시지 등
      }
    }
    const emoji = reaction.emoji;
    const custom = !!emoji.id;
    // 반응한 사람의 표시명(서버 별명 우선) — best-effort, 실패하면 계정명.
    let username = user.username ?? "디스코드";
    try {
      const guild = reaction.message.guild;
      if (guild) {
        username = (guild.members.cache.get(user.id) ?? (await guild.members.fetch(user.id))).displayName;
      } else if (user.partial) {
        username = (await user.fetch()).username;
      }
    } catch {
      /* 표시명 조회 실패 — 계정명 폴백 */
    }

    const { status } = await postToWeb("/api/discord/chat-reaction", {
      message_id: reaction.message.id,
      user_id: user.id,
      username,
      emoji_char: custom ? "" : (emoji.name ?? ""), // 유니코드 이모지는 name 이 문자 그 자체
      emoji_name: custom ? (emoji.name ?? "") : "",
      emoji_key: emoji.id ?? emoji.name ?? "", // 도배 방지 판정용 이모지 신원
    });
    // 404 = 웹에 이 라우트가 아직 없음(재빌드 전). 조용한 무동작으로 삼키지 않고 남긴다.
    if (status !== 200) console.warn(`반응 브릿지: 웹이 ${status} 로 응답했습니다(무시).`);
  } catch (e) {
    logWebError("반응 브릿지 오류", e);
  }
}

// 반응 이벤트 분기 — 브릿지 채널이면 채팅 반응 알림, 그 외(포럼/갤러리)는 기존 반응 보상.
//  채널로 상호배타라 같은 반응이 두 라우트로 중복 전송되지 않는다.
client.on(Events.MessageReactionAdd, (reaction, user) => {
  if (BRIDGE_CHANNEL_ID && reaction.message.channelId === BRIDGE_CHANNEL_ID) {
    void handleBridgeReaction(reaction, user);
    return;
  }
  void handleGalleryReaction(reaction, user, true);
});
client.on(Events.MessageReactionRemove, (reaction, user) => {
  // 브릿지 채널의 반응 제거는 무시 — 이미 보낸 액션바를 되돌릴 방법이 없고, 껐다 켜기 도배의 여지를 남기지 않는다.
  if (BRIDGE_CHANNEL_ID && reaction.message.channelId === BRIDGE_CHANNEL_ID) return;
  void handleGalleryReaction(reaction, user, false);
});

// 포럼 게시(포스트 작성) 보상: 네이티브 포럼(전시관·자료공간)에 새 글이 올라오면 웹에 전달.
//   - 포럼/미디어 채널의 스레드만(일반 텍스트 채널 스레드는 제외). allowlist·인증 작성자·지급/파밍상한은 웹이 판정.
//   - 작성자 = 스레드 소유자(ownerId). 웹훅으로 만들어진 스레드(블루프린트 크로스포스트)는 소유자가 연동계정이 아니고
//     블루프린트 포럼은 웹 allowlist 에도 없어 이중 지급되지 않는다(블루프린트 게시 보상은 createBlueprintPost 담당).
//   - newlyCreated=false(봇 재시작 시 캐시 적재분)는 무시해 과거 글 소급 지급을 막는다.
async function handleForumThreadCreate(thread: AnyThreadChannel, newlyCreated: boolean) {
  try {
    if (!newlyCreated) return;
    const parent = thread.parent;
    // 부모 타입을 알 수 있으면 포럼/미디어만 통과(그 외 스레드는 무시). 미캐시(null)면 웹 allowlist 로 최종 판정.
    if (parent && parent.type !== ChannelType.GuildForum && parent.type !== ChannelType.GuildMedia) return;

    let authorId: string | null = thread.ownerId ?? null;
    if (!authorId) {
      const starter = await thread.fetchStarterMessage().catch(() => null);
      authorId = starter?.author?.id ?? null;
    }
    if (!authorId) return;

    await postToWeb("/api/discord/forum-post", {
      message_id: thread.id, // 포럼 스레드는 스레드 id == 시작 메시지 id
      parent_id: thread.parentId,
      author_id: authorId,
      title: thread.name ?? null,
    });
  } catch (e) {
    logWebError("포럼 게시 동기화 오류", e);
  }
}
client.on(Events.ThreadCreate, (thread, newlyCreated) => {
  void handleForumThreadCreate(thread, newlyCreated);
});

// 채팅 브릿지: 브릿지 채널의 디스코드 메시지 → 인게임으로 릴레이(+ 답장 가로채기).
//   - 봇/웹훅 메시지·시스템 메시지·다른 채널은 무시(에코 루프 방지: 우리가 올린 인게임 릴레이 웹훅이 되돌아오지 않게).
//   - 답장(message.reference)이면 그 원본 id 를 함께 보낸다 → 웹이 "인게임 유저의 메시지 답장"이면 @멘션으로 라우팅.
//   ⚠ msg.content 를 읽으려면 MessageContent(privileged) 인텐트가 켜져 있어야 한다(없으면 항상 빈 문자열).
/** 첨부가 이미지인지 — content-type(image/*) 우선, 없으면 파일 확장자로 판정. */
function isImageAttachment(a: { contentType?: string | null; name?: string | null }): boolean {
  if (a.contentType && a.contentType.startsWith("image/")) return true;
  const name = (a.name ?? "").toLowerCase();
  return /\.(png|jpe?g|gif|webp|bmp|avif)$/.test(name);
}

async function handleBridgeMessage(msg: Message) {
  try {
    if (!BRIDGE_CHANNEL_ID || msg.channelId !== BRIDGE_CHANNEL_ID) return;
    if (msg.author.bot || msg.webhookId || msg.system) return; // 봇/웹훅(우리 릴레이)/시스템 메시지 무시
    // cleanContent: 역할/유저/채널 멘션(<@&id>·<@id>·<#id>)을 읽는 이름(@역할명·@유저명·#채널)으로 치환 →
    //   인게임엔 지저분한 원시 id 대신 텍스트로 릴레이되고, 인게임에는 어차피 핑 대상이 없어 아무도 안 불린다.
    const content = (msg.cleanContent ?? "").trim();
    // 서버공간(브릿지 채널)에 올라온 이미지 첨부 URL — 인게임엔 "[이미지 업로드]" 클릭 링크로 릴레이한다.
    const imageUrls = [...msg.attachments.values()].filter(isImageAttachment).map((a) => a.url);
    if (!content && imageUrls.length === 0) return; // 릴레이할 텍스트도 이미지도 없음(다른 첨부만/인텐트 미활성 등)

    const username = msg.member?.displayName ?? msg.author.username;
    const replyToMessageId = msg.reference?.messageId ?? null;
    // 디코↔디코 답장을 인게임에 "→ @원본작성자" 로 노출하기 위해 답장 원본 메시지의 작성자 표시명을 얻는다(best-effort).
    //  (인게임 유저의 릴레이 메시지 답장이면 웹이 @멘션으로 라우팅하고 이 이름은 무시한다.)
    let replyToName: string | null = null;
    if (replyToMessageId) {
      try {
        const ref = await msg.fetchReference();
        replyToName = ref.member?.displayName ?? ref.author?.username ?? null;
      } catch {
        /* 원본이 삭제됐거나 조회 실패 — 답장 맥락 없이 일반 릴레이로 폴백 */
      }
    }

    const { status, data } = await postToWeb("/api/discord/chat-relay", {
      discord_id: msg.author.id,
      username,
      content,
      reply_to_message_id: replyToMessageId,
      reply_to_name: replyToName,
      image_urls: imageUrls,
      // 항상 고유(스노플레이크) — 같은 유저가 같은 초에 똑같은 말을 두 번 보내면 서명이 같아져
      //  웹의 리플레이 방지가 두 번째를 조용히 버린다. 메시지 id 를 넣어 본문을 항상 유일하게 만든다.
      message_id: msg.id,
    });
    // 답장 대상이 접속 중이 아니면(정책: 버리고 디코에 표시) 원본 답장에 💤 표시.
    if (status === 200 && data?.offline === true) {
      await msg.react("💤").catch(() => {});
    }
  } catch (e) {
    logWebError("채팅 브릿지 오류", e);
  }
}
client.on(Events.MessageCreate, (msg) => {
  void handleBridgeMessage(msg);
});

client.on(Events.InteractionCreate, async (interaction) => {
  // 일퀘 카드의 '보상 받기' 버튼. custom_id 는 신뢰하지 않는다 — 수령 대상은 언제나
  // interaction.user.id(디스코드가 보증하는 클릭한 본인)라, 남의 버튼을 눌러도 자기 것만 받는다.
  if (interaction.isButton() && interaction.customId.startsWith(QUEST_REROLL_PREFIX)) {
    try {
      const slot = Number(interaction.customId.slice(QUEST_REROLL_PREFIX.length));
      await handleQuestClaim(interaction, Number.isInteger(slot) ? slot : 0);
    } catch (e) {
      logWebError("일퀘 다시뽑기 오류", e);
    }
    return;
  }
  if (interaction.isButton() && interaction.customId === QUEST_CLAIM_ID) {
    try {
      await handleQuestClaim(interaction);
    } catch (err) {
      logWebError("일퀘 수령 오류", err);
      await interaction.followUp({ content: "처리 중 오류가 발생했습니다.", flags: MessageFlags.Ephemeral }).catch(() => {});
    }
    return;
  }
  if (!interaction.isChatInputCommand()) return;
  try {
    switch (interaction.commandName) {
      case "홍보":
        await handlePromote(interaction, "홍보");
        break;
      case "판매":
        await handlePromote(interaction, "판매");
        break;
      case "내정보":
        await handleMyInfo(interaction);
        break;
      case "일퀘":
      case "quest":
      case "daily":
        await handleDailyQuest(interaction);
        break;
      case "자랑":
        await handleBrag(interaction);
        break;
    }
  } catch (err) {
    logWebError("명령 처리 오류", err);
    const msg = "처리 중 오류가 발생했습니다. 잠시 후 다시 시도해주세요.";
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply(msg).catch(() => {});
    } else {
      await interaction.reply({ content: msg, flags: MessageFlags.Ephemeral }).catch(() => {});
    }
  }
});

async function handlePromote(interaction: ChatInputCommandInteraction, kind: "홍보" | "판매") {
  const plotId = interaction.options.getString("플롯", true).trim();
  await interaction.deferReply();

  const { status, data } = await postToWeb("/api/discord/plot", {
    discord_id: interaction.user.id,
    plot_id: plotId,
  });

  if (status !== 200 || !data?.plot) {
    const msg =
      status === 404
        ? data?.error ?? "플롯 또는 연동 정보를 찾을 수 없습니다."
        : status === 403
        ? "본인이 소유한 플롯만 홍보/판매할 수 있습니다."
        : `요청에 실패했습니다. (오류 코드: ${status})`;
    await interaction.editReply({ content: `❌ ${msg}` });
    return;
  }

  const p = data.plot;
  const title = kind === "판매" ? `🏷️ 플롯 판매 — ${p.alias || p.id}` : `📢 플롯 홍보 — ${p.alias || p.id}`;
  const embed = new EmbedBuilder()
    .setTitle(title)
    .setColor(kind === "판매" ? 0xf59e0b : 0x6366f1)
    .addFields(
      { name: "소유자", value: String(p.ownerName ?? p.creatorName ?? "-"), inline: true },
      { name: "월드", value: String(p.world ?? "-"), inline: true },
      { name: "플롯 ID", value: `\`${p.id}\``, inline: true },
      { name: "멤버", value: `초대 ${p.trustedCount ?? 0} · 임시 ${p.memberCount ?? 0}`, inline: true },
    )
    .setFooter({ text: `요청자: ${interaction.user.username}` })
    .setTimestamp();

  if (p.x !== null && p.x !== undefined && p.z !== null && p.z !== undefined) {
    embed.addFields({ name: "좌표", value: `${p.x}, ${p.z}`, inline: true });
  }
  if (p.mapUrl) {
    embed.addFields({ name: "라이브 지도", value: `[Dynmap 에서 보기](${p.mapUrl})` });
  }

  await interaction.editReply({ embeds: [embed] });
}

// /내정보 — 본인의 통합 프로필 카드(플롯·월드·코인·클라우드)를 이미지로 표시.
// 코인·클라우드 용량은 민감할 수 있어 ephemeral(본인만 보임)로 응답한다.
//   ※ 채널에 공개(MEE6식 자랑)하려면 아래 deferReply 의 flags 를 제거하면 된다.
async function handleMyInfo(interaction: ChatInputCommandInteraction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const result = await postToWebImage("/api/discord/info-card", {
    discord_id: interaction.user.id,
  });

  if (!result.ok) {
    const msg =
      result.status === 404
        ? result.message ?? "계정 연동이 필요합니다. 웹 대시보드에서 먼저 연동해주세요."
        : `카드를 불러오지 못했습니다. 잠시 후 다시 시도해주세요. (오류 코드: ${result.status})`;
    await interaction.editReply({ content: `❌ ${msg}` });
    return;
  }

  const file = new AttachmentBuilder(result.buffer, { name: "info-card.png" });
  await interaction.editReply({ files: [file] });
}

// /자랑 — 연속 출석·누적 건축 기록 카드를 <b>채널에 공개로</b> 올린다.
//   /내정보 와 정반대다: 저건 점검용이라 ephemeral, 이건 자랑이 목적이라 공개가 기본.
//   본인이 직접 명령을 쳐야 생성되므로 공개는 사용자의 선택이고, 카드에는 계정 정보가 아니라 성과만 담는다.
async function handleBrag(interaction: ChatInputCommandInteraction) {
  await interaction.deferReply();

  const result = await postToWebImage("/api/discord/brag-card", {
    discord_id: interaction.user.id,
  });

  if (!result.ok) {
    // 실패 안내는 본인만 보면 된다 — 공개 채널에 "연동 안 됨"이 남을 이유가 없다.
    const msg =
      result.status === 404
        ? result.message ?? "계정 연동이 필요합니다. 웹 대시보드에서 먼저 연동해주세요."
        : `카드를 불러오지 못했습니다. 잠시 후 다시 시도해주세요. (오류 코드: ${result.status})`;
    await interaction.deleteReply().catch(() => {});
    await interaction.followUp({ content: `❌ ${msg}`, flags: MessageFlags.Ephemeral }).catch(() => {});
    return;
  }

  const file = new AttachmentBuilder(result.buffer, { name: "brag-card.png" });
  await interaction.editReply({ files: [file] });
}

// /일퀘 · /quest · /daily — 오늘 퀘스트를 카드(PNG)로 보여준다. 완료 보상은 웹에서 자동 수령한다.
// 자동 수령 후에도 받을 게 남아 있으면 수령 재시도 버튼을 단다.
//   ⚠ 전부 ephemeral(본인만 보임) — 진행도는 개인 기록이고, 자랑은 /자랑 이 따로 맡는다.
const QUEST_CLAIM_ID = "quest_claim";
const QUEST_REROLL_PREFIX = "quest_reroll:"; // 뒤에 슬롯 번호. ⚠ 여기 담긴 건 '어느 칸'뿐 — 대상은 웹이 서명된 본인으로 정한다.

/**
 * 카드 + (필요 시) 수령 재시도·다시뽑기 버튼을 만든다.
 * claim=true 면 웹이 먼저 수령을, reroll=슬롯이면 먼저 다시 뽑기를 끝내고 갱신된 카드를 준다(왕복 1회).
 */
async function questCardPayload(discordId: string, claim: boolean, reroll?: number) {
  const result = await postToWebImage("/api/discord/quest-card", {
    discord_id: discordId,
    claim,
    ...(typeof reroll === "number" ? { reroll } : {}),
  });
  if (!result.ok) {
    const msg =
      result.status === 404
        ? result.message ?? "계정 연동이 필요합니다. 웹 대시보드에서 먼저 연동해주세요."
        : `퀘스트를 불러오지 못했습니다. 잠시 후 다시 시도해주세요. (오류 코드: ${result.status})`;
    return { ok: false as const, msg };
  }
  const claimable = Number(result.headers.get("X-Quest-Claimable") ?? "0") || 0;
  let claimed = "";
  try {
    claimed = decodeURIComponent(result.headers.get("X-Quest-Claimed") ?? "");
  } catch {
    /* 헤더 디코딩 실패는 무시 */
  }
  const file = new AttachmentBuilder(result.buffer, { name: "quest-card.png" });

  // "가격,남은횟수,슬롯|슬롯" — 아직 못 깬 칸에만 다시뽑기 버튼을 단다.
  const [rrCoinRaw, rrLeftRaw, rrSlotsRaw] = (result.headers.get("X-Quest-Reroll") ?? "0,0,").split(",");
  const rrCoin = Number(rrCoinRaw) || 0;
  const rrLeft = Number(rrLeftRaw) || 0;
  const rrSlots = (rrSlotsRaw ?? "").split("|").filter((x) => x !== "").map(Number);

  const buttons: ButtonBuilder[] = [];
  if (claimable > 0) {
    buttons.push(
      new ButtonBuilder().setCustomId(QUEST_CLAIM_ID).setLabel(`${claimable.toLocaleString()} 코인 수령 재시도`).setStyle(ButtonStyle.Success),
    );
  }
  if (rrCoin > 0 && rrLeft > 0) {
    // ⚠ 한 줄에 버튼 5개가 상한 — 수령 1 + 다시뽑기 3 이면 딱 맞는다.
    for (const slot of rrSlots.slice(0, 4 - buttons.length)) {
      buttons.push(
        new ButtonBuilder()
          .setCustomId(`${QUEST_REROLL_PREFIX}${slot}`)
          .setLabel(`${slot + 1}번 다시 (${rrCoin.toLocaleString()})`)
          .setStyle(ButtonStyle.Secondary),
      );
    }
  }
  const components = buttons.length ? [new ActionRowBuilder<ButtonBuilder>().addComponents(...buttons)] : [];
  return { ok: true as const, file, components, claimed, claimable };
}

async function handleDailyQuest(interaction: ChatInputCommandInteraction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const p = await questCardPayload(interaction.user.id, false);
  if (!p.ok) {
    await interaction.editReply({ content: `❌ ${p.msg}` });
    return;
  }
  await interaction.editReply({ files: [p.file], components: p.components });
}

/** '수령 재시도' / 'N번 다시' 클릭 — 웹이 처리까지 끝낸 카드를 받아 같은 메시지를 갈아끼운다. */
async function handleQuestClaim(interaction: ButtonInteraction, reroll?: number) {
  await interaction.deferUpdate();
  const p = await questCardPayload(interaction.user.id, reroll === undefined, reroll);
  if (!p.ok) {
    await interaction.followUp({ content: `❌ ${p.msg}`, flags: MessageFlags.Ephemeral });
    return;
  }
  // ⚠ attachments: [] 를 함께 보내야 이전 카드 이미지가 남지 않는다(새 파일이 덧붙기만 한다).
  await interaction.editReply({ files: [p.file], components: p.components, attachments: [] });
  if (p.claimed) await interaction.followUp({ content: p.claimed, flags: MessageFlags.Ephemeral });
}

client.login(TOKEN);
