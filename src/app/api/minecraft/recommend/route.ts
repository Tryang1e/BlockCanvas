import { NextRequest, NextResponse } from "next/server";
import { verifyInboundSignature } from "@/lib/minecraft";
import { getEconomyConfig } from "@/lib/economyConfig";
import {
  recommendBuild,
  recommendFailureMessage,
  recommendStatus,
  resolvePlotTarget,
  resolveWorldTarget,
  type RecommendTarget,
} from "@/lib/buildRecommend";

export const runtime = "nodejs";

/**
 * 인게임 건축물 추천 — /추천(서 있는 플롯·개인 월드) · /탐방 목록 우클릭이 HMAC 서명해 호출한다.
 *   POST { uuid, type:"world"|"plot", mode?:"vote"|"info", folder?, world?, plot_id?, owner_uuid?, alias? }
 *     · type=world → folder(= MinecraftWorld.mv_world, 서버 폴더명)
 *     · type=plot  → world + plot_id (+ owner_uuid: PlotSquared 가 준 소유자 UUID = 권위값)
 *     · mode=info  → 지급 없이 현황만 조회(추천 수 · 이미 추천했는지 · 오늘 남은 횟수)
 *   → { success, count, already?, remaining, coin, ownerCoin, owner, owner_uuid, label, error }
 *
 * 규칙과 지급은 전부 lib/buildRecommend 코어가 수행한다(여기서는 서명 검증 + 대상 해석 + 메시지 변환만).
 * error 는 플러그인이 그대로 채팅에 출력하는 안내 문구다(사유 코드는 reason 으로 따로 준다).
 */
export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.text();
    if (!verifyInboundSignature(rawBody, req.headers.get("X-Timestamp"), req.headers.get("X-Signature"))) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    }

    const body = JSON.parse(rawBody) ?? {};
    const uuid = body.uuid ? String(body.uuid) : "";
    const type = body.type === "plot" ? "plot" : body.type === "world" ? "world" : null;
    const mode = body.mode === "info" ? "info" : "vote";
    if (!uuid || !type) {
      return NextResponse.json({ success: false, error: "Missing uuid or type" }, { status: 400 });
    }

    // ── 대상 해석 ──
    let target: RecommendTarget | null = null;
    if (type === "world") {
      const folder = body.folder ? String(body.folder) : "";
      if (!folder) return NextResponse.json({ success: false, error: "Missing folder" }, { status: 400 });
      const resolved = await resolveWorldTarget(folder);
      if (resolved && "suspended" in resolved) {
        return NextResponse.json({ success: false, reason: "suspended", error: recommendFailureMessage("suspended") });
      }
      target = resolved;
    } else {
      const world = body.world ? String(body.world) : "";
      const plotId = body.plot_id ? String(body.plot_id) : "";
      if (!world || !plotId) return NextResponse.json({ success: false, error: "Missing world or plot_id" }, { status: 400 });
      target = await resolvePlotTarget({
        world,
        plotId,
        ownerUuid: body.owner_uuid ? String(body.owner_uuid) : null,
        alias: body.alias ? String(body.alias) : null,
      });
    }
    if (!target) {
      return NextResponse.json({ success: false, reason: "no_target", error: recommendFailureMessage("no_target") });
    }

    // ── 조회 전용(GUI 표시) ──
    if (mode === "info") {
      const status = await recommendStatus({ voterUuid: uuid, target });
      return NextResponse.json({
        success: true,
        type: target.type,
        count: status.count,
        already: status.already,
        remaining: status.remaining,
        label: target.label,
        owner: target.ownerName,
        owner_uuid: target.ownerUuid,
      });
    }

    // ── 추천 실행 ──
    const out = await recommendBuild({ voterUuid: uuid, target });
    if (!out.success) {
      const cfg = await getEconomyConfig();
      return NextResponse.json({
        success: false,
        type: target.type,
        reason: out.failure,
        error: recommendFailureMessage(out.failure!, { label: out.label, max: cfg.recommendDailyMax }),
        count: out.count,
        remaining: out.remaining,
        label: out.label,
        owner: out.ownerName,
      });
    }

    return NextResponse.json({
      success: true,
      type: target.type,
      count: out.count,
      remaining: out.remaining,
      coin: out.voterCoin, // 추천한 사람이 받은 코인
      ownerCoin: out.ownerCoin, // 소유자가 받은 코인(플러그인이 온라인이면 알려준다)
      label: out.label,
      owner: out.ownerName,
      owner_uuid: out.ownerUuid,
    });
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ success: false, error: msg }, { status: 500 });
  }
}
