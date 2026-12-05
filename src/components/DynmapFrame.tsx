"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Crosshair, Layers, Maximize, Minus, Plus, RefreshCw, Users } from "lucide-react";
import { dynmapFrameUrl } from "@/lib/dynmap";
import { dynmapViewState, type DynmapControl, type DynmapLighting, type DynmapViewState } from "@/lib/dynmap-controls";

const PLOT_WORLDS = new Set(["plotworld", "plot_300", "plot_500", "plot_1000"]);
const buttonClass = "inline-flex h-8 min-w-8 items-center justify-center gap-1 rounded-lg border border-neutral-200 bg-white px-2 text-xs font-semibold text-neutral-600 hover:bg-neutral-50 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-emerald-600";

export default function DynmapFrame({ world, x, y = 64, z, zoom, map, title = "월드 지도", active = true, className = "h-full w-full", focusKey, plotWorldsOnly = false, showWorldSelector = false, showPlots = false, onMarketCount }: {
  world?: string; x?: number; y?: number; z?: number; zoom?: number; map?: string; title?: string; active?: boolean; className?: string;
  focusKey?: string | number; plotWorldsOnly?: boolean; showWorldSelector?: boolean; showPlots?: boolean; onMarketCount?: (count: number | null) => void;
}) {
  const holder = useRef<HTMLDivElement>(null);
  const iframe = useRef<HTMLIFrameElement>(null);
  const pendingFocus = useRef<DynmapControl | null>(null);
  const [view, setView] = useState<DynmapViewState | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [notice, setNotice] = useState("");
  // Focus/selection changes pan the current map; they do not download the iframe again.
  const [src, setSrc] = useState(() => dynmapFrameUrl({ world, x, y, z, zoom, map }));
  const ready = active && !!view;
  const send = useCallback((command: DynmapControl) => {
    iframe.current?.contentWindow?.postMessage({ __bc: "dynmap-control", ...command }, window.location.origin);
  }, []);

  useEffect(() => {
    const receive = (event: MessageEvent) => {
      if (event.origin !== window.location.origin || event.source !== iframe.current?.contentWindow) return;
      const next = dynmapViewState(event.data);
      if (next) setView(next);
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, []);

  useEffect(() => {
    if (!active) return;
    const focus: DynmapControl | null = world && Number.isFinite(x) && Number.isFinite(z)
      ? { action: "goto", world, x: x!, y, z: z! } : world ? { action: "world", world } : null;
    pendingFocus.current = focus;
    if (focus) send(focus);
  }, [world, x, y, z, focusKey, active, send]);

  const marketCount = active && showPlots && view?.plotsAvailable ? view.marketCount : null;
  useEffect(() => { onMarketCount?.(marketCount); }, [onMarketCount, marketCount]);

  const center = () => {
    if (!view) return;
    if (Number.isFinite(x) && Number.isFinite(z)) send({ action: "goto", world: world || view.world, x: x!, y, z: z! });
    else send({ action: "spawn", world: view.world });
  };
  const reload = () => {
    pendingFocus.current = null;
    const next = new URL(dynmapFrameUrl({ world: view?.world || world, x: view?.center.x ?? x, y: view?.center.y ?? y, z: view?.center.z ?? z, zoom: view?.zoom ?? zoom, map: view?.map ?? map }), window.location.origin);
    // Native bookmarks use surface/isometric differently. A running Dynmap has
    // already confirmed its real map name, so retain that exact view on refresh.
    if (view) next.searchParams.set("mapname", view.map);
    setSrc(next.pathname + next.search);
    setView(null); setAttempt(value => value + 1);
  };
  const fullscreen = async () => {
    try {
      if (document.fullscreenElement === holder.current) await document.exitFullscreen();
      else if (holder.current?.requestFullscreen) await holder.current.requestFullscreen();
      else setNotice("이 브라우저에서는 전체 화면을 지원하지 않습니다.");
    } catch { setNotice("전체 화면을 열지 못했습니다. 브라우저의 전체 화면 기능을 이용해 주세요."); }
  };
  const worlds = (view?.worlds || []).filter(entry => !plotWorldsOnly || PLOT_WORLDS.has(entry.name));

  return <div ref={holder} className={`relative flex flex-col overflow-hidden bg-neutral-100 ${className}`} data-lenis-prevent>
    <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-neutral-200 bg-white px-3 py-2" role="group" aria-label="지도 도구" data-dynmap-toolbar>
      {(showWorldSelector || plotWorldsOnly) && worlds.length ? <select aria-label={plotWorldsOnly ? "플롯 지도 월드" : "지도 월드"} className={`${buttonClass} mr-auto max-w-full`} value={view?.world} disabled={!ready} onChange={event => send({ action: "world", world: event.target.value })}>
        {worlds.map(entry => <option key={entry.name} value={entry.name}>{entry.title}</option>)}
      </select> : <span className="mr-auto truncate text-xs font-semibold text-neutral-600">{title} · Dynmap</span>}
      <button type="button" className={buttonClass} aria-label="지도 축소" title="지도 축소" disabled={!ready || view.zoom <= view.minZoom} onClick={() => send({ action: "zoom", delta: -1 })}><Minus size={14} /></button>
      <button type="button" className={buttonClass} aria-label="지도 확대" title="지도 확대" disabled={!ready || view.zoom >= view.maxZoom} onClick={() => send({ action: "zoom", delta: 1 })}><Plus size={14} /></button>
      <select className={buttonClass} aria-label="지도 시점" title="Dynmap에 생성된 시점만 표시합니다" value={view?.map || ""} disabled={!ready || view.maps.length < 2} onChange={event => send({ action: "map", map: event.target.value })}>
        {view ? view.maps.map(entry => <option key={entry.name} value={entry.name}>{entry.title || entry.name}</option>) : <option value="">지도 시점</option>}
      </select>
      <select className={buttonClass} aria-label="지도 조명" title={view?.lightingAvailable ? "지도 조명" : "이 지도에는 낮·밤 타일이 생성되어 있지 않습니다"} value={view?.lighting || "server"} disabled={!ready || !view.lightingAvailable} onChange={event => send({ action: "lighting", mode: event.target.value as DynmapLighting })}>
        <option value="server">서버 시간</option><option value="day">낮</option><option value="night">밤</option>
      </select>
      <button type="button" className={buttonClass} aria-label="선택한 월드 중심으로 이동" title="선택한 월드 중심으로 이동" disabled={!ready} onClick={center}><Crosshair size={14} /></button>
      {showPlots && <button type="button" className={buttonClass} aria-pressed={view?.plotsVisible ?? false} disabled={!ready || !view.plotsAvailable} title={view?.plotsAvailable ? "구매·점유 플롯 표시" : "이 지도에 저장된 플롯 마커가 없습니다"} onClick={() => send({ action: "plots", visible: !view?.plotsVisible })}><Layers size={13} />플롯 {view?.plotsVisible ? "켜짐" : "꺼짐"}</button>}
      <button type="button" className={buttonClass} aria-pressed={view?.playersVisible ?? false} disabled={!ready || !view.playersAvailable} onClick={() => send({ action: "players", visible: !view?.playersVisible })}><Users size={13} />플레이어</button>
      <button type="button" className={buttonClass} aria-label="지도 새로고침" title="지도 새로고침" disabled={!active} onClick={reload}><RefreshCw size={14} /></button>
      <button type="button" className={buttonClass} aria-label="지도 전체 화면" title="지도 전체 화면" disabled={!active} onClick={() => void fullscreen()}><Maximize size={14} /></button>
    </div>
    {/* The frame is pinned to the area, not sized by height: 100%: some places give the map only a
        min-height (the world detail), where a percentage height does not resolve and the iframe falls back
        to its default 150px. The area itself always gets the flexed height. */}
    <div className="relative min-h-0 flex-1">
      {active ? <iframe ref={iframe} key={attempt} src={src} title={title} className="absolute inset-0 h-full w-full border-0" referrerPolicy="same-origin" onLoad={() => {
        send({ action: "request-state" });
        if (pendingFocus.current) { send(pendingFocus.current); pendingFocus.current = null; }
      }} /> : <div className="absolute inset-0 flex items-center justify-center text-sm text-neutral-500">지도 탭을 열면 지도를 표시합니다.</div>}
    </div>
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-1 border-t border-neutral-200 bg-white px-3 py-2 text-[10px] text-neutral-500" role="status" data-dynmap-status>
      <span>{notice || (ready ? `X ${Math.round(view.center.x).toLocaleString("ko-KR")} · Z ${Math.round(view.center.z).toLocaleString("ko-KR")} · 드래그로 이동` : active ? "지도 연결 중…" : "지도 대기 중")}</span>
      <span>휠: 확대·축소</span>
    </div>
  </div>;
}
