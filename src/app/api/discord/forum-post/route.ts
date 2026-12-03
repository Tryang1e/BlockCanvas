import { NextRequest, NextResponse } from "next/server";
import { verifyInboundSignature } from "@/lib/minecraft";
import { DISCORD_API_SECRET } from "@/lib/discordApiSecret";
import { recordForumPostCreationAndReward } from "@/lib/forumPost";

export const runtime = "nodejs";

/**
 * POST /api/discord/forum-post — 봇이 네이티브 포럼(전시관·자료공간)에 새 글(스레드)이 생성되면 전달.
 * body: { message_id(=스레드 시작 메시지 id), parent_id(부모 포럼 채널 id), author_id, title? }.
 * HMAC(DISCORD_API_SECRET) 서명 검증. 실제 게이트(allowlist·인증 작성자)·지급·파밍상한은 recordForumPostCreationAndReward.
 * 블루프린트 포럼은 웹(createBlueprintPost)이 별도 지급하므로 여기 allowlist 에 없음 → no-op.
 */
export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.text();
    if (!verifyInboundSignature(rawBody, req.headers.get("X-Timestamp"), req.headers.get("X-Signature"), DISCORD_API_SECRET)) {
      return NextResponse.json({ error: "Unauthorized: Invalid signature or expired timestamp." }, { status: 401 });
    }
    const { message_id, parent_id, author_id, title } = JSON.parse(rawBody) ?? {};
    if (!message_id || !author_id) {
      return NextResponse.json({ error: "Bad Request: missing message_id or author_id." }, { status: 400 });
    }
    await recordForumPostCreationAndReward({
      messageId: String(message_id),
      parentId: parent_id ? String(parent_id) : null,
      authorDiscordId: String(author_id),
      title: title != null ? String(title) : null,
    });
    return NextResponse.json({ success: true });
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Forum post reward error:", msg);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
