import { listNativeMapWorlds, MAP_RESPONSE_HEADERS } from "@/lib/native-map/catalog";
import { getMapEnvironment, getMapPresence } from "@/lib/presence";
import type { MapSnapshot } from "@/lib/map-explorer";
import { admitMapRequest, acquireMapTransfer, mapRateLimited, pacedMapJson, mapBrowserCacheScope } from "@/lib/native-map/request-admission";
import { awaitMapTask, throwIfMapAborted } from "@/lib/native-map/request-abort";
import { mapServiceFailureHeaders } from "@/lib/native-map/service-status";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  let admission: Awaited<ReturnType<typeof admitMapRequest>> = null;
  let lease: ReturnType<typeof acquireMapTransfer> = null;
  try {
    admission = await admitMapRequest(request);
    if (!admission) return mapRateLimited();
    throwIfMapAborted(request.signal);
    lease = acquireMapTransfer(admission, "control");
    if (!lease) return mapRateLimited();
    const authorizedWorlds = await awaitMapTask(listNativeMapWorlds(), request.signal);
    throwIfMapAborted(request.signal);
    const environment = new Map(getMapEnvironment().worlds.map((world) => [world.name, world]));
    const worlds = authorizedWorlds.map((world) => {
      const live = environment.get(world.name);
      return live ? { ...world, time: live.time, storm: live.storm, thunder: live.thunder } : world;
    });
    const allowedWorlds = new Set(worlds.map((world) => world.name));
    const presence = getMapPresence();
    const players = presence.players.filter((player) => allowedWorlds.has(player.world)).map((player) => ({
      account: player.name, name: player.nick || player.name,
      world: player.world, x: player.x, y: player.y, z: player.z,
    }));
    const snapshot: MapSnapshot = { worlds, players, playersAvailable: presence.playersAvailable, updatedAt: Date.now(), cacheScope: mapBrowserCacheScope(admission.key) };
    const response = pacedMapJson(request, snapshot, lease);
    lease = null;
    return response;
  } catch (error) {
    return Response.json({ error: "지도 목록을 불러올 수 없습니다." }, { status: 503, headers: { ...MAP_RESPONSE_HEADERS, ...mapServiceFailureHeaders(error) } });
  } finally { lease?.release(); admission?.release(); }
}
