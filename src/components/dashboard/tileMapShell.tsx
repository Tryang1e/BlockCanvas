"use client";

// Shared parts of the dashboard maps on the tile renderer (TilePlotMap, TileWorldMap): the world list, one
// renderer per shown world with its view kept across tab switches, fullscreen, and the move buttons.
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { Compass, Crosshair, Minus, Plus, RotateCcw, RotateCw } from "lucide-react";
import { viewCenter } from "@/lib/map-tiles/client/plot-map";
import { TileMapRenderer, type MapView, type MapWorldInfo, type RendererStatus } from "@/lib/map-tiles/client/renderer";
import { fetchWithRetry } from "@/lib/map-tiles/client/retry";

/** A world of /api/map-tiles/worlds: one the viewer may read that has tiles. */
export type TileWorld = MapWorldInfo & { title: string; tiles: number };
export type RendererHandle = { world: string; renderer: TileMapRenderer };
/** Where a map was when it closed (tab switch) or another world was picked, to come back to (a free camera's angles too). */
type SavedView = { x: number; z: number; scale: number; rotation: number; yaw: number; pitch: number };

export const mapButtonClass = "inline-flex h-8 min-w-8 items-center justify-center gap-1 rounded-lg border border-neutral-200 bg-white px-2 text-xs font-semibold text-neutral-600 hover:bg-neutral-50 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-emerald-600";

/** The worlds with tiles the viewer may see: asked for when the map first opens, and again on a new `attempt` after a failure. */
export function useTileWorldList(active: boolean, attempt: number) {
  const [worlds, setWorlds] = useState<TileWorld[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!active || worlds) return;
    const controller = new AbortController();
    fetchWithRetry("/api/map-tiles/worlds", { signal: controller.signal })
      .then(response => { if (!response.ok) throw new Error(String(response.status)); return response.json(); })
      .then((body: { worlds: TileWorld[] }) => { setWorlds(body.worlds); setFailed(false); })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [active, worlds, attempt]);
  return { worlds, failed };
}

/**
 * One TileMapRenderer on `canvasRef` for `world` while `active`, made again on a new `attempt`. The view a
 * world's map had when it went (tab closed, another world shown) comes back with it.
 * - `onView` gets every frame's view, and null when the map goes.
 * - `onCreated` runs once the renderer exists and before its first frame (a pending selection moves it
 *   there); `restored` says whether a kept view was put back.
 * Both callbacks must be stable. The caller owns `rendererRef`, so its handlers can reach the renderer; this
 * hook's effect runs after the effects the caller declares before calling it.
 */
export function useTileRenderer({ canvasRef, rendererRef, world, active, attempt, onView, onCreated }: {
  canvasRef: RefObject<HTMLCanvasElement | null>;
  rendererRef: RefObject<RendererHandle | null>;
  world: TileWorld | null; active: boolean; attempt: number;
  onView?: (view: MapView | null) => void;
  onCreated?: (restored: boolean) => void;
}) {
  const savedViews = useRef(new Map<string, SavedView>());
  const [state, setState] = useState<{ key: string; status: RendererStatus | null; error: string } | null>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!active || !canvas || !world) return;
    const key = `${world.name}:${attempt}`;
    let renderer: TileMapRenderer;
    try {
      renderer = new TileMapRenderer({
        canvas, world,
        onStatus: next => setState({ key, status: next, error: "" }),
        onView: view => onView?.(view),
      });
    } catch (cause) {
      // e.g. no WebGL2: reported from a microtask, not synchronously inside the effect.
      const message = cause instanceof Error ? cause.message : String(cause);
      queueMicrotask(() => setState({ key, status: null, error: message }));
      return;
    }
    rendererRef.current = { world: world.name, renderer };
    const views = savedViews.current, saved = views.get(world.name);
    if (saved) {
      if (saved.rotation) renderer.rotateBy(saved.rotation);
      if (saved.yaw !== saved.rotation * 90 || saved.pitch !== 30) renderer.orbitTo(saved.yaw, saved.pitch, false);
      renderer.centerOn(saved.x, saved.z, saved.scale);
    }
    onCreated?.(!!saved);
    return () => {
      const view = renderer.view(), [cx, cz] = viewCenter(view);
      views.set(world.name, { x: cx, z: cz, scale: view.scale, rotation: view.rotation, yaw: view.yaw, pitch: view.pitch });
      renderer.destroy();
      rendererRef.current = null;
      onView?.(null);
    };
  }, [canvasRef, rendererRef, world, active, attempt, onView, onCreated]);
  const key = active && world ? `${world.name}:${attempt}` : "";
  const current = state?.key === key ? state : null;
  return { status: current?.status ?? null, error: current?.error ?? "" };
}

/** Fullscreen for the map element: the element while it is fullscreen (else null), a toggle, and why it failed. */
export function useMapFullscreen(holderRef: RefObject<HTMLElement | null>) {
  const [host, setHost] = useState<HTMLElement | null>(null);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    const sync = () => setHost(document.fullscreenElement === holderRef.current ? holderRef.current : null);
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, [holderRef]);
  const toggle = useCallback(async () => {
    try {
      if (document.fullscreenElement === holderRef.current) await document.exitFullscreen();
      else if (holderRef.current?.requestFullscreen) await holderRef.current.requestFullscreen();
      else setNotice("이 브라우저에서는 전체 화면을 지원하지 않습니다.");
    } catch { setNotice("전체 화면을 열지 못했습니다. 브라우저의 전체 화면 기능을 이용해 주세요."); }
  }, [holderRef]);
  return { host, notice, toggle };
}

/** The status bar's left text: connecting, drawing (tiles drawn / on screen), or where the map is and which way it looks. */
export function mapProgress(status: RendererStatus | null): string {
  if (!status || status.phase === "loading") return "지도 연결 중…";
  if (status.visible > status.baked) return `지도 그리는 중 ${status.baked}/${status.visible}`;
  const angle = status.free ? `${Math.round(status.yaw) % 360}°${Math.round(status.pitch) !== 30 ? ` · 기울기 ${Math.round(status.pitch)}°` : ""}` : `${status.rotation * 90}°`;
  return `X ${status.center.x.toLocaleString("ko-KR")} · Z ${status.center.z.toLocaleString("ko-KR")} · ${angle}`;
}

/** How to turn the map freely, for hints and titles. */
export const FREE_TURN_HINT = "가운데 버튼(또는 Alt)을 누른 채 끌면 자유롭게 돌리고 기울입니다";

/**
 * Zoom out / in, rotate left / right, back to the standard view (while turned freely), and back to the
 * centre; `move` runs a move on the map (and drops a pending selection).
 */
export function MapMoveButtons({ ready, free = false, move, onRecenter, recenterLabel }: {
  ready: boolean; free?: boolean; move: (action: (map: TileMapRenderer) => void) => void; onRecenter: () => void; recenterLabel: string;
}) {
  return <>
    <button type="button" className={mapButtonClass} aria-label="지도 축소" title="지도 축소" disabled={!ready} onClick={() => move(map => map.zoomBy(1 / 1.5))}><Minus size={14} /></button>
    <button type="button" className={mapButtonClass} aria-label="지도 확대" title="지도 확대" disabled={!ready} onClick={() => move(map => map.zoomBy(1.5))}><Plus size={14} /></button>
    <button type="button" className={mapButtonClass} aria-label="왼쪽으로 회전 (Q)" title={`왼쪽으로 회전 (Q) · ${FREE_TURN_HINT}`} disabled={!ready} onClick={() => move(map => map.rotateBy(-1))}><RotateCcw size={14} /></button>
    <button type="button" className={mapButtonClass} aria-label="오른쪽으로 회전 (E)" title={`오른쪽으로 회전 (E) · ${FREE_TURN_HINT}`} disabled={!ready} onClick={() => move(map => map.rotateBy(1))}><RotateCw size={14} /></button>
    {free && <button type="button" className={mapButtonClass} aria-label="기본 시점으로 (R)" title="기본 시점으로 (R)" disabled={!ready} onClick={() => move(map => map.resetOrbit())}><Compass size={14} /></button>}
    <button type="button" className={mapButtonClass} aria-label={recenterLabel} title={recenterLabel} disabled={!ready} onClick={onRecenter}><Crosshair size={14} /></button>
  </>;
}
