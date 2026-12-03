"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { TileMapRenderer, type MapWorldInfo, type RendererStatus } from "@/lib/map-tiles/client/renderer";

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

  useEffect(() => {
    let cancelled = false;
    fetch("/api/map-tiles/worlds")
      .then(response => { if (!response.ok) throw new Error(String(response.status)); return response.json(); })
      .then((body: { worlds: WorldListing[] }) => {
        if (cancelled) return;
        setWorlds(body.worlds);
        const first = body.worlds.find(w => w.name === initialWorld) ?? body.worlds[0];
        setSelected(first?.name ?? null);
      })
      .catch(() => { if (!cancelled) setError("월드 목록을 불러오지 못했습니다."); });
    return () => { cancelled = true; };
  }, [initialWorld]);

  useEffect(() => {
    const canvas = canvasRef.current, world = worlds?.find(w => w.name === selected);
    if (!canvas || !world) return;
    try {
      rendererRef.current = new TileMapRenderer({ canvas, world, onStatus: setStatus });
    } catch (cause) {
      // e.g. no WebGL2: report from a microtask, not synchronously inside the effect.
      const message = cause instanceof Error ? cause.message : String(cause);
      queueMicrotask(() => setError(message));
    }
    return () => { rendererRef.current?.destroy(); rendererRef.current = null; };
  }, [worlds, selected]);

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
            value={selected ?? ""} onChange={event => setSelected(event.target.value)}>
            {worlds.map(world => <option key={world.name} value={world.name}>{world.title}</option>)}
          </select>
        )}
        <div className="ml-auto flex items-center gap-1">
          <button type="button" aria-label="왼쪽으로 회전 (Q)" title="왼쪽으로 회전 (Q)" className="h-7 w-7 rounded border border-neutral-700" onClick={() => rendererRef.current?.rotateBy(-1)}>⟲</button>
          <button type="button" aria-label="오른쪽으로 회전 (E)" title="오른쪽으로 회전 (E)" className="h-7 w-7 rounded border border-neutral-700" onClick={() => rendererRef.current?.rotateBy(1)}>⟳</button>
          <button type="button" aria-label="축소" className="h-7 w-7 rounded border border-neutral-700" onClick={() => rendererRef.current?.zoomBy(1 / 1.5)}>−</button>
          <button type="button" aria-label="확대" className="h-7 w-7 rounded border border-neutral-700" onClick={() => rendererRef.current?.zoomBy(1.5)}>+</button>
        </div>
      </header>
      <div className="relative min-h-0 flex-1">
        <canvas ref={canvasRef} tabIndex={0} aria-label="월드 지도 (드래그 이동, 휠 확대·축소, Q/E 회전)" className="block h-full w-full cursor-grab touch-none outline-none active:cursor-grabbing" />
        <div className="pointer-events-none absolute bottom-2 left-2 rounded bg-black/60 px-2 py-1 font-mono text-[11px] leading-5 text-neutral-200" data-testid="map-status">
          {error || status?.message ? <span className="text-red-300">{error ?? status?.message}</span> : !worlds ? "월드 목록 불러오는 중…"
            : worlds.length === 0 ? "볼 수 있는 월드가 없습니다."
            : status ? (
              <>
                <div>{status.phase === "loading" ? "블록 정보 불러오는 중…" : loadingText || "타일 없음"}</div>
                <div>단계 {status.band}{status.level ? ` (병합 ${2 ** status.level}×${2 ** status.level})` : ""} · 회전 {status.rotation * 90}° · 배율 {status.scale} · 중심 X {status.center.x} Z {status.center.z}</div>
                <div>받음 {status.downloadedKiB}KiB (구운 지도 {status.lodKiB}KiB · {LOD_LABEL[status.lod]}) · 텍스처 {status.textureMiB}MiB · 메시 {status.meshMiB}MiB · 굽기 {status.bakeMs}ms · 조립 {status.meshMs}ms · 프레임 {status.frameMs}ms</div>
              </>
            ) : null}
        </div>
      </div>
    </main>
  );
}
