import { NextRequest, NextResponse } from "next/server";
import { verifyInboundSignature } from "@/lib/minecraft";
import { batchEntriesFor, profileByMcUuid, socialSnapshot } from "@/lib/social";

export const runtime = "nodejs";

/**
 * 친구·차단 조회 — 마크 서버의 <b>유일한 읽기 진입점</b>.
 *
 * <ul>
 *   <li>{@code scope:"seed"} — 접속(PreLogin) 시드. 판정에 필요한 최소 페이로드({@code muted}·{@code rev})만.</li>
 *   <li>{@code scope:"full"} — {@code /친구}·{@code /차단} GUI 오픈용 전체 목록.</li>
 *   <li>{@code scope:"batch"} — 주기 리시드. {@code uuids[]} 를 받아 각자의 확정 집합을 돌려준다(push 유실 자가치유).</li>
 * </ul>
 *
 * POST { uuid, scope } | { uuids:[], scope:"batch" } → 아래 응답.
 * 미연동(웹 계정 없음)은 404 {success:false, linked:false} — 기존 set-invite-block 관례와 동일.
 */
export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.text();
    if (!verifyInboundSignature(rawBody, req.headers.get("X-Timestamp"), req.headers.get("X-Signature"))) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    }
    const { uuid, uuids, scope } = JSON.parse(rawBody) ?? {};

    if (scope === "batch") {
      if (!Array.isArray(uuids)) {
        return NextResponse.json({ success: false, error: "Missing uuids" }, { status: 400 });
      }
      // 상한 — 한 서버의 동시 접속 규모를 넘는 요청은 잘라낸다(웹 보호).
      const list = uuids.filter((u: unknown): u is string => typeof u === "string" && !!u).slice(0, 500);
      return NextResponse.json({ success: true, entries: await batchEntriesFor(list) });
    }

    if (!uuid || typeof uuid !== "string") {
      return NextResponse.json({ success: false, error: "Missing uuid" }, { status: 400 });
    }
    const profile = await profileByMcUuid(uuid);
    if (!profile) {
      return NextResponse.json({ success: false, linked: false, error: "Not linked" }, { status: 404 });
    }
    return NextResponse.json(await socialSnapshot(profile.id, scope === "full" ? "full" : "seed"));
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Error in social:", msg);
    return NextResponse.json({ success: false, error: "Internal Server Error" }, { status: 500 });
  }
}
