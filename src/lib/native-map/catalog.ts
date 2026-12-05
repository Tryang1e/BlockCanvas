import fs from "node:fs/promises";
import path from "node:path";
import { prisma } from "@/lib/prisma";
import { sessionProfile } from "@/lib/server-auth";
import { sameMinecraftUuid } from "@/lib/minecraftUuid";
import { MC_SERVER_DIR } from "@/lib/mcServerDir";
import { isMapShareToken } from "@/lib/map-tiles/share";

export const MAP_RESPONSE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  Vary: "Cookie",
  "X-Content-Type-Options": "nosniff",
};

const PUBLIC_WORLDS: Readonly<Record<string, string>> = {
  plotworld: "기본 플롯",
  plot_300: "300×300 플롯",
  plot_500: "500×500 플롯",
  plot_1000: "1000×1000 플롯",
};
const WORLD_NAME = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$/;
const REGION_NAME = /^r\.(-?\d+)\.(-?\d+)\.mca$/;

/** Fixed public plot worlds. Explore-shared private worlds are NOT included (sharing can be revoked). */
export function isPublicMapWorld(name: string): boolean {
  return Object.prototype.hasOwnProperty.call(PUBLIC_WORLDS, name);
}

export interface NativeMapWorld {
  name: string;
  title: string;
  maps: { name: "surface" | "isometric"; title: string }[];
  center: { x: number; y: number; z: number };
}

type Viewer = { id: string; minecraft_uuid: string | null } | null;
type WorldRow = {
  mv_world: string | null;
  name: string;
  owner_id: string;
  status: string;
  explore_shared: boolean;
  explore_suspended: boolean;
  trusted_players: string | null;
  flags: string | null;
};
const WORLD_SELECT = {
  mv_world: true, name: true, owner_id: true, status: true,
  explore_shared: true, explore_suspended: true, trusted_players: true, flags: true,
} as const;

function isInvited(world: WorldRow, viewer: Viewer): boolean {
  if (!viewer?.minecraft_uuid) return false;
  try {
    const members: unknown = JSON.parse(world.trusted_players || "[]");
    // Only an exact UUID grants access. Reading the map must never backfill invitations.
    return Array.isArray(members) && members.some((member: unknown) => {
      if (!member || typeof member !== "object" || !("uuid" in member) || typeof member.uuid !== "string") return false;
      return sameMinecraftUuid(member.uuid, viewer.minecraft_uuid);
    });
  } catch { return false; }
}

function canReadWorld(world: WorldRow, viewer: Viewer): boolean {
  return world.status === "active" && (
    (world.explore_shared && !world.explore_suspended) ||
    (!!viewer && (world.owner_id === viewer.id || isInvited(world, viewer)))
  );
}

function descriptor(name: string, title: string, flags: string | null = null): NativeMapWorld {
  let values: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(flags || "{}");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) values = parsed as Record<string, unknown>;
  } catch { /* Legacy malformed flags retain the safe origin. */ }
  const center = (value: unknown) => typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= 30_000_000 ? value : 0;
  return { name, title, maps: [{ name: "isometric", title: "입체" }, { name: "surface", title: "평면" }], center: { x: center(values.borderCenterX), y: 64, z: center(values.borderCenterZ) } };
}

/**
 * Resolve authorization afresh for every request, including renderer cache hits. A folder named by more
 * than one active world is refused: which world's rules apply is unclear, and a grant on one of them
 * must not open the other's map (the same folder holds only one of their worlds).
 */
export async function getAuthorizedMapWorld(name: string): Promise<NativeMapWorld | null> {
  if (!WORLD_NAME.test(name)) return null;
  if (Object.prototype.hasOwnProperty.call(PUBLIC_WORLDS, name)) return descriptor(name, PUBLIC_WORLDS[name]);
  const viewer = await sessionProfile();
  const rows = await prisma.minecraftWorld.findMany({ where: { mv_world: name, status: "active" }, select: WORLD_SELECT, take: 2 });
  if (rows.length !== 1 || !canReadWorld(rows[0], viewer)) return null;
  return descriptor(name, rows[0].name, rows[0].flags);
}

/**
 * The world a map share link opens (WorldMapShare.token; src/app/actions/worldMapShare.ts), to anyone who has
 * the link, whatever their session, while the owner who made it still owns the world (a world given to
 * someone else does not stay open through its old owner's link). The same rules as above otherwise: an
 * active world whose folder no other active world names (the link is for that world, not for another under
 * its folder), and not suspended from sharing by staff (explore_suspended closes link sharing too).
 */
export async function getSharedMapWorld(token: string): Promise<NativeMapWorld | null> {
  if (!isMapShareToken(token)) return null;
  const share = await prisma.worldMapShare.findUnique({ where: { token }, select: { world_id: true, owner_id: true, world: { select: { mv_world: true } } } });
  const name = share?.world.mv_world;
  if (!share || !name || !WORLD_NAME.test(name) || isPublicMapWorld(name)) return null;
  const rows = await prisma.minecraftWorld.findMany({ where: { mv_world: name, status: "active" }, select: { ...WORLD_SELECT, id: true }, take: 2 });
  if (rows.length !== 1 || rows[0].id !== share.world_id || rows[0].owner_id !== share.owner_id || rows[0].explore_suspended) return null;
  return descriptor(name, rows[0].name, rows[0].flags);
}

function isMissing(error: unknown): boolean {
  return !!error && typeof error === "object" && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR");
}

/** A configured server root may itself be a link; descendants may not alias another world. */
async function containedRealpath(root: string, candidate: string): Promise<string | null> {
  try {
    const resolved = await fs.realpath(candidate);
    const relative = path.relative(root, resolved);
    if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return null;
    // Also reject links to another file/world inside the server root: those need separate authorization.
    if (path.relative(candidate, resolved) !== "") return null;
    return resolved;
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

/** Called only after authorization. No scanning of arbitrary server folders. */
async function regionDirectory(name: string): Promise<string | null> {
  let root: string;
  try { root = await fs.realpath(MC_SERVER_DIR); }
  catch (error) { if (isMissing(error)) return null; throw error; }
  const candidates = [
    path.join(root, "world", "dimensions", "minecraft", name, "region"),
    path.join(root, name, "region"),
  ];
  for (const candidate of candidates) {
    const directory = await containedRealpath(root, candidate);
    if (!directory) continue;
    try {
      const entries = await fs.opendir(directory);
      for await (const entry of entries) {
        if (entry.isFile() && REGION_NAME.test(entry.name)) return directory;
      }
    } catch (error) { if (!isMissing(error)) throw error; }
  }
  return null;
}

/** Authorize before resolving the private on-disk source, including saved-index cache hits. */
export async function resolveNativeMapWorldSource(name: string): Promise<{ world: NativeMapWorld; directory: string | null } | null> {
  const world = await getAuthorizedMapWorld(name);
  return world ? { world, directory: await regionDirectory(name) } : null;
}

/** Internal background inventory only. This is never an authorization decision for an HTTP viewer. */
export async function listNativeMapPrebuildSources(): Promise<{ name: string; directory: string }[]> {
  const rows = await prisma.minecraftWorld.findMany({
    where: { status: "active", mv_world: { not: null } }, select: { mv_world: true }, orderBy: { mv_world: "asc" },
  });
  const names = [...new Set([...Object.keys(PUBLIC_WORLDS), ...rows.flatMap(row => row.mv_world && WORLD_NAME.test(row.mv_world) ? [row.mv_world] : [])])];
  const sources: { name: string; directory: string }[] = [];
  // Serial directory resolution avoids a burst of filesystem work during server startup.
  for (const name of names) {
    const directory = await regionDirectory(name);
    if (directory) sources.push({ name, directory });
  }
  return sources;
}

/** Authorization-only inventory, also used by the lightweight Dynmap proxy. Folders named by several worlds are left out (getAuthorizedMapWorld). */
export async function listAuthorizedMapWorlds(): Promise<NativeMapWorld[]> {
  const viewer = await sessionProfile();
  const rows = await prisma.minecraftWorld.findMany({
    where: { status: "active", mv_world: { not: null } }, select: WORLD_SELECT,
    orderBy: { name: "asc" },
  });
  const named = new Map<string, number>();
  for (const world of rows) if (world.mv_world) named.set(world.mv_world, (named.get(world.mv_world) ?? 0) + 1);
  const candidates = new Map(Object.entries(PUBLIC_WORLDS).map(([name, title]) => [name, descriptor(name, title)]));
  for (const world of rows) {
    if (world.mv_world && WORLD_NAME.test(world.mv_world) && named.get(world.mv_world) === 1 && canReadWorld(world, viewer) && !candidates.has(world.mv_world)) {
      candidates.set(world.mv_world, descriptor(world.mv_world, world.name, world.flags));
    }
  }
  return [...candidates.values()];
}

/** List only explicitly public plots or permitted DB worlds that have saved region data. */
export async function listNativeMapWorlds(): Promise<NativeMapWorld[]> {
  const candidates = await listAuthorizedMapWorlds();
  const available = await Promise.all(candidates.map(async (world) => (await regionDirectory(world.name)) ? world : null));
  return available.filter((world): world is NativeMapWorld => world !== null);
}

export function parseRegionCoordinate(value: string): number | null {
  if (!/^-?(?:0|[1-9]\d{0,4})$/.test(value)) return null;
  const number = Number(value);
  return Number.isInteger(number) && Math.abs(number) <= 60_000 ? number : null;
}

/** Authorization precedes all directory, file and renderer-cache access. */
export async function resolveNativeRegion(name: string, x: number, z: number): Promise<string | null> {
  if (!Number.isInteger(x) || !Number.isInteger(z) || Math.abs(x) > 60_000 || Math.abs(z) > 60_000) return null;
  if (!await getAuthorizedMapWorld(name)) return null;
  const directory = await regionDirectory(name);
  if (!directory) return null;
  const file = await containedRealpath(directory, path.join(directory, `r.${x}.${z}.mca`));
  if (!file) return null;
  try { return (await fs.stat(file)).isFile() ? file : null; }
  catch (error) { if (isMissing(error)) return null; throw error; }
}
