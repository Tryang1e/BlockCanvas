"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Maximize, RefreshCw } from "lucide-react";
import type { TileMapRenderer } from "@/lib/map-tiles/client/renderer";
import { FREE_TURN_HINT, MapMoveButtons, mapButtonClass, mapProgress, useMapFullscreen, useTileRenderer, useTileWorldList, type RendererHandle } from "./tileMapShell";

/**
 * A world's map in the build dashboard's world detail on the tile renderer (BLOCKCANVAS_MAP_TILES=1), in place
 * of the Dynmap frame. The tile API decides who may read the world (owner, invited members, or anyone while it
 * is explore-shared) and lists it only once it has tiles; until then `fallback` (the Dynmap map) or a notice
 * stands in. It opens at the world border's centre and keeps its view across tab switches. The share page
 * (src/app/map/s/[token]) shows it too, with the link's token as `share`.
 */
export default function TileWorldMap({ world, x, z, title = "월드 지도", className = "h-[460px]", frameClassName = "", active = true, fallback = null, share = null }: {
  /** The world's folder name (mv_world). */
  world: string;
  /** Where the map opens (the world border's centre); without, the centre the tile list gives. */
  x?: number; z?: number;
  /** `className` sizes the map itself; `frameClassName` its outer frame (e.g. h-full with an h-full map, to fill a page). */
  title?: string; className?: string; frameClassName?: string; active?: boolean;
  /** Shown instead of the map when the tile list does not have this world (no tiles yet, or not readable). */
  fallback?: ReactNode;
  /** A share link's token: the map's requests carry it (anyone with the link may look around). */
  share?: string | null;
}) {
  const holderRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<RendererHandle | null>(null);
  const start = useRef({ x, z });
  const [attempt, setAttempt] = useState(0);
  const { worlds, failed } = useTileWorldList(active, attempt, share);
  const { notice, toggle: toggleFullscreen } = useMapFullscreen(holderRef);
  const tileWorld = worlds?.find(entry => entry.name === world) ?? null;

  useEffect(() => { start.current = { x, z }; }, [x, z]);
  /** A new map goes to the border centre; one coming back (tab opened again) keeps the view it was left with. */
  const onCreated = useCallback((restored: boolean) => {
    const { x: startX, z: startZ } = start.current;
    if (!restored && startX !== undefined && startZ !== undefined) rendererRef.current?.renderer.centerOn(startX, startZ);
  }, []);
  const { status, error } = useTileRenderer({ canvasRef, rendererRef, world: tileWorld, active, attempt, share, onCreated });

  if (worlds && !tileWorld && fallback) return <>{fallback}</>;

  const moveMap = (move: (map: TileMapRenderer) => void) => {
    const map = rendererRef.current?.renderer;
    if (map) move(map);
  };
  const recenter = () => {
    const map = rendererRef.current?.renderer;
    if (map && tileWorld) map.centerOn(x ?? tileWorld.center.x, z ?? tileWorld.center.z);
  };
  const ready = !!status && status.phase !== "error";
  const unavailable = !active ? "지도 탭을 열면 지도를 표시합니다."
    : failed ? "지도 목록을 불러오지 못했습니다. 새로고침 단추로 다시 시도해 주세요."
    : !worlds ? "지도를 준비하는 중…"
    : !tileWorld ? "이 월드의 지도는 아직 만들어지지 않았습니다."
    : error || status?.message || "";

  return <div className={`overflow-hidden rounded-2xl border border-neutral-200 bg-white${frameClassName ? ` ${frameClassName}` : ""}`}>
    <div ref={holderRef} className={`relative flex flex-col overflow-hidden bg-neutral-100 ${className}`} data-lenis-prevent>
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-neutral-200 bg-white px-3 py-2" role="group" aria-label="지도 도구" data-map-toolbar>
        <span className="mr-auto truncate text-xs font-semibold text-neutral-600">{title}</span>
        <MapMoveButtons ready={ready} free={!!status?.free} move={moveMap} onRecenter={recenter} recenterLabel="월드 중심으로 이동" />
        <button type="button" className={mapButtonClass} aria-label="지도 새로고침" title="지도 새로고침" disabled={!active} onClick={() => setAttempt(value => value + 1)}><RefreshCw size={14} /></button>
        <button type="button" className={mapButtonClass} aria-label="지도 전체 화면" title="지도 전체 화면" disabled={!active} onClick={() => void toggleFullscreen()}><Maximize size={14} /></button>
      </div>
      <div className="relative min-h-0 flex-1 bg-[#dfe6e2]">
        <canvas ref={canvasRef} tabIndex={0}
          className="absolute inset-0 block h-full w-full cursor-grab touch-none select-none outline-none active:cursor-grabbing focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-emerald-600"
          aria-label={`${title}. 드래그로 이동, 휠로 확대·축소, Q/E로 회전합니다. ${FREE_TURN_HINT}(휴대폰은 두 손가락으로 비틀기).`} />
        {unavailable && <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-6 text-center text-sm text-neutral-600" role={error || status?.message || failed ? "alert" : undefined}>
          <p className="max-w-sm rounded-lg bg-white/85 px-3 py-2">{unavailable}</p>
        </div>}
      </div>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-1 border-t border-neutral-200 bg-white px-3 py-2 text-[10px] text-neutral-500" data-map-status>
        <span>{notice || (active && tileWorld && !unavailable ? mapProgress(status) : active ? "" : "지도 대기 중")}{status?.notice && !unavailable ? <span className="text-amber-600"> · {status.notice}</span> : null}</span>
        <span className="[@media(pointer:coarse)]:hidden">드래그: 이동 · 휠: 확대·축소 · Q/E: 회전 · 가운데 버튼 드래그: 자유 회전</span>
        <span className="hidden [@media(pointer:coarse)]:inline">한 손가락: 이동 · 두 손가락: 확대·축소</span>
      </div>
    </div>
  </div>;
}
