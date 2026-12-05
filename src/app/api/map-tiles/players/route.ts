import { getMapPresence } from "@/lib/presence";
import { mapTilesEnabled, readableMapWorlds, tileJson, tileLimiter, tileNotFound, tileRateLimited, tileUnavailable, tileViewer } from "@/lib/map-tiles/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Positions are sent to a tenth of a block: enough for a marker, no more than a map needs. */
const tenth = (value: number) => Math.round(value * 10) / 10;

/**
 * Players online now, for the tile map's player markers (feature-flagged with it: BLOCKCANVAS_MAP_TILES=1):
 * only those in worlds the viewer's session may read (readableMapWorlds: the public plot worlds and
 * explore-shared worlds for anyone, a private world for its owner and members, as the Dynmap proxy has
 * always filtered them), never through a share link. The game server leaves hidden players out entirely
 * (MapLiveReporter) and pushes a snapshot every 5 s; past 15 s without one nobody is listed
 * (`available: false`), so a player who left never lingers on the map.
 */
export async function GET(request: Request) {
  if (!mapTilesEnabled()) return tileNotFound();
  const ticket = tileLimiter().admit();
  if (!ticket) return tileRateLimited();
  try {
    const viewer = await tileViewer(request);
    if (!ticket.identify(viewer.key)) return tileRateLimited();
    const presence = getMapPresence();
    const readable = presence.players.length ? await readableMapWorlds(request) : new Set<string>();
    const players = presence.players
      .filter(player => readable.has(player.world))
      .map(player => ({ name: player.name, label: player.nick || player.name, world: player.world, x: tenth(player.x), y: tenth(player.y), z: tenth(player.z) }))
      .sort((a, b) => a.label.localeCompare(b.label, "ko") || a.name.localeCompare(b.name));
    return tileJson({ available: presence.playersAvailable, players });
  } catch {
    return tileUnavailable();
  } finally { ticket.release(); }
}
