// 서버 프레즌스 — 각 마크 서버의 플러그인이 15초 주기 하트비트(/api/minecraft/presence)로 push 하는
// 온라인 목록의 인메모리 보관소(단일 인스턴스 배포 전제, globalThis 로 HMR/모듈 재평가에도 유지).
// 하트비트가 STALE_MS 이상 끊기면 해당 서버를 오프라인/점검으로 판정한다.
//
// 멀티서버(Velocity): 서버별(main/project)로 상태를 분리 보관한다. 구버전 플러그인(server_id 미포함)은
// main 으로 간주해 하위호환. findPlayerServer 가 "이 플레이어가 지금 어느 서버에 있나"의 단일 판정원 —
// 크로스서버 귓속말/디스코드 답장/웹 알림 라우팅이 전부 이걸 쓴다.

import type { McServerId } from "@/lib/mcServers";
import { MC_SERVER_IDS } from "@/lib/mcServers";

export type PresencePlayer = { uuid: string; name: string; nick?: string };
export type MapPresencePosition = { world: string; x: number; y: number; z: number };
export type MapPresencePlayer = PresencePlayer & MapPresencePosition;
export type MapWorldEnvironment = { name: string; time: number; storm: boolean; thunder: boolean };
export type MapLiveSnapshot = {
  startedAt: number;
  sequence: number;
  players: MapPresencePlayer[];
  worlds: MapWorldEnvironment[];
};
type PresenceState = {
  count: number;
  players: PresencePlayer[];
  at: number;
  mapPlayers?: MapPresencePlayer[];
  mapEnvironment?: MapWorldEnvironment[];
};

const g = globalThis as unknown as {
  __bcPresence?: Partial<Record<McServerId, PresenceState>>;
  __bcMapLive?: MapLiveSnapshot & { at: number };
};

/** 일반 접속 상태는 기존 150초 유예를 유지하고, 지도 위치는 별도로 45초에 만료한다. */
const STALE_MS = 150_000;
const MAP_STALE_MS = 45_000;
const MAP_LIVE_STALE_MS = 15_000;

/** Signed plugin input still needs finite, bounded coordinates and a plain world identifier. */
export function parseMapPresencePosition(input: unknown): MapPresencePosition | null {
  if (!input || typeof input !== "object") return null;
  const p = input as Record<string, unknown>;
  if (typeof p.world !== "string" || !/^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,127}$/.test(p.world)) return null;
  if (typeof p.x !== "number" || !Number.isFinite(p.x) || Math.abs(p.x) > 30_000_000) return null;
  if (typeof p.z !== "number" || !Number.isFinite(p.z) || Math.abs(p.z) > 30_000_000) return null;
  if (typeof p.y !== "number" || !Number.isFinite(p.y) || Math.abs(p.y) > 32_768) return null;
  return { world: p.world, x: p.x, y: p.y, z: p.z };
}

/** Environment metadata stays internal until the map route applies the viewer's world permissions. */
export function parseMapEnvironment(input: unknown): MapWorldEnvironment | null {
  if (!input || typeof input !== "object") return null;
  const world = input as Record<string, unknown>;
  if (typeof world.name !== "string" || !/^[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$/.test(world.name)) return null;
  if (typeof world.time !== "number" || !Number.isInteger(world.time) || world.time < 0 || world.time >= 24_000) return null;
  if (typeof world.storm !== "boolean" || typeof world.thunder !== "boolean") return null;
  return { name: world.name, time: world.time, storm: world.storm, thunder: world.thunder };
}

/** Complete map-only snapshots never enter the status/quest/activity heartbeat. */
export function parseMapLiveSnapshot(input: unknown): MapLiveSnapshot | null {
  if (!input || typeof input !== "object") return null;
  const value = input as Record<string, unknown>;
  if (typeof value.startedAt !== "number" || !Number.isSafeInteger(value.startedAt) || value.startedAt <= 0) return null;
  if (typeof value.sequence !== "number" || !Number.isSafeInteger(value.sequence) || value.sequence < 0) return null;
  if (!Array.isArray(value.players) || value.players.length > 500) return null;
  if (!Array.isArray(value.worlds) || value.worlds.length > 512) return null;
  const players: MapPresencePlayer[] = [];
  const uuids = new Set<string>();
  for (const inputPlayer of value.players) {
    if (!inputPlayer || typeof inputPlayer !== "object") return null;
    const player = inputPlayer as Record<string, unknown>;
    const position = parseMapPresencePosition(player);
    if (!position || !/^[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$/.test(position.world)) return null;
    if (typeof player.uuid !== "string" || !/^(?:[a-f\d]{32}|[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12})$/i.test(player.uuid)) return null;
    if (typeof player.name !== "string" || !/^[A-Za-z0-9_]{1,16}$/.test(player.name)) return null;
    if (player.nick !== undefined && (typeof player.nick !== "string" || player.nick.length > 64)) return null;
    const uuid = normalizeUuid(player.uuid);
    if (uuids.has(uuid)) return null;
    uuids.add(uuid);
    players.push({ uuid: player.uuid, name: player.name, ...(typeof player.nick === "string" ? { nick: player.nick } : {}), ...position });
  }
  const worlds: MapWorldEnvironment[] = [];
  const names = new Set<string>();
  for (const inputWorld of value.worlds) {
    const world = parseMapEnvironment(inputWorld);
    if (!world || names.has(world.name)) return null;
    names.add(world.name);
    worlds.push(world);
  }
  return { startedAt: value.startedAt, sequence: value.sequence, players, worlds };
}

export function setMapLiveSnapshot(snapshot: MapLiveSnapshot): boolean {
  const now = Date.now();
  // An older in-flight packet must not restore a player removed by a newer snapshot.
  const previous = g.__bcMapLive;
  if (snapshot.startedAt > now + 30_000) return false;
  if (previous && (snapshot.startedAt < previous.startedAt
    || (snapshot.startedAt === previous.startedAt && snapshot.sequence <= previous.sequence))) return false;
  g.__bcMapLive = { ...snapshot, at: now };
  return true;
}

function states(): Partial<Record<McServerId, PresenceState>> {
  if (!g.__bcPresence) g.__bcPresence = {};
  return g.__bcPresence;
}

export function setPresence(
  serverId: McServerId,
  count: number,
  players: PresencePlayer[],
  mapPlayers?: MapPresencePlayer[],
  mapEnvironment?: MapWorldEnvironment[],
) {
  // Positions are deliberately kept outside the ordinary roster returned to status/routing consumers.
  states()[serverId] = { count, players, at: Date.now(), mapPlayers, mapEnvironment };
}

/** Callers must filter by the viewer's authorized worlds before returning these positions. */
export function getMapPresence(serverId: McServerId = "main"): {
  playersAvailable: boolean;
  players: MapPresencePlayer[];
  updatedAt: number | null;
} {
  const live = serverId === "main" ? g.__bcMapLive : undefined;
  if (live) {
    const fresh = Date.now() - live.at <= MAP_LIVE_STALE_MS;
    return { playersAvailable: fresh, players: fresh ? live.players : [], updatedAt: live.at };
  }
  const s = states()[serverId];
  if (!s) return { playersAvailable: false, players: [], updatedAt: null };
  if (Date.now() - s.at > MAP_STALE_MS || !s.mapPlayers) {
    return { playersAvailable: false, players: [], updatedAt: s.at };
  }
  return { playersAvailable: true, players: s.mapPlayers, updatedAt: s.at };
}

/** Like positions, stale or legacy environment data is unavailable instead of a fabricated clear daytime. */
export function getMapEnvironment(serverId: McServerId = "main"): {
  environmentAvailable: boolean;
  worlds: MapWorldEnvironment[];
  updatedAt: number | null;
} {
  const live = serverId === "main" ? g.__bcMapLive : undefined;
  if (live) {
    const fresh = Date.now() - live.at <= MAP_LIVE_STALE_MS;
    return { environmentAvailable: fresh, worlds: fresh ? live.worlds : [], updatedAt: live.at };
  }
  const state = states()[serverId];
  if (!state) return { environmentAvailable: false, worlds: [], updatedAt: null };
  if (Date.now() - state.at > MAP_STALE_MS || !state.mapEnvironment) {
    return { environmentAvailable: false, worlds: [], updatedAt: state.at };
  }
  return { environmentAvailable: true, worlds: state.mapEnvironment, updatedAt: state.at };
}

/**
 * 특정 서버의 현재 프레즌스(기본 main — 기존 호출부는 전부 메인 서버 표시용).
 * updatedAt=null 이면 웹 기동 후 하트비트를 한 번도 못 받은 상태 —
 * (플러그인 미배포/웹 재시작 직후) 이때는 "오프라인"으로 단정하지 말고 표시를 생략하는 게 안전하다.
 */
export function getPresence(serverId: McServerId = "main"): {
  online: boolean;
  count: number;
  players: PresencePlayer[];
  updatedAt: number | null;
} {
  const s = states()[serverId];
  if (!s) return { online: false, count: 0, players: [], updatedAt: null };
  if (Date.now() - s.at > STALE_MS) return { online: false, count: 0, players: [], updatedAt: s.at };
  return { online: true, count: s.count, players: s.players, updatedAt: s.at };
}

/** 전 서버 프레즌스 스냅샷 — 서버별 온라인/인원. (어드민·대시보드 확장용) */
export function getAllPresence(): Record<McServerId, ReturnType<typeof getPresence>> {
  const out = {} as Record<McServerId, ReturnType<typeof getPresence>>;
  for (const id of MC_SERVER_IDS) out[id] = getPresence(id);
  return out;
}

/**
 * 플레이어가 지금 어느 서버에 접속해 있는지 판정(신선한 하트비트 기준). 없으면 null.
 * 하트비트 주기(15s) 때문에 서버 이동 직후 잠시 이전 서버로 나올 수 있다 —
 * 호출부(sendToPlayerServer)는 1차 시도 실패 시 다른 서버로 폴백해 이 지연을 흡수한다.
 */
export function findPlayerServer(uuid: string): McServerId | null {
  const target = normalizeUuid(uuid);
  const now = Date.now();
  for (const id of MC_SERVER_IDS) {
    const s = states()[id];
    if (!s || now - s.at > STALE_MS) continue;
    if (s.players.some((p) => normalizeUuid(p.uuid) === target)) return id;
  }
  return null;
}

/**
 * 접속 중 플레이어를 이름(계정명 또는 CMI 닉, 대소문자 무관)으로 전 서버에서 찾는다.
 * 크로스서버 귓속말의 대상 해석에 사용 — 닉은 하트비트에 실려 온 최신값이다.
 */
export function findPlayerByName(
  name: string
): { serverId: McServerId; player: PresencePlayer } | null {
  const needle = name.trim().toLowerCase();
  if (!needle) return null;
  const now = Date.now();
  for (const id of MC_SERVER_IDS) {
    const s = states()[id];
    if (!s || now - s.at > STALE_MS) continue;
    for (const p of s.players) {
      if (p.name.toLowerCase() === needle || (p.nick && p.nick.toLowerCase() === needle)) {
        return { serverId: id, player: p };
      }
    }
  }
  return null;
}

/**
 * 접속 중 플레이어를 UUID 로 전 서버에서 찾는다 — /r(귓속말 답장)의 크로스서버 대상 해석에 사용.
 * (닉변해도 UUID 는 불변이라 이름 기반보다 안전하다.)
 */
export function findPlayerByUuid(
  uuid: string
): { serverId: McServerId; player: PresencePlayer } | null {
  const target = normalizeUuid(uuid);
  if (!target) return null;
  const now = Date.now();
  for (const id of MC_SERVER_IDS) {
    const s = states()[id];
    if (!s || now - s.at > STALE_MS) continue;
    for (const p of s.players) {
      if (normalizeUuid(p.uuid) === target) return { serverId: id, player: p };
    }
  }
  return null;
}

/**
 * 이 플레이어가 직전(windowMs 이내 하트비트)에 "다른 서버"의 접속자 명단에 있었는지 —
 * 서버 이동 감지의 2차 신호. switch-intent(우리 발 Connect 선통지)가 못 덮는 경로,
 * 즉 프로젝트 stop/크래시 시 Velocity try 폴백으로 메인에 흘러드는 입장을 "이동"으로 판정한다.
 * (프레즌스는 15초 주기 + 입퇴장 즉시 push 라 25초 창이면 stop 직전 명단이 항상 남아 있다.)
 */
export function wasRecentlyOnOtherServer(
  uuid: string,
  excludeServerId: McServerId,
  windowMs = 25_000
): boolean {
  const target = normalizeUuid(uuid);
  if (!target) return false;
  const now = Date.now();
  for (const id of MC_SERVER_IDS) {
    if (id === excludeServerId) continue;
    const s = states()[id];
    if (!s || now - s.at > windowMs) continue; // 낡은 명단(서버가 오래전 꺼짐)은 이동 근거가 아님
    if (s.players.some((p) => normalizeUuid(p.uuid) === target)) return true;
  }
  return false;
}

/** UUID 대시 유무/대소문자 차이를 무시하고 비교하기 위한 정규화. */
function normalizeUuid(uuid: string): string {
  return uuid.replace(/-/g, "").toLowerCase();
}
