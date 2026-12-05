/**
 * Online players on the tile map (the /map page): the answer of /api/map-tiles/players, polled while the
 * page shows, and their markers, drawn over the map in the renderer's frames as the plot outlines are
 * (plots.ts): a dot where the player stands, the name above it.
 */
import { axesOf, groundUnder, screenOf } from "./camera";
import { toCanvas } from "./plots";
import type { MapView } from "./renderer";

export type MapPlayer = { name: string; label: string; world: string; x: number; y: number; z: number };
export type PlayerSnapshot = { available: boolean; players: MapPlayer[] };

/** The game server pushes a snapshot every 5 s (MapLiveReporter); asking more often shows nothing new. */
export const PLAYER_POLL_MS = 5_000;
/** Markers go when the last answer is older than this (a failing or paused poll), as the server's own data expires after 15 s. */
export const PLAYER_STALE_MS = 20_000;
export const PLAYER_COLOR = "#e11d48";
const MAX_PLAYERS = 500;

const finite = (value: unknown, limit: number): value is number => typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= limit;

/** A well-formed answer of /api/map-tiles/players, or null; malformed entries are left out. */
export function parsePlayers(body: unknown): PlayerSnapshot | null {
  if (!body || typeof body !== "object") return null;
  const { available, players } = body as Record<string, unknown>;
  if (typeof available !== "boolean" || !Array.isArray(players)) return null;
  const list: MapPlayer[] = [];
  for (const entry of players.slice(0, MAX_PLAYERS)) {
    if (!entry || typeof entry !== "object") continue;
    const { name, label, world, x, y, z } = entry as Record<string, unknown>;
    if (typeof name !== "string" || !name || typeof world !== "string" || !world) continue;
    if (!finite(x, 30_000_000) || !finite(y, 32_768) || !finite(z, 30_000_000)) continue;
    list.push({ name, label: typeof label === "string" && label.trim() ? label.trim().slice(0, 64) : name, world, x, y, z });
  }
  return { available, players: available ? list : [] };
}

/**
 * World (x, z) to centre the camera on so the player stands at the middle of the view: the renderer keeps its
 * centre on the y = 64 plane, so a player higher up is centred by the ground point under them on screen.
 */
export function playerCentre(view: Pick<MapView, "yaw" | "pitch">, player: Pick<MapPlayer, "x" | "y" | "z">): [number, number] {
  const axes = axesOf(view.yaw, view.pitch), [sx, sy] = screenOf(player.x, player.y, player.z, axes);
  return groundUnder(sx, sy, 64, axes);
}

/**
 * Draws the players of `world` that are on screen, without clearing (the plots go first): a dot at their feet
 * and their name above it; `selected` (a player's name) last, larger and ringed. Sizes follow the view's dpr.
 */
export function drawPlayers(context: CanvasRenderingContext2D, view: MapView, players: readonly MapPlayer[], world: string, selected: string | null) {
  const { width, height, dpr } = view, margin = 80 * dpr;
  const shown: { player: MapPlayer; x: number; y: number }[] = [];
  for (const player of players) {
    if (player.world !== world) continue;
    const [x, y] = toCanvas(view, player.x, player.y, player.z);
    if (x < -margin || y < -margin || x > width + margin || y > height + margin) continue;
    shown.push({ player, x, y });
  }
  if (!shown.length) return;
  // The selected player on top of the others.
  shown.sort((a, b) => (a.player.name === selected ? 1 : 0) - (b.player.name === selected ? 1 : 0) || a.y - b.y);
  context.font = `600 ${11 * dpr}px sans-serif`;
  context.textBaseline = "middle";
  for (const { player, x, y } of shown) {
    const chosen = player.name === selected, radius = (chosen ? 6 : 4.5) * dpr;
    context.beginPath();
    context.arc(x, y, radius, 0, Math.PI * 2);
    context.fillStyle = PLAYER_COLOR; context.fill();
    context.lineWidth = (chosen ? 2.5 : 1.5) * dpr; context.strokeStyle = "#ffffff"; context.stroke();
    if (chosen) { context.beginPath(); context.arc(x, y, radius + 4 * dpr, 0, Math.PI * 2); context.lineWidth = 1.5 * dpr; context.strokeStyle = PLAYER_COLOR; context.stroke(); }
    const text = player.label, textWidth = context.measureText(text).width, top = y - radius - 21 * dpr;
    context.fillStyle = chosen ? "rgba(225, 29, 72, 0.92)" : "rgba(17, 24, 39, 0.78)";
    context.fillRect(x - textWidth / 2 - 5 * dpr, top, textWidth + 10 * dpr, 17 * dpr);
    context.fillStyle = "#ffffff";
    context.fillText(text, x - textWidth / 2, top + 8.5 * dpr);
  }
}

/** Device pixels per screen unit for a /map link's Dynmap `zoom` (3, the links' usual, frames a plot): 2^(zoom - 2) CSS pixels. */
export function linkScale(zoom: number | undefined, dpr: number): number | undefined {
  if (zoom === undefined || !Number.isFinite(zoom)) return undefined;
  return Math.min(16, Math.max(1 / 32, 2 ** (Math.round(zoom) - 2))) * (dpr > 0 ? dpr : 1);
}
