"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from "react";
import Link from "next/link";
import { Layers, Maximize, RefreshCw, Users, X } from "lucide-react";
import DynmapFrame from "@/components/DynmapFrame";
import {
  FREE_TURN_HINT, MapMoveButtons, mapButtonClass, mapProgress, useMapFullscreen, useTileRenderer, useTileWorldList, type RendererHandle, type TileWorld,
} from "@/components/dashboard/tileMapShell";
import type { MapPlotOverlay } from "@/lib/map-explorer";
import { pressDown, pressMove, pressSelects, type Press } from "@/lib/map-tiles/client/plot-map";
import {
  PLAYER_COLOR, PLAYER_POLL_MS, PLAYER_STALE_MS, drawPlayers, linkScale, parsePlayers, playerCentre, type MapPlayer, type PlayerSnapshot,
} from "@/lib/map-tiles/client/players";
import { PLOT_COLORS, PLOT_SURFACE_Y, drawPlots, plotAt, plotKey } from "@/lib/map-tiles/client/plots";
import type { MapView, TileMapRenderer } from "@/lib/map-tiles/client/renderer";
import { plotWorldOrder, plotWorldTitle } from "@/lib/plotWorlds";
import { useNativeMapPlots } from "./useNativeMapPlots";

type Props = {
  /** A /map link's world, centre (x, y, z) and Dynmap zoom (src/app/map/page.tsx); `map` only goes to the Dynmap fallback. */
  world?: string; x?: number; y?: number; z?: number; zoom?: number; map?: string;
};
/** What the overlay draws and clicks hit, for the renderer's frame callback and the input handlers. */
type OverlayState = {
  world: string; plots: readonly MapPlotOverlay[]; plotY: number | null; plotsShown: boolean; selectedPlot: MapPlotOverlay | null;
  players: readonly MapPlayer[]; playersShown: boolean; followed: string | null;
};

const LEGEND = [["empty", "분양 가능"], ["owned", "소유 중"], ["auction", "판매 중"]] as const;
const ARROW_KEYS = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]);

/** The public plot worlds first (plotworld, then by size), then the viewer's own and invited worlds by title. */
function byWorldOrder(a: TileWorld, b: TileWorld) {
  return plotWorldOrder(a.name) - plotWorldOrder(b.name) || a.title.localeCompare(b.title, "ko") || a.name.localeCompare(b.name);
}

/**
 * Players online now (/api/map-tiles/players), asked for every PLAYER_POLL_MS while the page is shown and
 * `enabled` (not while Dynmap stands in). Null until the first answer, and for good once the server says the
 * tile map is off (404). After PLAYER_STALE_MS without an answer (failures, or the page hidden meanwhile)
 * nobody is shown rather than where they were.
 */
function useOnlinePlayers(enabled: boolean): PlayerSnapshot | null {
  const [snapshot, setSnapshot] = useState<PlayerSnapshot | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let timer: ReturnType<typeof setTimeout> | null = null, busy = false, stopped = false, answeredAt = 0;
    const controller = new AbortController();
    const quiet = () => { if (Date.now() - answeredAt > PLAYER_STALE_MS) setSnapshot(current => current && (current.players.length || current.available) ? { available: false, players: [] } : current); };
    const poll = async () => {
      timer = null;
      if (stopped || busy || document.visibilityState !== "visible") return; // a hidden page asks again when shown
      busy = true;
      try {
        const response = await fetch("/api/map-tiles/players", { cache: "no-store", signal: controller.signal });
        if (response.status === 404) { stopped = true; setSnapshot(null); return; }
        const parsed = response.ok ? parsePlayers(await response.json()) : null;
        if (parsed) { answeredAt = Date.now(); setSnapshot(parsed); } else quiet();
      } catch {
        if (controller.signal.aborted) return;
        quiet();
      } finally {
        busy = false;
        if (!stopped && !controller.signal.aborted && document.visibilityState === "visible") timer = setTimeout(poll, PLAYER_POLL_MS);
      }
    };
    const onVisibility = () => {
      if (document.visibilityState !== "visible" || stopped) return;
      quiet();
      if (!timer) void poll();
    };
    void poll();
    document.addEventListener("visibilitychange", onVisibility);
    return () => { stopped = true; if (timer) clearTimeout(timer); controller.abort(); document.removeEventListener("visibilitychange", onVisibility); };
  }, [enabled]);
  return snapshot;
}

/**
 * The /map page on the tile renderer (BLOCKCANVAS_MAP_TILES=1), in place of Dynmap: every world the viewer may
 * see that has tiles (the public plot worlds; one's own and invited worlds when signed in), the plot outlines
 * of the plot worlds, and the players online now in those worlds. A link to a world the tile list does not have
 * (no tiles yet, or not readable) shows Dynmap as before, and so does the page while the list is empty (no
 * world extracted yet, as while a new tile version is first written).
 */
export default function TileMapExplorer({ world: linkWorld, x, y, z, zoom, map }: Props) {
  const holderRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<RendererHandle | null>(null);
  const viewRef = useRef<MapView | null>(null);
  const pressRef = useRef<Press | null>(null);
  const overlayState = useRef<OverlayState>({ world: "", plots: [], plotY: null, plotsShown: false, selectedPlot: null, players: [], playersShown: false, followed: null });
  /** The link's place, applied once when its world's map is made (over the view saved for that world). */
  const linkFocus = useRef(linkWorld && x !== undefined && z !== undefined && Number.isFinite(x) && Number.isFinite(z)
    ? { world: linkWorld, x, y: y !== undefined && Number.isFinite(y) ? y : 64, z, zoom } : null);
  /** A player picked in the list in another world: centred on once that world's map is made. */
  const pendingPlayer = useRef<string | null>(null);
  const playersRef = useRef<readonly MapPlayer[]>([]);

  const [attempt, setAttempt] = useState(0);
  const { worlds, failed } = useTileWorldList(true, attempt);
  const ordered = useMemo(() => worlds ? [...worlds].sort(byWorldOrder) : null, [worlds]);
  const [picked, setPicked] = useState<string | null>(null);
  const linked = (linkWorld && ordered?.find(entry => entry.name === linkWorld)) || null;
  const shown = ordered ? (ordered.find(entry => entry.name === picked) ?? linked ?? ordered.find(entry => entry.name === "plotworld") ?? ordered[0] ?? null) : null;
  // Dynmap as before for a link to a world the tile list lacks, and while there is no tile map at all (none extracted yet).
  const dynmapOnly = !!ordered && picked === null && (ordered.length === 0 || (!!linkWorld && !linked));
  const { notice, toggle: toggleFullscreen } = useMapFullscreen(holderRef);

  const [plotsVisible, setPlotsVisible] = useState(true);
  const [selectedPlot, setSelectedPlot] = useState("");
  const plotY = shown && Object.prototype.hasOwnProperty.call(PLOT_SURFACE_Y, shown.name) ? PLOT_SURFACE_Y[shown.name] : null;
  const plotsShown = plotsVisible && plotY !== null;
  const plotLayer = useNativeMapPlots(shown?.name, plotsShown);
  const shownPlot = plotsShown ? plotLayer.plots.find(plot => plotKey(plot) === selectedPlot) ?? null : null;

  const snapshot = useOnlinePlayers(!dynmapOnly);
  const [playersVisible, setPlayersVisible] = useState(true);
  const [listOpen, setListOpen] = useState(false);
  const [followed, setFollowed] = useState<string | null>(null);
  const titles = useMemo(() => new Map((ordered ?? []).map(entry => [entry.name, entry.title])), [ordered]);
  // Only players in worlds this map can show.
  const players = useMemo(() => (snapshot?.players ?? []).filter(player => titles.has(player.world)), [snapshot, titles]);
  const followedPlayer = (followed && shown && players.find(player => player.name === followed && player.world === shown.name)) || null;

  const drawOverlay = useCallback(() => {
    const canvas = overlayRef.current, view = viewRef.current;
    if (!canvas) return;
    const state = overlayState.current;
    const plots = state.plotsShown && state.plotY !== null && state.plots.length > 0;
    const people = state.playersShown && state.players.some(player => player.world === state.world);
    // Nothing to draw, or no map under it (a world switch): no backing store at all (full resolution is ~33 MB at 4K).
    if (!view || (!plots && !people)) { if (canvas.width || canvas.height) { canvas.width = 0; canvas.height = 0; } return; }
    if (canvas.width !== view.width || canvas.height !== view.height) { canvas.width = view.width; canvas.height = view.height; }
    const context = canvas.getContext("2d");
    if (!context) return;
    if (plots) drawPlots(context, view, state.plots, state.plotY!, state.selectedPlot);
    else context.clearRect(0, 0, view.width, view.height);
    if (people) drawPlayers(context, view, state.players, state.world, state.followed);
  }, []);
  const onView = useCallback((view: MapView | null) => { viewRef.current = view; drawOverlay(); }, [drawOverlay]);
  useEffect(() => {
    overlayState.current = {
      world: shown?.name ?? "", plots: plotLayer.plots, plotY, plotsShown, selectedPlot: shownPlot,
      players, playersShown: playersVisible, followed: followedPlayer?.name ?? null,
    };
    playersRef.current = players;
    drawOverlay();
  }, [drawOverlay, shown, plotLayer.plots, plotY, plotsShown, shownPlot, players, playersVisible, followedPlayer]);

  /**
   * Puts `player` at the middle of the map, closer in when the map is far out (`closer`). The page's device
   * pixel ratio, not the view's: a map just made (a jump to another world) has drawn no frame to take it from.
   */
  const centreOnPlayer = useCallback((player: MapPlayer, closer: boolean) => {
    const map = rendererRef.current;
    if (!map || map.world !== player.world) return;
    const view = map.renderer.view(), [cx, cz] = playerCentre(view, player), dpr = window.devicePixelRatio || 1;
    map.renderer.centerOn(cx, cz, closer && view.scale < 2 * dpr ? 3 * dpr : undefined);
  }, []);

  /** A new map goes to the link's place (once) or to the player picked in another world; otherwise it keeps its saved view. */
  const onCreated = useCallback(() => {
    const map = rendererRef.current;
    if (!map) return;
    const focus = linkFocus.current;
    if (focus && focus.world === map.world) {
      linkFocus.current = null;
      const [cx, cz] = playerCentre(map.renderer.view(), focus);
      map.renderer.centerOn(cx, cz, linkScale(focus.zoom, window.devicePixelRatio || 1));
      return;
    }
    const name = pendingPlayer.current;
    pendingPlayer.current = null;
    const player = name ? playersRef.current.find(entry => entry.name === name && entry.world === map.world) : null;
    if (player) centreOnPlayer(player, true);
  }, [centreOnPlayer]);
  const { status, error } = useTileRenderer({ canvasRef, rendererRef, world: dynmapOnly ? null : shown, active: !dynmapOnly, attempt, onView, onCreated });

  // A followed player is kept in the middle as their position comes in (every PLAYER_POLL_MS).
  useEffect(() => { if (followedPlayer) centreOnPlayer(followedPlayer, false); }, [followedPlayer, centreOnPlayer]);

  const chooseWorld = (name: string) => { setPicked(name); setSelectedPlot(""); setFollowed(null); pendingPlayer.current = null; };
  const goToPlayer = (player: MapPlayer) => {
    setListOpen(false); setPlayersVisible(true); setSelectedPlot(""); setFollowed(player.name);
    if (player.world !== shown?.name) { pendingPlayer.current = player.name; setPicked(player.world); return; }
    centreOnPlayer(player, true);
  };
  // Zoom and turn buttons keep a followed player in the middle; going back to the world's centre leaves them.
  const moveMap = (move: (map: TileMapRenderer) => void) => {
    const map = rendererRef.current?.renderer;
    if (map) move(map);
  };
  const recenter = () => { if (shown) { setFollowed(null); moveMap(map => map.centerOn(shown.center.x, shown.center.z)); } };

  /** Selects the plot under a client point of the map, or closes the plot card where there is none. */
  const pickPlotAt = (clientX: number, clientY: number) => {
    const { plots, plotY: surface, plotsShown: on } = overlayState.current;
    const map = rendererRef.current?.renderer;
    if (!on || surface === null || !map) return;
    const [px, pz] = map.worldAt(clientX, clientY, surface);
    const plot = plotAt(plots, px, pz);
    setSelectedPlot(plot ? plotKey(plot) : "");
  };
  const onPointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => { pressRef.current = pressDown(pressRef.current, event); };
  const onPointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    // A drag pans the map away from a followed player: following ends (zooming with the wheel keeps it).
    if (pressMove(pressRef.current, event) && followed && (event.buttons & 1)) setFollowed(null);
  };
  const onClick = (event: ReactMouseEvent<HTMLCanvasElement>) => {
    const press = pressRef.current;
    pressRef.current = null;
    if (pressSelects(press, event.clientX, event.clientY)) pickPlotAt(event.clientX, event.clientY);
  };
  const onKeyDown = (event: ReactKeyboardEvent<HTMLCanvasElement>) => {
    if (ARROW_KEYS.has(event.key)) { setFollowed(null); return; }
    if (event.key !== "Enter" || !plotsShown) return;
    const rect = event.currentTarget.getBoundingClientRect();
    pickPlotAt(rect.left + rect.width / 2, rect.top + rect.height / 2);
  };
  const closePlot = () => { setSelectedPlot(""); canvasRef.current?.focus(); };

  const ready = !!status && status.phase !== "error";
  const unavailable = failed ? "지도 목록을 불러오지 못했습니다. 새로고침 단추로 다시 시도해 주세요."
    : !ordered ? "지도를 준비하는 중…"
    : !shown ? "볼 수 있는 월드 지도가 없습니다."
    : error || status?.message || "";
  const online = snapshot?.available ? players.length : null;
  const grouped = useMemo(() => {
    const groups = new Map<string, MapPlayer[]>();
    for (const player of players) groups.set(player.world, [...(groups.get(player.world) ?? []), player]);
    return [...groups.entries()].sort(([a], [b]) => (ordered?.findIndex(entry => entry.name === a) ?? 0) - (ordered?.findIndex(entry => entry.name === b) ?? 0));
  }, [players, ordered]);

  return (
    <main className="flex h-dvh min-h-[400px] flex-col bg-white">
      <header className="flex items-center justify-between border-b border-neutral-200 px-4 py-3 text-sm">
        <Link href="/" className="font-semibold">BlockCanvas</Link><span className="text-neutral-600">월드 지도</span>
      </header>
      {dynmapOnly ? (
        <DynmapFrame world={linkWorld} x={x} y={y} z={z} zoom={zoom} map={map} className="min-h-0 flex-1" showWorldSelector showPlots />
      ) : (
        <div ref={holderRef} className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-neutral-100" data-lenis-prevent
          onKeyDown={event => { if (event.key !== "Escape") return; if (listOpen) setListOpen(false); else if (shownPlot) closePlot(); }}>
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-neutral-200 bg-white px-3 py-2" role="group" aria-label="지도 도구">
            <select aria-label="월드 선택" className="h-8 max-w-[14rem] rounded-lg border border-neutral-200 bg-white px-2 text-xs font-semibold text-neutral-700"
              value={shown?.name ?? ""} disabled={!ordered?.length} onChange={event => chooseWorld(event.target.value)}>
              {!ordered?.length && <option value="">{ordered ? "월드 없음" : "불러오는 중…"}</option>}
              {ordered?.map(entry => <option key={entry.name} value={entry.name}>{entry.title}</option>)}
            </select>
            {plotY !== null && (
              <button type="button" className={`${mapButtonClass}${plotsVisible ? " border-emerald-300 bg-emerald-50 text-emerald-700" : ""}`} aria-pressed={plotsVisible}
                title="플롯 경계 표시" onClick={() => { setPlotsVisible(!plotsVisible); setSelectedPlot(""); }}><Layers size={14} />플롯</button>
            )}
            <button type="button" className={`${mapButtonClass}${playersVisible ? " border-rose-200 bg-rose-50 text-rose-700" : ""}`} aria-pressed={playersVisible}
              title="지도에 접속 중인 플레이어 표시" onClick={() => setPlayersVisible(!playersVisible)}>
              <span className="inline-block h-2.5 w-2.5 rounded-full border border-white" style={{ background: PLAYER_COLOR }} aria-hidden="true" />플레이어
            </button>
            <button type="button" className={mapButtonClass} aria-expanded={listOpen} aria-controls="map-player-list" title="접속 중인 플레이어 목록"
              disabled={snapshot === null} onClick={() => setListOpen(!listOpen)}>
              <Users size={14} />{online === null ? "접속 정보 없음" : `접속 중 ${online}명`}
            </button>
            <span className="ml-auto flex flex-wrap items-center gap-2">
              <MapMoveButtons ready={ready} free={!!status?.free} move={moveMap} onRecenter={recenter} recenterLabel="월드 중심으로 이동" />
              <button type="button" className={mapButtonClass} aria-label="지도 새로고침" title="지도 새로고침" onClick={() => setAttempt(value => value + 1)}><RefreshCw size={14} /></button>
              <button type="button" className={mapButtonClass} aria-label="지도 전체 화면" title="지도 전체 화면" onClick={() => void toggleFullscreen()}><Maximize size={14} /></button>
            </span>
          </div>
          <div className="relative min-h-0 flex-1 bg-[#dfe6e2]">
            <canvas ref={canvasRef} tabIndex={0}
              className="absolute inset-0 block h-full w-full cursor-grab touch-none select-none outline-none active:cursor-grabbing focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-emerald-600"
              aria-label={`${shown?.title ?? "월드"} 지도. 드래그로 이동, 휠로 확대·축소, Q/E로 회전합니다. ${FREE_TURN_HINT}(휴대폰은 두 손가락으로 비틀기).${plotsShown ? " Enter: 가운데 플롯 정보." : ""}`}
              onPointerDown={onPointerDown} onPointerMove={onPointerMove} onClick={onClick} onKeyDown={onKeyDown} />
            <canvas ref={overlayRef} aria-hidden="true" className="pointer-events-none absolute inset-0 h-full w-full" />
            {plotsShown && (
              <div className="pointer-events-none absolute left-2 top-2 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-white/90 px-2 py-1 text-[11px] text-neutral-700 shadow-sm" role="status">
                {plotLayer.error ? <span className="text-red-600">{plotLayer.error}</span> : plotLayer.loading ? "플롯 정보를 불러오는 중…"
                  : LEGEND.map(([key, label]) => <span key={key}><span className="mr-1 inline-block h-2.5 w-2.5 rounded-sm align-[-1px]" style={{ background: PLOT_COLORS[key] }} />{label}</span>)}
              </div>
            )}
            {listOpen && (
              <div id="map-player-list" role="region" aria-label="접속 중인 플레이어"
                className="absolute right-2 top-2 z-10 max-h-[min(70%,26rem)] w-64 max-w-[calc(100%-1rem)] overflow-y-auto rounded-xl border border-neutral-200 bg-white p-3 text-sm shadow-lg">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <strong className="text-neutral-800">{online === null ? "접속 정보 없음" : `접속 중 ${online}명`}</strong>
                  <button type="button" className="inline-flex h-6 w-6 items-center justify-center rounded hover:bg-neutral-100" aria-label="목록 닫기 (Esc)" title="닫기 (Esc)" onClick={() => setListOpen(false)}><X size={14} /></button>
                </div>
                {!snapshot?.available ? <p className="text-xs text-neutral-500">지금은 게임 서버에서 플레이어 위치를 받지 못하고 있어요. 잠시 뒤 다시 확인합니다.</p>
                  : !players.length ? <p className="text-xs text-neutral-500">볼 수 있는 월드에 접속 중인 플레이어가 없어요.</p>
                  : grouped.map(([world, list]) => (
                    <div key={world} className="mb-2 last:mb-0">
                      <p className="mb-1 text-[11px] font-semibold text-neutral-500">{titles.get(world) ?? plotWorldTitle(world)}</p>
                      <ul className="space-y-0.5">
                        {list.map(player => (
                          <li key={player.name}>
                            <button type="button" className="flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left hover:bg-neutral-50" onClick={() => goToPlayer(player)}
                              title={`${player.label} 위치로 이동하고 따라가기`}>
                              <span className="inline-block h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: PLAYER_COLOR }} aria-hidden="true" />
                              <span className="truncate">{player.label}</span>
                              {player.label !== player.name && <span className="truncate text-[11px] text-neutral-400">{player.name}</span>}
                              {followedPlayer?.name === player.name && <span className="ml-auto shrink-0 text-[11px] text-rose-600">따라가는 중</span>}
                            </button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                <p className="mt-2 text-[11px] text-neutral-400">위치는 {PLAYER_POLL_MS / 1000}초마다 바뀝니다. 숨김 상태인 플레이어는 보이지 않아요.</p>
              </div>
            )}
            {/* Always present, so screen readers announce the card when a plot is picked (focus stays on the map). */}
            <div aria-live="polite">
              {shownPlot && !listOpen && (
                <div role="region" aria-label="플롯 정보" className="absolute right-2 top-11 w-64 max-w-[calc(100%-1rem)] rounded-xl border border-neutral-200 bg-white p-3 text-sm shadow-lg sm:top-2">
                  <div className="mb-1 flex items-center justify-between gap-2">
                    <strong>플롯 {shownPlot.id}</strong>
                    <button type="button" className="inline-flex h-6 w-6 items-center justify-center rounded hover:bg-neutral-100" aria-label="플롯 정보 닫기 (Esc)" title="닫기 (Esc)" onClick={closePlot}><X size={14} /></button>
                  </div>
                  <p className="text-neutral-600">
                    {shownPlot.status === "empty" ? "분양 가능한 플롯" : shownPlot.status === "auction" ? "판매 중인 플롯" : "소유 중인 플롯"}
                    {shownPlot.owner && ` · ${shownPlot.owner}`}
                  </p>
                  {shownPlot.status !== "owned" && <p className="mt-1"><strong>{shownPlot.price.toLocaleString("ko-KR")} 코인</strong></p>}
                  <p className="mt-2 text-xs text-neutral-500">구매와 관리는 건축 대시보드의 플롯 지도에서 할 수 있어요.</p>
                </div>
              )}
            </div>
            {followedPlayer && !listOpen && (
              <div className="absolute bottom-2 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-full bg-white/95 px-3 py-1 text-xs text-neutral-700 shadow" role="status">
                <span className="inline-block h-2 w-2 rounded-full" style={{ background: PLAYER_COLOR }} aria-hidden="true" />
                {followedPlayer.label} 따라가는 중
                <button type="button" className="font-semibold text-rose-600 hover:underline" onClick={() => setFollowed(null)}>그만</button>
              </div>
            )}
            {unavailable && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-6 text-center text-sm text-neutral-600" role={error || status?.message || failed ? "alert" : undefined}>
                <p className="max-w-sm rounded-lg bg-white/85 px-3 py-2">{unavailable}</p>
              </div>
            )}
          </div>
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-1 border-t border-neutral-200 bg-white px-3 py-2 text-[10px] text-neutral-500" data-map-status>
            <span>{notice || (shown && !unavailable ? mapProgress(status) : "")}{status?.notice && !unavailable ? <span className="text-amber-600"> · {status.notice}</span> : null}</span>
            <span className="[@media(pointer:coarse)]:hidden">드래그: 이동 · 휠: 확대·축소 · Q/E: 회전 · 가운데 버튼 드래그: 자유 회전</span>
            <span className="hidden [@media(pointer:coarse)]:inline">한 손가락: 이동 · 두 손가락: 확대·축소</span>
          </div>
        </div>
      )}
    </main>
  );
}
