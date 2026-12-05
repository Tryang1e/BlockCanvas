"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from "react";
import { Layers, Maximize, RefreshCw } from "lucide-react";
import { useNativeMapPlots } from "@/app/map/useNativeMapPlots";
import type { MapPlotOverlay, MapPlotSelection } from "@/lib/map-explorer";
import { PLOT_COLORS, PLOT_SURFACE_Y, drawPlots, plotAt, plotKey } from "@/lib/map-tiles/client/plots";
import {
  FOCUS_MAX_CSS_SCALE, LONG_PRESS_MS, afterSnapshot, isPlotMapWorld, markBought, marketCount, plotCenter, plotFitScale,
  pressDown, pressMove, pressSelects, withBoughtPlots, type BoughtPlot, type Press,
} from "@/lib/map-tiles/client/plot-map";
import type { MapView, TileMapRenderer } from "@/lib/map-tiles/client/renderer";
import { plotWorldOrder, plotWorldTitle } from "@/lib/plotWorlds";
import MapPlotContextMenu from "./MapPlotContextMenu";
import {
  FREE_TURN_HINT, MapMoveButtons, mapButtonClass, mapProgress, rememberPlotWorld, savedPlotWorld, useMapFullscreen, useTileRenderer, useTileWorldList,
  type RendererHandle,
} from "./tileMapShell";

type Purchase = (plotId: string, world: string) => Promise<{ success: boolean; message?: string; error?: string }>;
/**
 * A selection to centre on: the plot's bounds once the plot layer has them (fitted to the view), until then
 * the list's centre (x, z) at the current zoom. `placedAt`: when the map first went to the list's centre;
 * the bounds are waited for FOCUS_WAIT_MS from then. Dropped as soon as the user moves the map.
 */
type Focus = { world: string; plotId: string | null; x?: number; z?: number; placedAt: number | null };
/** What the overlay draws and clicks hit, for the renderer's frame callback and the input handlers. */
type OverlayState = { world: string; plots: readonly MapPlotOverlay[]; y: number | null; shown: boolean; selected: MapPlotOverlay | null };

const FOCUS_WAIT_MS = 15_000;
/** A keyboard menu (Enter, the menu key, Shift+F10) can be followed by the browser's contextmenu event: ignored this long. */
const KEYBOARD_MENU_MS = 1000;
const LEGEND = [["empty", "분양 가능"], ["owned", "소유 중"], ["auction", "판매 중"]] as const;

/**
 * The build dashboard's plot map on the tile renderer (BLOCKCANVAS_MAP_TILES=1), in place of the Dynmap
 * frame: public plot worlds with plot outlines (empty green, owned blue, for sale orange), the selected
 * plot outlined and centred, and the plot menu (MapPlotContextMenu: price, purchase with a confirmation
 * step, owner, members, manage) on a click, right click, long press or Enter.
 */
export default function TilePlotMap({
  world, plotId = null, x, z, focusKey, className = "h-[460px]", title = "플롯 지도", active = true,
  onMarketCount, onClaim, onBuyAuction, onManage, readOnly = false, balance = null,
}: {
  /** World of the selected plot (or the default plot world); shown again whenever `focusKey` changes. */
  world: string;
  /** The selected plot's id in `world`: outlined, and centred once the plot layer has its bounds. */
  plotId?: string | null;
  /** The selected plot's centre from the plot list, used until the plot layer has the plot's bounds. */
  x?: number; z?: number;
  /** Changes whenever the map should go to the selection again (a new selection, or the same one chosen again). */
  focusKey: string;
  className?: string; title?: string; active?: boolean;
  /** Empty plots for sale in the shown world; null while unknown (layer off or loading, failed, map closed). */
  onMarketCount?: (count: number | null) => void;
  onClaim: Purchase; onBuyAuction: Purchase;
  onManage?: (plotId: string, world: string) => void;
  readOnly?: boolean; balance?: number | null;
}) {
  const holderRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<RendererHandle | null>(null);
  const viewRef = useRef<MapView | null>(null);
  const focusRef = useRef<Focus | null>(null);
  const pressRef = useRef<Press | null>(null);
  const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const keyboardMenuAt = useRef(-Infinity);
  const overlayState = useRef<OverlayState>({ world: "", plots: [], y: null, shown: false, selected: null });

  // A world picked by hand: shown again on the next visit, unless a selected plot shows its own.
  const [chosenWorld, setChosenWorld] = useState<string | null>(() => {
    const picked = plotId ? null : savedPlotWorld();
    return picked && picked !== world && isPlotMapWorld(picked) ? picked : null;
  });
  const [plotsVisible, setPlotsVisible] = useState(true);
  const [menu, setMenu] = useState<MapPlotSelection | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [bought, setBought] = useState<ReadonlyMap<string, BoughtPlot>>(() => new Map());
  const { worlds: listed, failed: listFailed } = useTileWorldList(active, attempt);
  const { host: fullscreenHost, notice, toggle: toggleFullscreen } = useMapFullscreen(holderRef);

  // A new selection shows its world again (over a world picked by hand) and closes the menu; so does closing the tab.
  const [seen, setSeen] = useState({ focusKey, active });
  if (seen.focusKey !== focusKey || seen.active !== active) {
    setSeen({ focusKey, active });
    setMenu(null);
    if (seen.focusKey !== focusKey) setChosenWorld(null);
  }

  // Plot worlds only, in the dashboard's order.
  const worlds = useMemo(() => listed ? listed.filter(entry => isPlotMapWorld(entry.name)).sort((a, b) => plotWorldOrder(a.name) - plotWorldOrder(b.name)) : null, [listed]);
  const shownWorld = chosenWorld ?? world;
  const tileWorld = worlds?.find(entry => entry.name === shownWorld) ?? null;
  const plotY = isPlotMapWorld(shownWorld) ? PLOT_SURFACE_Y[shownWorld] : null;
  const plotsShown = plotsVisible && plotY !== null && !!tileWorld;
  const plotLayer = useNativeMapPlots(shownWorld, active && plotsShown);
  // Each new snapshot drops the bought plots it has caught up with (adjusted while rendering, not in an effect).
  const [snapshot, setSnapshot] = useState(plotLayer.plots);
  if (snapshot !== plotLayer.plots) {
    setSnapshot(plotLayer.plots);
    setBought(previous => afterSnapshot(previous, plotLayer.plots));
  }
  const plots = useMemo(() => withBoughtPlots(plotLayer.plots, bought), [plotLayer.plots, bought]);
  const menuKey = menu ? plotKey(menu.plot) : null;
  const focusPlot = plotId && shownWorld === world ? plots.find(plot => plot.id === plotId) ?? null : null;
  const highlighted = (menuKey ? plots.find(plot => plotKey(plot) === menuKey) : undefined) ?? focusPlot;
  const market = active && plotsShown && !plotLayer.loading && !plotLayer.error ? marketCount(plots) : null;

  const drawOverlay = useCallback(() => {
    const canvas = overlayRef.current, view = viewRef.current;
    if (!canvas) return;
    const { plots: shownPlots, y, shown, selected } = overlayState.current;
    // Hidden, or no map under it: no backing store at all (full resolution is ~33 MB at 4K).
    if (!shown || y === null || !view) { if (canvas.width || canvas.height) { canvas.width = 0; canvas.height = 0; } return; }
    if (canvas.width !== view.width || canvas.height !== view.height) { canvas.width = view.width; canvas.height = view.height; }
    const context = canvas.getContext("2d");
    if (context) drawPlots(context, view, shownPlots, y, selected);
  }, []);
  /** Each frame's view (null once the map has gone): the outlines follow it, and go with their map. */
  const onView = useCallback((view: MapView | null) => { viewRef.current = view; drawOverlay(); }, [drawOverlay]);

  /** Moves the map to the pending selection once its world is on screen: its bounds fitted, or the list's centre meanwhile. */
  const applyFocus = useCallback(() => {
    const focus = focusRef.current, map = rendererRef.current, canvas = canvasRef.current;
    if (!focus || !map || !canvas || map.world !== focus.world) return;
    const now = performance.now();
    if (focus.placedAt !== null && now - focus.placedAt > FOCUS_WAIT_MS) { focusRef.current = null; return; }
    const { plots: shownPlots, world: plotsWorld } = overlayState.current;
    const plot = focus.plotId && plotsWorld === focus.world ? shownPlots.find(entry => entry.id === focus.plotId) : undefined;
    if (plot) {
      const rect = canvas.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
      const [cx, cz] = plotCenter(plot);
      map.renderer.centerOn(cx, cz, plotFitScale(plot, rect.width * dpr, rect.height * dpr, FOCUS_MAX_CSS_SCALE * dpr));
      focusRef.current = null;
      return;
    }
    if (focus.placedAt === null) {
      focus.placedAt = now;
      if (focus.x !== undefined && focus.z !== undefined) map.renderer.centerOn(focus.x, focus.z);
    }
    if (!focus.plotId) focusRef.current = null;
  }, []);

  /** Opens the menu of the plot under a client point of the map (closes it where there is none); whether there was one. */
  const openAt = useCallback((clientX: number, clientY: number) => {
    const map = rendererRef.current, { plots: shownPlots, y, shown } = overlayState.current;
    if (!map || !shown || y === null) return false;
    const [wx, wz] = map.renderer.worldAt(clientX, clientY, y);
    const plot = plotAt(shownPlots, wx, wz);
    setMenu(plot ? { plot, clientX, clientY } : null);
    return !!plot;
  }, []);

  /** Closing the menu gives focus back to the map when it was in the menu (Esc, a finished purchase), not when the user clicked elsewhere. */
  const dismiss = useCallback(() => {
    setMenu(null);
    requestAnimationFrame(() => {
      const focused = document.activeElement;
      if (!focused || focused === document.body) canvasRef.current?.focus({ preventScroll: true });
    });
  }, []);

  useEffect(() => () => { if (longPressTimer.current) clearTimeout(longPressTimer.current); }, []);
  useEffect(() => { rememberPlotWorld(chosenWorld); }, [chosenWorld]);

  // A new selection (or the same one chosen again) moves the map to it once the map is open; runs before the
  // renderer's effect below. Coming back to the tab leaves the map where it was left.
  const focusedKey = useRef<string | null>(null);
  useEffect(() => {
    if (!active || focusedKey.current === focusKey) return;
    focusedKey.current = focusKey;
    focusRef.current = { world, plotId, x, z, placedAt: null };
    applyFocus();
  }, [active, focusKey, world, plotId, x, z, applyFocus]);

  useEffect(() => {
    overlayState.current = { world: shownWorld, plots, y: plotY, shown: plotsShown, selected: highlighted };
    drawOverlay();
    applyFocus(); // the snapshot may have brought the selected plot's bounds
  }, [shownWorld, plots, plotY, plotsShown, highlighted, drawOverlay, applyFocus]);

  // Made before its first frame goes to the pending selection: a deep link loads the plot's surroundings, not the world centre's.
  const { status, error: rendererError } = useTileRenderer({ canvasRef, rendererRef, world: tileWorld, active, attempt, onView, onCreated: applyFocus });

  useEffect(() => { onMarketCount?.(market); }, [onMarketCount, market]);

  const clearLongPress = () => {
    if (longPressTimer.current) { clearTimeout(longPressTimer.current); longPressTimer.current = null; }
  };
  const onPointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    focusRef.current = null; // the user is moving the map: a pending selection must not pull it back
    clearLongPress();
    const press = pressRef.current = pressDown(pressRef.current, event);
    // A finger or pen resting still opens the menu, as a right click does (phones have no right button).
    if (press && press.touch && event.isPrimary && plotsShown) {
      longPressTimer.current = setTimeout(() => {
        longPressTimer.current = null;
        if (pressRef.current !== press || press.moved || press.long) return;
        press.long = true;
        openAt(press.x, press.y);
      }, LONG_PRESS_MS);
    }
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => { if (pressMove(pressRef.current, event)) clearLongPress(); };
  const onClick = (event: ReactMouseEvent<HTMLCanvasElement>) => {
    const press = pressRef.current;
    pressRef.current = null;
    if (pressSelects(press, event.clientX, event.clientY)) openAt(event.clientX, event.clientY);
  };
  const onContextMenu = (event: ReactMouseEvent<HTMLCanvasElement>) => {
    if (!plotsShown) return; // nothing of ours to offer: the browser's own menu
    event.preventDefault();
    clearLongPress();
    if (performance.now() - keyboardMenuAt.current < KEYBOARD_MENU_MS) return;
    const press = pressRef.current;
    if (!pressSelects(press, event.clientX, event.clientY)) return; // a right-button drag, or the long press already opened it
    press.long = true; // a touch release may still click: not a second pick
    openAt(event.clientX, event.clientY);
  };
  /** Enter (or the menu key, Shift+F10) opens the menu of the plot at the centre of the view: the keyboard's click. */
  const onKeyDown = (event: ReactKeyboardEvent<HTMLCanvasElement>) => {
    if (event.key === "Enter" || event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) {
      if (!plotsShown) return;
      event.preventDefault();
      keyboardMenuAt.current = performance.now();
      const rect = event.currentTarget.getBoundingClientRect();
      openAt(rect.left + rect.width / 2, rect.top + rect.height / 2);
    } else if (event.key === "q" || event.key === "Q" || event.key === "e" || event.key === "E") {
      focusRef.current = null; // the renderer rotates on these
    }
  };

  /** A toolbar move (zoom, rotation): the user takes over, so a pending selection no longer pulls the map. */
  const moveMap = (move: (map: TileMapRenderer) => void) => {
    const map = rendererRef.current?.renderer;
    if (!map) return;
    focusRef.current = null;
    move(map);
  };
  const recenter = () => {
    const map = rendererRef.current?.renderer;
    if (!map) return;
    if (plotId && shownWorld === world) {
      focusRef.current = { world, plotId, x, z, placedAt: null };
      applyFocus();
    } else if (tileWorld) {
      focusRef.current = null;
      map.centerOn(tileWorld.center.x, tileWorld.center.z);
    }
  };
  const reload = () => {
    focusRef.current = null;
    setMenu(null);
    setAttempt(value => value + 1);
    plotLayer.refresh();
  };
  /** The purchase as PlotsView runs it; a success shows the plot as owned until the snapshot says so itself. */
  const purchase = (request: Purchase, from: MapPlotOverlay["status"]): Purchase => async (id, plotWorld) => {
    const result = await request(id, plotWorld);
    if (result.success) setBought(previous => markBought(previous, { world: plotWorld, id }, from));
    return result;
  };

  const ready = !!status && status.phase !== "error";
  const unavailable = !active ? "지도 탭을 열면 지도를 표시합니다."
    : listFailed ? "지도 목록을 불러오지 못했습니다. 새로고침 단추로 다시 시도해 주세요."
    : !worlds ? "지도를 준비하는 중…"
    : !tileWorld ? `${plotWorldTitle(shownWorld)} 지도는 아직 준비되지 않았습니다.${worlds.length ? " 위에서 다른 플롯 월드를 골라 주세요." : ""}`
    : rendererError || status?.message || "";
  const worldOptions = worlds ?? [];
  const missingWorld = !!worlds && !tileWorld;
  const recenterLabel = plotId && shownWorld === world ? "선택한 플롯으로 이동" : "월드 중심으로 이동";

  return <div className="overflow-hidden rounded-2xl border border-neutral-200 bg-white">
    <div ref={holderRef} className={`relative flex flex-col overflow-hidden bg-neutral-100 ${className}`} data-lenis-prevent>
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-neutral-200 bg-white px-3 py-2" role="group" aria-label="지도 도구" data-map-toolbar>
        <select aria-label="플롯 지도 월드" className={`${mapButtonClass} mr-auto max-w-full`} value={shownWorld} disabled={!active || !worlds}
          onChange={event => { focusRef.current = null; setMenu(null); setChosenWorld(event.target.value === world ? null : event.target.value); }}>
          {missingWorld && <option value={shownWorld} disabled>{plotWorldTitle(shownWorld)} (지도 없음)</option>}
          {!worlds && <option value={shownWorld}>{plotWorldTitle(shownWorld)}</option>}
          {worldOptions.map(entry => <option key={entry.name} value={entry.name}>{plotWorldTitle(entry.name)}</option>)}
        </select>
        <MapMoveButtons ready={ready} free={!!status?.free} move={moveMap} onRecenter={recenter} recenterLabel={recenterLabel} />
        <button type="button" className={mapButtonClass} aria-pressed={plotsVisible} disabled={!active || plotY === null} title="구매·점유 플롯 표시"
          onClick={() => { focusRef.current = null; setMenu(null); setPlotsVisible(visible => !visible); }}><Layers size={13} />플롯 {plotsVisible ? "켜짐" : "꺼짐"}</button>
        <button type="button" className={mapButtonClass} aria-label="지도 새로고침" title="지도 새로고침" disabled={!active} onClick={reload}><RefreshCw size={14} /></button>
        <button type="button" className={mapButtonClass} aria-label="지도 전체 화면" title="지도 전체 화면" disabled={!active} onClick={() => void toggleFullscreen()}><Maximize size={14} /></button>
      </div>
      <div className="relative min-h-0 flex-1 bg-[#dfe6e2]">
        <canvas ref={canvasRef} tabIndex={0}
          className="absolute inset-0 block h-full w-full cursor-grab touch-none select-none outline-none [-webkit-touch-callout:none] active:cursor-grabbing focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-emerald-600"
          aria-label={`${title}. 드래그로 이동, 휠로 확대·축소, Q/E로 회전합니다. ${FREE_TURN_HINT}(휴대폰은 두 손가락으로 비틀기). 플롯을 누르거나 우클릭하면(휴대폰은 길게 누르면) 플롯 메뉴가 열리고, Enter는 가운데 플롯의 메뉴를 엽니다.`}
          onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={clearLongPress} onPointerCancel={clearLongPress}
          onClick={onClick} onContextMenu={onContextMenu} onKeyDown={onKeyDown} onWheel={() => { focusRef.current = null; }} />
        <canvas ref={overlayRef} aria-hidden="true" className="pointer-events-none absolute inset-0 h-full w-full" />
        {unavailable && <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-6 text-center text-sm text-neutral-600" role={rendererError || status?.message || listFailed ? "alert" : undefined}>
          <p className="max-w-sm rounded-lg bg-white/85 px-3 py-2">{unavailable}</p>
        </div>}
        {plotsShown && !unavailable && <div className="pointer-events-none absolute left-2 top-2 flex max-w-[calc(100%-1rem)] flex-wrap items-center gap-x-3 gap-y-1 rounded-md bg-white/90 px-2 py-1 text-[11px] font-semibold text-neutral-700 shadow-sm">
          {plotLayer.error ? <span className="text-rose-600">{plotLayer.error}</span> : plotLayer.loading ? "플롯 정보를 불러오는 중…" : LEGEND.map(([key, label]) =>
            <span key={key} className="inline-flex items-center gap-1"><span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: PLOT_COLORS[key] }} />{label}</span>)}
        </div>}
      </div>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-1 border-t border-neutral-200 bg-white px-3 py-2 text-[10px] text-neutral-500" data-map-status>
        <span>{notice || (active && tileWorld && !unavailable ? mapProgress(status) : active ? "" : "지도 대기 중")}{status?.notice && !unavailable ? <span className="text-amber-600"> · {status.notice}</span> : null}</span>
        <span className="[@media(pointer:coarse)]:hidden">클릭·우클릭: 플롯 메뉴 · 휠: 확대·축소 · Q/E: 회전 · 가운데 버튼 드래그: 자유 회전</span>
        <span className="hidden [@media(pointer:coarse)]:inline">누르기·길게 누르기: 플롯 메뉴 · 두 손가락: 확대·축소</span>
      </div>
    </div>
    {menu && <MapPlotContextMenu key={plotKey(menu.plot)} selection={menu} onDismiss={dismiss} container={fullscreenHost}
      onClaim={purchase(onClaim, "empty")} onBuyAuction={purchase(onBuyAuction, "auction")} onManage={onManage} readOnly={readOnly} balance={balance} />}
  </div>;
}
