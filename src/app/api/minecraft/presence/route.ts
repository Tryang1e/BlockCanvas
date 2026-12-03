import { NextRequest, NextResponse } from "next/server";
import { verifyInboundSignature } from "@/lib/minecraft";
import { parseMapEnvironment, parseMapPresencePosition, setPresence, type MapPresencePlayer, type MapWorldEnvironment, type PresencePlayer } from "@/lib/presence";
import { isKnownMcServerId } from "@/lib/mcServers";
import { recordHeartbeat } from "@/lib/serverUptime";
import { syncMinecraftIdentitiesFromPresence } from "@/lib/minecraftNick";
import { recordWorldVisits } from "@/lib/questActivity";
import { recordWorldActivity, type WorldPresencePlayer } from "@/lib/worldActivity";

export const runtime = "nodejs";

/**
 * POST /api/minecraft/presence
 * 각 마크 서버(BlockCanvasLink PresenceReporter)가 15초 주기로 HMAC 서명 하트비트를 push 한다.
 * body: { server_id?, count, map_positions?, players: [{ uuid, name, nick?, world?, x?, y?, z? }] }
 *  - map_positions=true인 플러그인만 지도 좌표를 제공한다. 숨김/관전자는 좌표를 생략한다.
 *  - map_environment=true와 worlds:[{name,time,storm,thunder}]는 로드된 월드의 실제 시간/날씨다.
 *  - server_id 미포함(구버전 플러그인) = main 으로 간주(하위호환).
 *  - nick(CMI 닉)은 크로스서버 귓속말의 대상 해석(findPlayerByName)에 사용.
 *  - world(지금 있는 월드 폴더)는 월드 사용일 갱신과 일일 퀘스트 '남의 월드 다녀오기' 판정에 쓴다.
 *    구버전 플러그인이 world를 생략하면 두 기록만 건너뛴다.
 * 대시보드 "서버 온라인/접속 인원" + 크로스서버 라우팅(findPlayerServer)이 이 데이터를 쓴다.
 */
export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.text();

    if (!verifyInboundSignature(rawBody, req.headers.get("X-Timestamp"), req.headers.get("X-Signature"))) {
      return NextResponse.json({ error: "Unauthorized: Invalid signature or expired timestamp." }, { status: 401 });
    }

    const body = JSON.parse(rawBody) as {
      server_id?: unknown; count?: unknown; players?: unknown; map_positions?: unknown;
      map_environment?: unknown; worlds?: unknown;
    };
    const serverId = isKnownMcServerId(body?.server_id) ? body.server_id : "main";
    const rawPlayers = Array.isArray(body?.players) ? body.players : [];
    const players: PresencePlayer[] = [];
    const mapPlayers: MapPresencePlayer[] | undefined = body?.map_positions === true ? [] : undefined;
    let mapEnvironment: MapWorldEnvironment[] | undefined;
    if (body?.map_environment === true && Array.isArray(body.worlds)) {
      const uniqueWorlds = new Map<string, MapWorldEnvironment>();
      for (const rawWorld of body.worlds.slice(0, 512)) {
        const world = parseMapEnvironment(rawWorld);
        if (world && !uniqueWorlds.has(world.name)) uniqueWorlds.set(world.name, world);
      }
      mapEnvironment = [...uniqueWorlds.values()];
    }
    const worldPlayers: WorldPresencePlayer[] = [];
    for (const p of rawPlayers.slice(0, 500)) {
      const o = (p ?? {}) as { uuid?: unknown; name?: unknown; nick?: unknown; world?: unknown };
      if (typeof o.uuid === "string" && typeof o.name === "string") {
        const player: PresencePlayer = {
          uuid: o.uuid,
          name: o.name,
          ...(typeof o.nick === "string" && o.nick && o.nick !== o.name ? { nick: o.nick } : {}),
        };
        players.push(player);
        const position = mapPlayers ? parseMapPresencePosition(o) : null;
        if (position) mapPlayers?.push({ ...player, ...position });
        if (typeof o.world === "string") worldPlayers.push({ uuid: o.uuid, world: o.world });
      }
    }
    const count = typeof body?.count === "number" && Number.isFinite(body.count) ? Math.max(0, Math.floor(body.count)) : players.length;
    setPresence(serverId, count, players, mapPlayers, mapEnvironment);
    // 어느 서버에 접속했든 서명된 UUID→계정명/표시 닉 사본은 갱신한다.
    // 프로젝트 서버에만 접속한 유저도 닉변 반영이 멈추지 않아야 한다.
    await syncMinecraftIdentitiesFromPresence(players).catch((error: unknown) => {
      console.error("Minecraft identity sync failed:", error instanceof Error ? error.message : String(error));
    });
    // 하루치 가동 기록(+1). 메인 서버만 — 경제/일일 퀘스트가 메인 전용이라 프로젝트 서버 가동은 무관하다.
    // 이 기록이 일일 퀘스트 연속의 '점검일 면제' 근거가 된다(lib/serverUptime). best-effort.
    if (serverId === "main") {
      void recordHeartbeat();
      // 응답 전에 기록을 끝낸다. 실패해도 접속 정보는 유지하고 다음 하트비트에서 재시도한다.
      await recordWorldActivity(serverId, worldPlayers).catch((error: unknown) => {
        console.error("Minecraft world activity sync failed:", error instanceof Error ? error.message : String(error));
      });
      // 남의 월드 방문 기록 — 월드가 바뀐 사람만 DB 를 본다(lib/questActivity). best-effort.
      void recordWorldVisits(worldPlayers);
    }
    return NextResponse.json({ success: true });
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Error in presence:", msg);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
