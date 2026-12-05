"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useNativeMapPlots } from "@/app/map/useNativeMapPlots";
import type { MapPlotOverlay } from "@/lib/map-explorer";
import { PLOT_SURFACE_Y, drawPlots, plotAt, plotKey } from "@/lib/map-tiles/client/plots";
import { TileMapRenderer, type MapView, type MapWorldInfo, type RendererStatus } from "@/lib/map-tiles/client/renderer";
import { fetchWithRetry } from "@/lib/map-tiles/client/retry";

type WorldListing = MapWorldInfo & { title: string; public: boolean; tiles: number };
/** Server-baked far views (scripts/map-lod.mjs): in use, only level-0 images (the bake lags behind), unused, not asked yet. */
const LOD_LABEL: Record<RendererStatus["lod"], string> = { on: "사용", stale: "갱신 대기", off: "안 씀", pending: "확인 전" };

export default function TileMapViewer({ initialWorld }: { initialWorld?: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<TileMapRenderer | null>(null);
  const [worlds, setWorlds] = useState<WorldListing[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [status, setStatus] = useState<RendererStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Plot layer (public plot worlds): outlines drawn on an overlay canvas in the renderer's frames (onView).
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const viewRef = useRef<MapView | null>(null);
  // The press a click ends: a drag (the pointer wandered further than `slop`) or a pinch (a second pointer) selects nothing.
  const pressRef = useRef<{ x: number; y: number; slop: number; moved: boolean } | null>(null);
  const [plotsVisible, setPlotsVisible] = useState(false);
  const [selectedPlot, setSelectedPlot] = useState("");
  const plotY = selected !== null && Object.prototype.hasOwnProperty.call(PLOT_SURFACE_Y, selected) ? PLOT_SURFACE_Y[selected] : null;
  const plotLayer = useNativeMapPlots(selected ?? undefined, plotsVisible && plotY !== null);
  const plotsShown = plotsVisible && plotY !== null;
  const shownPlot = plotsShown ? plotLayer.plots.find(plot => plotKey(plot) === selectedPlot) ?? null : null;
  // What the overlay draws and clicks hit, for the renderer's frame callback (kept current by the effect below).
  const overlayState = useRef<{ plots: MapPlotOverlay[]; plotY: number | null; shown: boolean; selected: MapPlotOverlay | null }>({ plots: [], plotY: null, shown: false, selected: null });

  const drawOverlay = useCallback(() => {
    const canvas = overlayRef.current, view = viewRef.current;
    if (!canvas) return;
    const { plots, plotY: y, shown, selected: chosen } = overlayState.current;
    // Hidden, or no map under it (a world switch): no backing store at all (full resolution is ~33 MB at 4K).
    if (!shown || y === null || !view) { if (canvas.width || canvas.height) { canvas.width = 0; canvas.height = 0; } return; }
    if (canvas.width !== view.width || canvas.height !== view.height) { canvas.width = view.width; canvas.height = view.height; }
    const context = canvas.getContext("2d");
    if (context) drawPlots(context, view, plots, y, chosen);
  }, []);
  useEffect(() => {
    overlayState.current = { plots: plotLayer.plots, plotY, shown: plotsShown, selected: shownPlot };
    drawOverlay();
  }, [drawOverlay, plotLayer.plots, plotY, plotsShown, shownPlot]);

  /** Selects the plot under a client point of the map, or closes the plot card where there is none. */
  const pickPlotAt = (clientX: number, clientY: number) => {
    const { plots, plotY: y, shown } = overlayState.current;
    if (!shown || y === null || !rendererRef.current) return;
    const [x, z] = rendererRef.current.worldAt(clientX, clientY, y);
    const plot = plotAt(plots, x, z);
    setSelectedPlot(plot ? plotKey(plot) : "");
  };
  const onMapPointerDown = (event: React.PointerEvent) => {
    // Touch taps wobble more than mouse clicks; a second finger turns the gesture into a pinch.
    if (event.isPrimary) pressRef.current = { x: event.clientX, y: event.clientY, slop: event.pointerType === "mouse" ? 5 : 12, moved: false };
    else if (pressRef.current) pressRef.current.moved = true;
  };
  const onMapPointerMove = (event: React.PointerEvent) => {
    const press = pressRef.current;
    if (press && !press.moved && event.isPrimary && Math.hypot(event.clientX - press.x, event.clientY - press.y) > press.slop) press.moved = true;
  };
  const onMapClick = (event: React.MouseEvent) => {
    const press = pressRef.current;
    pressRef.current = null;
    if (press && !press.moved && Math.hypot(event.clientX - press.x, event.clientY - press.y) <= press.slop) pickPlotAt(event.clientX, event.clientY);
  };
  /** Enter picks the plot at the centre of the view (the keyboard's click). */
  const onMapKeyDown = (event: React.KeyboardEvent<HTMLCanvasElement>) => {
    if (event.key !== "Enter" || !plotsShown) return;
    const rect = event.currentTarget.getBoundingClientRect();
    pickPlotAt(rect.left + rect.width / 2, rect.top + rect.height / 2);
  };
  /** Closes the plot card, back to the map (Q/E rotation and Enter work on the focused map). */
  const closePlot = () => { setSelectedPlot(""); canvasRef.current?.focus(); };

  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;
    // Tried again with back-off while the server refuses or fails (429/5xx): one refusal must not leave the page empty.
    fetchWithRetry("/api/map-tiles/worlds", { signal: controller.signal })
      .then(response => { if (!response.ok) throw new Error(String(response.status)); return response.json(); })
      .then((body: { worlds: WorldListing[] }) => {
        if (cancelled) return;
        setWorlds(body.worlds);
        const first = body.worlds.find(w => w.name === initialWorld) ?? body.worlds[0];
        setSelected(first?.name ?? null);
      })
      .catch(() => { if (!cancelled) setError("월드 목록을 불러오지 못했습니다. 잠시 뒤 새로고침해 주세요."); });
    return () => { cancelled = true; controller.abort(); };
  }, [initialWorld]);

  useEffect(() => {
    const canvas = canvasRef.current, world = worlds?.find(w => w.name === selected);
    if (!canvas || !world) return;
    try {
      rendererRef.current = new TileMapRenderer({ canvas, world, onStatus: setStatus, onView: view => { viewRef.current = view; drawOverlay(); } });
    } catch (cause) {
      // e.g. no WebGL2: report from a microtask, not synchronously inside the effect.
      const message = cause instanceof Error ? cause.message : String(cause);
      queueMicrotask(() => setError(message));
    }
    // The overlay goes with its map: the next world's first frame may be a while (or never, if its renderer fails).
    return () => { rendererRef.current?.destroy(); rendererRef.current = null; viewRef.current = null; drawOverlay(); };
  }, [worlds, selected, drawOverlay]);

  const loadingText = status && status.visible > 0
    ? `${status.baked}/${status.visible} ${status.level ? "묶음" : "타일"}${status.pendingFetch + status.pendingMesh + status.pendingBake ? ` · 받는 중 ${status.pendingFetch} · 조립 ${status.pendingMesh} · 굽기 ${status.pendingBake}` : ""}`
    : "";

  return (
    <main className="flex h-dvh min-h-[400px] flex-col bg-neutral-950 text-neutral-100">
      <header className="flex flex-wrap items-center gap-3 border-b border-neutral-800 px-4 py-2 text-sm">
        <Link href="/" className="font-semibold">BlockCanvas</Link>
        <span className="text-neutral-400">월드 지도 · 시험판</span>
        {worlds && worlds.length > 0 && (
          <select aria-label="월드 선택" className="rounded border border-neutral-700 bg-neutral-900 px-2 py-1"
            value={selected ?? ""} onChange={event => { setSelected(event.target.value); setSelectedPlot(""); }}>
            {worlds.map(world => <option key={world.name} value={world.name}>{world.title}</option>)}
          </select>
        )}
        <div className="ml-auto flex items-center gap-1">
          {plotY !== null && (
            <button type="button" aria-pressed={plotsVisible} title="플롯 경계 표시"
              className={`h-7 rounded border px-2 ${plotsVisible ? "border-emerald-500 bg-emerald-900/50" : "border-neutral-700"}`}
              onClick={() => { setPlotsVisible(!plotsVisible); setSelectedPlot(""); }}>플롯</button>
          )}
          <button type="button" aria-label="왼쪽으로 회전 (Q)" title="왼쪽으로 회전 (Q) · 가운데 버튼(또는 Alt) 드래그: 자유 회전" className="h-7 w-7 rounded border border-neutral-700" onClick={() => rendererRef.current?.rotateBy(-1)}>⟲</button>
          <button type="button" aria-label="오른쪽으로 회전 (E)" title="오른쪽으로 회전 (E) · 가운데 버튼(또는 Alt) 드래그: 자유 회전" className="h-7 w-7 rounded border border-neutral-700" onClick={() => rendererRef.current?.rotateBy(1)}>⟳</button>
          <button type="button" aria-label="위에서 보기 (W/S로 기울기)" aria-pressed={status?.free === true && status.pitch >= 89.5} title="위에서 보기 (W/S로 기울기)" className="h-7 rounded border border-neutral-700 px-2"
            onClick={() => { const map = rendererRef.current; if (!map) return; if (status?.free && status.pitch >= 89.5) map.resetOrbit(); else map.orbitTo(status?.yaw ?? 0, 90); }}>위</button>
          {status?.free && <button type="button" aria-label="기본 시점으로 (R)" title="기본 시점으로 (R)" className="h-7 rounded border border-neutral-700 px-2" onClick={() => rendererRef.current?.resetOrbit()}>기본</button>}
          <button type="button" aria-label="축소" className="h-7 w-7 rounded border border-neutral-700" onClick={() => rendererRef.current?.zoomBy(1 / 1.5)}>−</button>
          <button type="button" aria-label="확대" className="h-7 w-7 rounded border border-neutral-700" onClick={() => rendererRef.current?.zoomBy(1.5)}>+</button>
        </div>
      </header>
      <div className="relative min-h-0 flex-1" onKeyDown={event => { if (event.key === "Escape" && shownPlot) closePlot(); }}>
        <canvas ref={canvasRef} tabIndex={0} className="block h-full w-full cursor-grab touch-none outline-none active:cursor-grabbing"
          aria-label={`월드 지도 (드래그 이동, 휠 확대·축소, Q/E 회전, 가운데 버튼·Alt 드래그나 두 손가락 비틀기로 자유 회전, W/S 기울기, R 기본 시점${plotsShown ? ", Enter 가운데 플롯 정보" : ""})`}
          onPointerDown={onMapPointerDown} onPointerMove={onMapPointerMove} onClick={onMapClick} onKeyDown={onMapKeyDown} />
        <canvas ref={overlayRef} aria-hidden="true" className="pointer-events-none absolute inset-0 h-full w-full" />
        {plotsShown && (
          <div className="pointer-events-none absolute left-2 top-2 flex flex-wrap items-center gap-x-3 gap-y-1 rounded bg-black/60 px-2 py-1 text-xs text-neutral-200" role="status">
            {plotLayer.error ? <span className="text-red-300">{plotLayer.error}</span> : plotLayer.loading ? "플롯 정보를 불러오는 중…" : (
              <>
                <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-sm bg-[#22a552]" />분양 가능</span>
                <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-sm bg-[#3b82f6]" />소유 중</span>
                <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-sm bg-[#f97316]" />판매 중</span>
              </>
            )}
          </div>
        )}
        {/* Always present, so screen readers announce the card when a plot is picked (focus stays on the map). */}
        <div aria-live="polite">
          {shownPlot && (
            // Below the legend on narrow screens (both would share the top edge), beside it from sm up.
            <div role="region" aria-label="플롯 정보" className="absolute right-2 top-11 w-64 max-w-[calc(100%-1rem)] rounded-lg border border-neutral-700 bg-neutral-900/95 p-3 text-sm shadow-lg sm:top-2">
              <div className="mb-1 flex items-center justify-between gap-2">
                <strong>플롯 {shownPlot.id}</strong>
                <button type="button" aria-label="플롯 정보 닫기 (Esc)" title="닫기 (Esc)" className="h-6 w-6 rounded hover:bg-neutral-800" onClick={closePlot}>×</button>
              </div>
              <p className="text-neutral-300">
                {shownPlot.status === "empty" ? "분양 가능한 플롯" : shownPlot.status === "auction" ? "판매 중인 플롯" : "소유 중인 플롯"}
                {shownPlot.owner && ` · ${shownPlot.owner}`}
              </p>
              {shownPlot.status !== "owned" && <p className="mt-1"><strong>{shownPlot.price.toLocaleString("ko-KR")} 코인</strong></p>}
              <p className="mt-2 text-xs text-neutral-400">구매와 관리는 건축 대시보드의 플롯 지도에서 할 수 있어요.</p>
            </div>
          )}
        </div>
        <div className="pointer-events-none absolute bottom-2 left-2 rounded bg-black/60 px-2 py-1 font-mono text-[11px] leading-5 text-neutral-200" data-testid="map-status">
          {error || status?.message ? <span className="text-red-300">{error ?? status?.message}</span> : !worlds ? "월드 목록 불러오는 중…"
            : worlds.length === 0 ? "볼 수 있는 월드가 없습니다."
            : status ? (
              <>
                <div>{status.phase === "loading" ? "블록 정보 불러오는 중…" : loadingText || "타일 없음"}{status.notice ? <span className="text-amber-300"> · {status.notice}</span> : null}</div>
                <div>{status.free ? "자유 시점" : status.direct ? "직접 그리기" : `단계 ${status.band}${status.level ? ` (병합 ${2 ** status.level}×${2 ** status.level})` : ""}`} · 회전 {status.free ? Math.round(status.yaw) % 360 : status.rotation * 90}°{status.free ? ` · 기울기 ${Math.round(status.pitch)}°` : ""} · 배율 {status.scale} · 중심 X {status.center.x} Z {status.center.z}</div>
                <div>받음 {status.downloadedKiB}KiB (구운 지도 {status.lodKiB}KiB · {LOD_LABEL[status.lod]}) · 텍스처 {status.textureMiB}MiB · 메시 {status.meshMiB}MiB · 굽기 {status.bakeMs}ms · 조립 {status.meshMs}ms · 프레임 {status.frameMs}ms</div>
              </>
            ) : null}
        </div>
      </div>
    </main>
  );
}
