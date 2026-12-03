// Discord 웹훅 게시 유틸 — 갤러리 공유 등 자동 알림. 봇/discord.js 의존 없이 raw fetch + 임베드 JSON.
// best-effort: 실패해도 호출측 본동작(게시 등)을 막지 않는다. (worldQuotaEnforcement.postDiscord 패턴 일반화)

import { resolveWebhookUrl } from "@/lib/webhookConfig";

/** 임베드 페이로드를 웹훅으로 전송. ?wait=true 로 게시 메시지 id 를 회수(저장용). 실패 시 ok:false. */
export async function postToDiscordWebhook(
  url: string,
  payload: object
): Promise<{ ok: boolean; messageId?: string }> {
  try {
    const sep = url.includes("?") ? "&" : "?";
    const res = await fetch(`${url}${sep}wait=true`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      // 완전 무성이면 브릿지가 죽어도 아무도 모른다 — 원인별로 한 줄 남긴다.
      //  429=레이트리밋(Retry-After), 404=웹훅 삭제/무효, 5xx=디스코드 장애.
      const retryAfter = res.headers.get("retry-after") ?? "";
      console.warn(
        `[discord] 웹훅 게시 실패 (HTTP ${res.status}${res.status === 429 && retryAfter ? `, retry-after=${retryAfter}s` : ""})` +
          (res.status === 404 ? " — 웹훅이 삭제/무효화된 것 같습니다(URL 재발급 필요)." : "")
      );
      return { ok: false };
    }
    try {
      const j = (await res.json()) as { id?: unknown };
      return { ok: true, messageId: typeof j?.id === "string" ? j.id : undefined };
    } catch {
      return { ok: true };
    }
  } catch {
    return { ok: false };
  }
}

/**
 * 웹에서 갤러리 게시물 삭제/제거 시 Discord 게시글도 삭제(동기화). best-effort.
 *  1) 봇 토큰(DISCORD_BOT_TOKEN)이 있으면 → 포럼 게시글=스레드째 삭제(DELETE /channels/{threadId}).
 *     (포럼은 스레드 id == 시작 메시지 id 라 messageId 를 그대로 사용. 봇은 대상 채널에 Manage Threads 권한 필요.)
 *     ⚠ 웹훅만으로는 스레드를 못 지운다(메시지만 지워져 "원본 메시지 삭제됨" 빈 스레드가 남음) → 봇 토큰 필요.
 *  2) 봇 토큰이 없거나 대상이 스레드가 아니면(일반 채널) → 웹훅 메시지 삭제로 폴백.
 */
export async function deleteBlueprintDiscordMessage(messageId: string | null | undefined): Promise<boolean> {
  if (!messageId) return false;

  // 1) 봇 토큰으로 포럼 스레드(=게시글)째 삭제.
  const botToken = process.env.DISCORD_BOT_TOKEN;
  if (botToken) {
    try {
      const res = await fetch(`https://discord.com/api/v10/channels/${messageId}`, {
        method: "DELETE",
        headers: { Authorization: `Bot ${botToken}` },
        signal: AbortSignal.timeout(6000),
      });
      if (res.ok) return true; // 스레드(포럼 게시글) 삭제 성공
      // 스레드가 아님(일반 채널 메시지)·권한 없음 등 → 아래 웹훅 삭제로 폴백
    } catch {
      /* fall through */
    }
  }

  // 2) 웹훅 메시지 삭제(일반 채널 / 봇 토큰 미설정). 포럼이면 메시지만 지워지고 빈 스레드가 남을 수 있음.
  const url = await resolveWebhookUrl("gallery");
  if (!url) return false;
  const base = url.split("?")[0];
  try {
    let res = await fetch(`${base}/messages/${messageId}?thread_id=${messageId}`, { method: "DELETE", signal: AbortSignal.timeout(6000) });
    if (!res.ok) res = await fetch(`${base}/messages/${messageId}`, { method: "DELETE", signal: AbortSignal.timeout(6000) });
    return res.ok;
  } catch {
    return false;
  }
}

/** Discord 마크다운 깨짐/링크·멘션 주입 방지 — 사용자 입력 정제. 링크 문법([]()) 과 개행도 제거해 임베드 구조/피싱 링크 주입 차단. */
function sanitize(s: string | null | undefined, max = 240): string {
  return (s || "").replace(/[*_~`|>@[\]()]/g, "").replace(/[\r\n]+/g, " ").trim().slice(0, max);
}

/** 사람이 읽기 쉬운 바이트 표기(KB/MB). */
function fmtBytes(n: number): string {
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(2)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
}

/**
 * Discord 첨부 상한 — 공식 문서상 기본값 10 MiB. 서버 부스트/Nitro 로 더 커질 수 있지만(현 길드는 Tier 2 = 50MB)
 * 부스트가 빠지면 첨부가 조용히 실패하므로 보수적으로 기본값에 맞춘다. 초과분은 첨부 대신 웹 다운로드 링크로 폴백.
 */
export const DISCORD_ATTACH_MAX_BYTES = 10 * 1024 * 1024;

/** Discord 메시지에 함께 올릴 원본 블루프린트(첨부 여부·상한·권한 판단은 호출 측 책임). */
export interface BlueprintFileAttachment {
  buf: Buffer;
  name: string; // 첨부 파일명(확장자 포함)
}

/** 제목 → 첨부 파일명. 경로/제어 문자를 걷어내고 확장자를 붙인다(웹 다운로드의 파일명 규칙과 동일). */
export function attachmentFileName(title: string, ext: string): string {
  const base = (title || "blueprint").replace(/[^\w가-힣 .()\-]/g, "_").slice(0, 60).trim() || "blueprint";
  return `${base}${ext}`;
}

export interface BlueprintShareEmbedInput {
  origin: string; // 예: https://{author}.craftopia.work
  postId: string;
  title: string;
  description?: string | null;
  ext: string; // .bp | .schem
  fileBytes: number;
  authorName: string;
  faceUrl?: string | null; // 작성자 얼굴(마크 머리) 공개 URL — Discord 가 직접 fetch (minotar 등)
  coverWebp?: Buffer | null; // 표지 webp — 첨부로 직접 업로드(localhost 에서도 표시됨)
  blueprintFile?: BlueprintFileAttachment | null; // 원본 .bp/.schem 첨부. 없으면 임베드가 웹 링크로 안내한다
  tags?: string[];
  price?: number; // 판매가(코인). 0/미지정 = 무료.
}

/** 멀티파트로 보낼 첨부 1건. 배열 인덱스가 곧 files[n] 번호이자 attachments 의 placeholder id 다. */
interface OutFile {
  filename: string;
  type: string;
  buf: Buffer;
}

/** 임베드는 게시/수정이 같은 모양을 쓰도록 한 곳에서 만든다. attached=원본 파일이 이 메시지에 첨부됐는지. */
function buildShareEmbed(
  input: BlueprintShareEmbedInput,
  opts: { attached: boolean; cover: boolean; timestamp?: boolean }
): Record<string, unknown> {
  const link = `${input.origin}/gallery/${input.postId}`;
  const price = Math.max(0, Math.floor(input.price ?? 0));
  const fields: { name: string; value: string; inline?: boolean }[] = [
    { name: "형식", value: input.ext === ".bp" ? "Axiom 블루프린트 (.bp)" : "WorldEdit 스키매틱 (.schem)", inline: true },
    { name: "크기", value: fmtBytes(input.fileBytes), inline: true },
    { name: "가격", value: price > 0 ? `🪙 ${price.toLocaleString()} 코인` : "무료", inline: true },
  ];
  // 받는 방법 안내 — 첨부가 붙었으면 그걸 가리키고, 아니면 웹으로 보낸다.
  //  (유료 = 구매 게이트가 있는 갤러리 페이지 / 상한 초과 = 다운로드 라우트 직링크)
  fields.push({
    name: "다운로드",
    value: opts.attached
      ? "📎 아래 첨부 파일을 그대로 받으세요."
      : price > 0
        ? `🪙 [갤러리에서 구매하고 받기](${link})`
        : `⬇️ [웹에서 다운로드](${input.origin}/api/gallery/download?id=${input.postId})` +
          (input.fileBytes > DISCORD_ATTACH_MAX_BYTES
            ? ` — 파일이 ${Math.floor(DISCORD_ATTACH_MAX_BYTES / 1024 / 1024)}MB 를 넘어 Discord 에 첨부하지 못했습니다.`
            : ""),
  });
  const tags = (input.tags || []).map((t) => sanitize(t, 24)).filter(Boolean).slice(0, 6);
  if (tags.length) fields.push({ name: "태그", value: tags.map((t) => `#${t}`).join(" "), inline: false });

  const desc = sanitize(input.description, 300);
  const embed: Record<string, unknown> = {
    title: `📦 ${sanitize(input.title, 100)}`,
    url: link,
    description: `${desc ? desc + "\n\n" : ""}[갤러리에서 보기](${link})`,
    color: 0x6366f1, // indigo — 사이트 primary
    author: { name: sanitize(input.authorName, 80) || "익명", ...(input.faceUrl ? { icon_url: input.faceUrl } : {}) },
    fields,
    footer: { text: "BlockCanvas 블루프린트 갤러리" },
    ...(opts.timestamp ? { timestamp: new Date().toISOString() } : {}),
  };
  // attachment:// 는 이 요청에 같이 올린 파일만 가리킬 수 있다 — 표지를 안 올리는 PATCH 에서 붙이면 깨진 이미지가 된다.
  if (opts.cover) embed.image = { url: "attachment://cover.webp" };
  return embed;
}

/** 이 메시지에 실어 보낼 첨부 목록(표지 → 원본 순). */
function outgoingFiles(input: BlueprintShareEmbedInput): OutFile[] {
  const files: OutFile[] = [];
  if (input.coverWebp && input.coverWebp.length) {
    files.push({ filename: "cover.webp", type: "image/webp", buf: input.coverWebp });
  }
  if (input.blueprintFile && input.blueprintFile.buf.length) {
    files.push({ filename: input.blueprintFile.name, type: "application/octet-stream", buf: input.blueprintFile.buf });
  }
  return files;
}

/**
 * 새 블루프린트 공유를 갤러리 채널에 게시. DISCORD_GALLERY_WEBHOOK_URL(없으면 DISCORD_WEBHOOK_URL) 사용.
 * 표지는 멀티파트 첨부(attachment://cover.webp)로 직접 올려 공개 URL 없이도 임베드에 표시된다.
 * blueprintFile 을 주면 원본 .bp/.schem 도 같은 메시지에 첨부해 웹에 들르지 않고 Discord 에서 바로 받게 한다.
 * 얼굴(마크 머리)은 공개 URL(icon_url)로 Discord 가 직접 가져온다. 웹훅 미설정 시 조용히 패스(ok:false).
 */
export async function postBlueprintShare(
  input: BlueprintShareEmbedInput
): Promise<{ ok: boolean; messageId?: string }> {
  const url = await resolveWebhookUrl("gallery");
  if (!url) return { ok: false };

  const files = outgoingFiles(input);
  const attached = !!(input.blueprintFile && input.blueprintFile.buf.length);
  const authorName = sanitize(input.authorName, 80) || "익명"; // 마크 닉네임
  const embed = buildShareEmbed(input, { attached, cover: !!(input.coverWebp && input.coverWebp.length), timestamp: true });

  // 메시지 표시 이름/아바타 = 마크 닉네임/머리(웹훅 기본 디스코드 이름 대신 override).
  // 포럼 채널은 thread_name 필수 → 1차에 포함, 일반 채널이 거부하면 thread_name 없이 재시도(자동 적응).
  const base: Record<string, unknown> = {
    username: authorName,
    ...(input.faceUrl ? { avatar_url: input.faceUrl } : {}),
    embeds: [embed],
  };
  const threadName = sanitize(input.title, 90) || "블루프린트";
  return sendWebhookAdaptive(url, base, threadName, files);
}

/**
 * 이미 게시된 블루프린트 Discord 게시글을 수정 내용으로 갱신(best-effort).
 *  - 임베드(제목·설명·형식/크기/가격·태그)는 웹훅 메시지 PATCH 로 교체. 포럼이면 thread_id 가 필요하고, 포럼 게시글의
 *    시작 메시지 id == 스레드 id 라 messageId 를 그대로 넘긴다(일반 채널이면 thread_id 없이 재시도).
 *  - replaceAttachments=true 면 첨부(표지·원본 파일)를 input 의 것으로 **통째로 교체**한다. Discord 는 attachments 를
 *    명시하는 순간 목록에 없는 기존 첨부를 지우므로, ⚠ 표지가 안 바뀌었어도 디스크에서 읽어 함께 넘겨야 표지가 살아남는다.
 *    둘 다 없으면 첨부가 전부 제거된다 — 무료→유료 전환처럼 이미 붙은 원본을 떼어내야 할 때 쓰는 경로다.
 *  - false(기본)면 attachments 를 아예 보내지 않아 기존 첨부가 그대로 유지된다.
 *  - 스레드(=게시글) 제목은 웹훅으로 못 바꾼다 → 봇 토큰이 있을 때만 PATCH /channels/{id} 로 함께 rename.
 */
export async function editBlueprintShare(
  messageId: string | null | undefined,
  input: BlueprintShareEmbedInput,
  replaceAttachments = false
): Promise<boolean> {
  if (!messageId) return false;
  const url = await resolveWebhookUrl("gallery");
  if (!url) return false;
  const base = url.split("?")[0];

  const files = replaceAttachments ? outgoingFiles(input) : [];
  const attached = replaceAttachments && !!(input.blueprintFile && input.blueprintFile.buf.length);
  const embed = buildShareEmbed(input, {
    attached,
    cover: files.some((f) => f.filename === "cover.webp"),
  });

  const payload: Record<string, unknown> = { embeds: [embed] };
  if (replaceAttachments) payload.attachments = files.map((f, i) => ({ id: i, filename: f.filename })); // 명시 = 기존 첨부 대체

  const send = (target: string) => sendWithFiles(target, "PATCH", payload, files);

  let ok = false;
  try {
    let res = await send(`${base}/messages/${messageId}?thread_id=${messageId}`); // 포럼(스레드) 우선
    if (!res.ok) res = await send(`${base}/messages/${messageId}`); // 일반 채널 폴백
    ok = res.ok;
  } catch {
    return false;
  }

  // 포럼 게시글 제목(스레드 이름) 동기화 — 봇 토큰이 있을 때만 가능(웹훅 권한 밖).
  const botToken = process.env.DISCORD_BOT_TOKEN;
  if (botToken) {
    try {
      await fetch(`https://discord.com/api/v10/channels/${messageId}`, {
        method: "PATCH",
        headers: { Authorization: `Bot ${botToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ name: sanitize(input.title, 90) || "블루프린트" }),
        signal: AbortSignal.timeout(6000),
      });
    } catch {
      /* best-effort */
    }
  }
  return ok;
}

/**
 * 첨부 총량에 맞춰 늘어나는 응답 상한. 표지만 올리던 시절의 8초 고정으로는 상한(10MB)에 가까운 원본이
 * 업로드 도중 잘려 "웹훅 실패"로 조용히 사라진다. 대신 무한정 기다리지도 않게 45초로 자른다.
 */
function uploadTimeoutMs(files: OutFile[]): number {
  const mb = files.reduce((n, f) => n + f.buf.length, 0) / 1024 / 1024;
  return Math.min(45000, 8000 + Math.ceil(mb) * 4000);
}

/** payload 를 멀티파트(첨부 있음) 또는 JSON 으로 1회 전송. files 인덱스가 그대로 files[n] 이 된다. */
function sendWithFiles(
  target: string,
  method: "POST" | "PATCH",
  payload: Record<string, unknown>,
  files: OutFile[]
): Promise<Response> {
  if (files.length) {
    const fd = new FormData();
    fd.append("payload_json", JSON.stringify(payload));
    files.forEach((f, i) => {
      fd.append(`files[${i}]`, new Blob([new Uint8Array(f.buf)], { type: f.type }), f.filename);
    });
    return fetch(target, { method, body: fd, signal: AbortSignal.timeout(uploadTimeoutMs(files)) });
  }
  return fetch(target, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(8000),
  });
}

/** payload 를 갤러리 웹훅에 1회 게시(첨부 포함). */
async function sendWebhookOnce(url: string, payload: Record<string, unknown>, files: OutFile[]): Promise<Response> {
  const sep = url.includes("?") ? "&" : "?";
  return sendWithFiles(`${url}${sep}wait=true`, "POST", payload, files);
}

/** 포럼 채널(thread_name 필수)·일반 채널 모두 대응 — thread_name 포함 1차, 실패 시 제외 재시도. */
async function sendWebhookAdaptive(
  url: string,
  base: Record<string, unknown>,
  threadName: string,
  files: OutFile[]
): Promise<{ ok: boolean; messageId?: string }> {
  try {
    let res = await sendWebhookOnce(url, { ...base, thread_name: threadName }, files);
    if (!res.ok) res = await sendWebhookOnce(url, base, files); // 일반 채널이 thread_name 거부 시
    if (!res.ok) return { ok: false };
    try {
      const j = (await res.json()) as { id?: unknown };
      return { ok: true, messageId: typeof j?.id === "string" ? j.id : undefined };
    } catch {
      return { ok: true };
    }
  } catch {
    return { ok: false };
  }
}
