"use client";

import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import type { MapExplorerCommand, MapExplorerState, MapSnapshot, MapPlotOverlay, MapPlotSelection, MapPlayerSelection } from "@/lib/map-explorer";
import { clientMapRequests, type MapClientRequestLease } from "@/lib/native-map/client-request-queue";
import styles from "./map.module.css";

export type InitialMapLocation = { world?: string; x?: number; y?: number; z?: number; zoom?: number; map?: string; yaw?: number; pitch?: number; lighting?: "server" | "day" | "night" };
export interface NativeMapHandle { command: (command: MapExplorerCommand) => void }
type Camera = { world: string; x: number; y: number; z: number; zoom: number; players: boolean };
type Tile = { image: ImageBitmap | null; checkedAt: number; missing: boolean; error: boolean };
const REGION_SIZE = 512;
const MIN_ZOOM = 1;
const MAX_ZOOM = 7;
const clampZoom = (zoom: number) => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom));
const scaleFor = (zoom: number) => 2 ** (zoom - 3);

const NO_PLOTS: MapPlotOverlay[] = [];
const NativeMapCanvas = forwardRef<NativeMapHandle, {
  snapshot: MapSnapshot;
  initial: InitialMapLocation;
  onState: (state: MapExplorerState) => void;
  plots?: MapPlotOverlay[];
  onPlotSelect?: (selection: MapPlotSelection) => void;
  onPlayerSelect?: (selection: MapPlayerSelection) => void;
}>(function NativeMapCanvas({ snapshot, initial, onState, plots = NO_PLOTS, onPlotSelect, onPlayerSelect }, forwardedRef) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const holder = useRef<HTMLDivElement>(null);
  const requestedWorld = snapshot.worlds.find((world) => world.name === initial.world);
  const initialWorld = requestedWorld || snapshot.worlds[0];
  const useCoordinates = !initial.world || !!requestedWorld;
  const camera = useRef<Camera>({ world: initialWorld?.name || "", x: (useCoordinates ? initial.x : undefined) ?? initialWorld?.center.x ?? 0, y: (useCoordinates ? initial.y : undefined) ?? initialWorld?.center.y ?? 64, z: (useCoordinates ? initial.z : undefined) ?? initialWorld?.center.z ?? 0, zoom: clampZoom(initial.zoom ?? 3), players: true });
  const latest = useRef({ snapshot, onState, plots, onPlotSelect, onPlayerSelect });
  latest.current = { snapshot, onState, plots, onPlotSelect, onPlayerSelect };
  const dimensions = useRef({ width: 1, height: 1 });
  const minimumZoom = useRef(MIN_ZOOM);
  const tiles = useRef(new Map<string, Tile>());
  const active = useRef(new Map<string, AbortController>());
  const wanted = useRef(new Map<string, { world: string; x: number; z: number }>());
  const animation = useRef(0);
  const mounted = useRef(true);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pressStart = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const publishTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [tileStatus, setTileStatus] = useState("지형을 읽고 있습니다…");
  const pumpRef = useRef<() => void>(() => {});

  const publish = useCallback(() => {
    const view = camera.current;
    latest.current.onState({ world: view.world, map: "surface", worlds: latest.current.snapshot.worlds, players: latest.current.snapshot.players, center: { x: view.x, y: view.y, z: view.z }, zoom: view.zoom, minZoom: minimumZoom.current, maxZoom: MAX_ZOOM, playersVisible: view.players, playersAvailable: latest.current.snapshot.playersAvailable, lastUpdateAt: latest.current.snapshot.updatedAt });
  }, []);

  const paint = useCallback(() => {
    animation.current = 0;
    const context = canvas.current?.getContext("2d");
    if (!context) return;
    const { width, height } = dimensions.current;
    const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    context.fillStyle = "#dfe5d6"; context.fillRect(0, 0, width, height);
    const view = camera.current;
    let lowerBound = MIN_ZOOM;
    // Keep visible regions <=32 even on a 4K viewport; decoded images have a hard budget.
    while (lowerBound < MAX_ZOOM && (Math.ceil(width / (REGION_SIZE * scaleFor(lowerBound))) + 1) * (Math.ceil(height / (REGION_SIZE * scaleFor(lowerBound))) + 1) > 32) lowerBound++;
    minimumZoom.current = lowerBound;
    view.zoom = Math.max(view.zoom, lowerBound);
    const scale = scaleFor(view.zoom);
    const left = view.x - width / (2 * scale), top = view.z - height / (2 * scale);
    const firstX = Math.floor(left / REGION_SIZE), lastX = Math.floor((left + width / scale) / REGION_SIZE);
    const firstZ = Math.floor(top / REGION_SIZE), lastZ = Math.floor((top + height / scale) / REGION_SIZE);
    const nextWanted = new Map<string, { world: string; x: number; z: number }>();
    const size = REGION_SIZE * scale;
    context.imageSmoothingEnabled = scale < 1;
    let loaded = 0, missing = 0, failures = 0;
    for (let tz = firstZ; tz <= lastZ; tz++) for (let tx = firstX; tx <= lastX; tx++) {
      const key = `${view.world}:${tx}:${tz}`;
      nextWanted.set(key, { world: view.world, x: tx, z: tz });
      const tile = tiles.current.get(key);
      const sx = (tx * REGION_SIZE - left) * scale, sy = (tz * REGION_SIZE - top) * scale;
      if (tile?.image) { context.drawImage(tile.image, sx, sy, size, size); loaded++; }
      else {
        context.strokeStyle = "#c5cfba"; context.lineWidth = 1; context.strokeRect(sx, sy, size, size);
        if (tile?.missing) missing++;
        if (tile?.error) failures++;
      }
    }
    wanted.current = nextWanted;
    for (const plot of latest.current.plots) {
      if (plot.world !== view.world) continue;
      const sx = (plot.minX - left) * scale, sy = (plot.minZ - top) * scale;
      const pw = (plot.maxX - plot.minX) * scale, ph = (plot.maxZ - plot.minZ) * scale;
      if (sx > width || sy > height || sx + pw < 0 || sy + ph < 0) continue;
      const color = plot.status === "auction" ? "#f97316" : plot.status === "owned" ? "#3b82f6" : "#22a552";
      context.fillStyle = `${color}20`; context.fillRect(sx, sy, pw, ph);
      context.strokeStyle = color; context.lineWidth = 1.5; context.strokeRect(sx, sy, pw, ph);
      if (pw > 65 && ph > 40) {
        const label = plot.status === "auction" ? `${plot.id} · 판매중` : plot.status === "empty" ? `${plot.id} · 분양` : plot.id;
        context.font = "600 10px sans-serif";
        const tw = context.measureText(label).width;
        if (tw + 12 < pw) {
          context.fillStyle = "#fafbf7ed"; context.fillRect(sx + pw / 2 - tw / 2 - 4, sy + ph / 2 - 9, tw + 8, 17);
          context.fillStyle = "#243320"; context.fillText(label, sx + pw / 2 - tw / 2, sy + ph / 2 + 3);
        }
      }
    }
    // Let the two in-flight regions finish; cancel/requeue on every drag would flood server work.
    context.strokeStyle = "#ffffffa8"; context.lineWidth = 1;
    context.beginPath(); context.moveTo(width / 2 - 6, height / 2); context.lineTo(width / 2 + 6, height / 2); context.moveTo(width / 2, height / 2 - 6); context.lineTo(width / 2, height / 2 + 6); context.stroke();
    context.fillStyle = "#33432b"; context.font = "600 10px sans-serif"; context.fillText("N ↑", width - 54, height - 114);
    if (view.players) latest.current.snapshot.players.filter((player) => player.world === view.world).forEach((player) => {
      const sx = (player.x - left) * scale, sy = (player.z - top) * scale;
      if (sx < -60 || sy < -30 || sx > width + 60 || sy > height + 30) return;
      context.beginPath(); context.arc(sx, sy, 6, 0, 2 * Math.PI); context.fillStyle = "#ff424d"; context.fill(); context.strokeStyle = "white"; context.lineWidth = 2; context.stroke();
      context.font = "600 11px sans-serif"; const labelWidth = context.measureText(player.name).width;
      context.fillStyle = "#fafbf7ed"; context.fillRect(sx - labelWidth / 2 - 5, sy - 26, labelWidth + 10, 17);
      context.fillStyle = "#243320"; context.fillText(player.name, sx - labelWidth / 2, sy - 14);
    });
    const pending = nextWanted.size - loaded - missing - failures;
    setTileStatus(pending > 0 ? `지형 불러오는 중 · ${loaded + missing + failures}/${nextWanted.size}` : failures ? "일부 지형을 읽지 못했습니다. 자동으로 다시 시도합니다." : loaded === 0 ? "아직 생성되지 않은 지역입니다. 다른 위치로 이동해 보세요." : "");
    pumpRef.current();
  }, []);

  const redraw = useCallback(() => {
    if (!mounted.current) return;
    if (!animation.current) animation.current = window.requestAnimationFrame(paint);
    if (publishTimer.current) clearTimeout(publishTimer.current);
    publishTimer.current = setTimeout(publish, 80);
  }, [paint, publish]);

  const pump = useCallback(() => {
    if (!mounted.current) return;
    const now = Date.now();
    const candidates = [...wanted.current.entries()].sort(([, a], [, b]) => Math.hypot(a.x * REGION_SIZE + 256 - camera.current.x, a.z * REGION_SIZE + 256 - camera.current.z) - Math.hypot(b.x * REGION_SIZE + 256 - camera.current.x, b.z * REGION_SIZE + 256 - camera.current.z));
    for (const [key, tile] of candidates) {
      if (active.current.size >= 2) break;
      const cached = tiles.current.get(key);
      if (active.current.has(key) || (cached && now - cached.checkedAt < (cached.error ? 10_000 : 30_000))) continue;
      const controller = new AbortController(); active.current.set(key, controller);
      void (async () => {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(25_000)]);
        let lease: MapClientRequestLease | undefined;
        try {
          lease = await clientMapRequests.acquire("data", signal);
          if (!mounted.current || signal.aborted) return;
          const response = await fetch(`/api/map/tiles/${encodeURIComponent(tile.world)}/${tile.x}/${tile.z}`, { signal, cache: "no-store" });
          lease.observe(response);
          if (!mounted.current || signal.aborted) return;
          if (response.status === 403 || response.status === 404 || response.status === 204) {
            cached?.image?.close(); tiles.current.set(key, { image: null, checkedAt: Date.now(), missing: true, error: false });
          } else {
            if (!response.ok) throw new Error("tile unavailable");
            const bytes = await response.blob();
            lease.release(); lease = undefined;
            const image = await createImageBitmap(bytes);
            if (!mounted.current || signal.aborted || !latest.current.snapshot.worlds.some((world) => world.name === tile.world)) { image.close(); return; }
            cached?.image?.close(); tiles.current.set(key, { image, checkedAt: Date.now(), missing: false, error: false });
          }
          // At most 48 MiB of decoded RGBA; the visible-region limit leaves room to evict.
          if (tiles.current.size > 48) for (const [oldKey, oldTile] of tiles.current) {
            if (tiles.current.size <= 48) break;
            if (!wanted.current.has(oldKey)) { oldTile.image?.close(); tiles.current.delete(oldKey); }
          }
        } catch {
          if (!controller.signal.aborted && mounted.current) tiles.current.set(key, { image: tiles.current.get(key)?.image || null, checkedAt: Date.now(), missing: false, error: true });
        } finally { controller.abort(); lease?.release(); if (active.current.get(key) === controller) active.current.delete(key); redraw(); }
      })();
    }
  }, [redraw]);
  pumpRef.current = pump;

  const change = useCallback((update: Partial<Camera>) => { camera.current = { ...camera.current, ...update }; camera.current.x = Math.max(-30_000_000, Math.min(30_000_000, camera.current.x)); camera.current.z = Math.max(-30_000_000, Math.min(30_000_000, camera.current.z)); redraw(); }, [redraw]);
  const zoomAt = useCallback((zoom: number, px: number, py: number) => {
    const view = camera.current, { width, height } = dimensions.current;
    const nextZoom = Math.max(minimumZoom.current, clampZoom(zoom)), oldScale = scaleFor(view.zoom), nextScale = scaleFor(nextZoom);
    change({ zoom: nextZoom, x: view.x + (px - width / 2) / oldScale - (px - width / 2) / nextScale, z: view.z + (py - height / 2) / oldScale - (py - height / 2) / nextScale });
  }, [change]);

  const selectAt = useCallback((clientX: number, clientY: number) => {
    const bounds = canvas.current?.getBoundingClientRect();
    if (!bounds) return;
    const view = camera.current, scale = scaleFor(view.zoom);
    const x = view.x + (clientX - bounds.left - dimensions.current.width / 2) / scale;
    const z = view.z + (clientY - bounds.top - dimensions.current.height / 2) / scale;
    const current = latest.current;
    if (view.players && current.onPlayerSelect) {
      const player = current.snapshot.players.find((item) => item.world === view.world && Math.hypot(item.x - x, item.z - z) * scale <= 14);
      if (player) { current.onPlayerSelect({ player, clientX, clientY }); return; }
    }
    const plot = current.plots.find((item) => item.world === view.world && x >= item.minX && x < item.maxX && z >= item.minZ && z < item.maxZ);
    if (plot) current.onPlotSelect?.({ plot, clientX, clientY });
  }, []);

  useImperativeHandle(forwardedRef, () => ({ command(command) {
    const view = camera.current;
    const world = latest.current.snapshot.worlds.find((item) => item.name === (command.world || view.world));
    if (!world) return;
    switch (command.action) {
      case "world": change({ world: world.name, ...world.center }); break;
      case "spawn": change({ ...world.center }); break;
      case "zoom": change({ zoom: clampZoom(view.zoom + (command.delta || 0)) }); break;
      case "players": change({ players: command.visible ?? true }); break;
      case "goto": if (Number.isFinite(command.x) && Number.isFinite(command.z)) change({ world: world.name, x: command.x, y: command.y ?? world.center.y, z: command.z, zoom: clampZoom(command.zoom ?? view.zoom) }); break;
      case "sync": publish(); break;
    }
  } }), [change, publish]);

  useEffect(() => {
    mounted.current = true;
    const element = holder.current;
    if (!element) return;
    const requests = active.current, images = tiles.current;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect; dimensions.current = { width, height };
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      if (canvas.current) { canvas.current.width = Math.round(width * ratio); canvas.current.height = Math.round(height * ratio); }
      redraw();
    });
    observer.observe(element);
    const wheel = (event: WheelEvent) => {
      event.preventDefault(); const bounds = element.getBoundingClientRect();
      zoomAt(camera.current.zoom - Math.max(-.5, Math.min(.5, event.deltaY / 300)), event.clientX - bounds.left, event.clientY - bounds.top);
    };
    element.addEventListener("wheel", wheel, { passive: false });
    const timer = setInterval(redraw, 10_000);
    return () => {
      mounted.current = false; observer.disconnect(); element.removeEventListener("wheel", wheel); clearInterval(timer);
      cancelAnimationFrame(animation.current); animation.current = 0;
      if (publishTimer.current) clearTimeout(publishTimer.current);
      requests.forEach((request) => request.abort()); requests.clear();
      images.forEach((tile) => tile.image?.close()); images.clear();
    };
  }, [redraw, zoomAt]);

  useEffect(() => {
    if (!snapshot.worlds.some((world) => world.name === camera.current.world)) {
      const world = snapshot.worlds[0];
      if (world) change({ world: world.name, ...world.center });
    }
    const allowed = new Set(snapshot.worlds.map((world) => world.name));
    for (const [key, tile] of tiles.current) if (!allowed.has(key.split(":")[0])) { tile.image?.close(); tiles.current.delete(key); }
    redraw();
  }, [snapshot, plots, change, redraw]);

  return <div className={styles.nativeCanvas} ref={holder}>
    <canvas ref={canvas} tabIndex={0} aria-label="월드 지도. 드래그로 이동, 휠 또는 더블 클릭으로 확대합니다. 방향키로 이동, 더하기와 빼기로 확대 수준 변경, Enter로 중심의 플롯을 선택할 수 있습니다." onPointerDown={(event) => {
      if (event.button !== 0) return;
      event.currentTarget.focus({ preventScroll: true }); event.currentTarget.setPointerCapture(event.pointerId);
      pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pointers.current.size === 1) pressStart.current = { x: event.clientX, y: event.clientY, moved: false };
      else if (pressStart.current) pressStart.current.moved = true;
    }} onPointerUp={(event) => {
      if (pointers.current.has(event.pointerId) && pointers.current.size === 1 && pressStart.current && !pressStart.current.moved) selectAt(event.clientX, event.clientY);
      pointers.current.delete(event.pointerId);
      if (!pointers.current.size) pressStart.current = null;
    }} onPointerCancel={(event) => { pointers.current.delete(event.pointerId); pressStart.current = null; }} onLostPointerCapture={(event) => pointers.current.delete(event.pointerId)} onContextMenu={(event) => {
      if (latest.current.onPlotSelect || latest.current.onPlayerSelect) { event.preventDefault(); selectAt(event.clientX, event.clientY); }
    }} onPointerMove={(event) => {
      const old = pointers.current.get(event.pointerId); if (!old) return;
      if (pressStart.current && Math.hypot(event.clientX - pressStart.current.x, event.clientY - pressStart.current.y) > 5) pressStart.current.moved = true;
      const before = [...pointers.current.values()]; pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pointers.current.size === 1) { const scale = scaleFor(camera.current.zoom); change({ x: camera.current.x - (event.clientX - old.x) / scale, z: camera.current.z - (event.clientY - old.y) / scale }); }
      else {
        const after = [...pointers.current.values()], bounds = event.currentTarget.getBoundingClientRect();
        const oldDistance = Math.hypot(before[0].x - before[1].x, before[0].y - before[1].y), newDistance = Math.hypot(after[0].x - after[1].x, after[0].y - after[1].y);
        if (oldDistance > 0 && newDistance > 0) zoomAt(camera.current.zoom + Math.log2(newDistance / oldDistance), (after[0].x + after[1].x) / 2 - bounds.left, (after[0].y + after[1].y) / 2 - bounds.top);
      }
    }} onDoubleClick={(event) => { const bounds = event.currentTarget.getBoundingClientRect(); zoomAt(camera.current.zoom + 1, event.clientX - bounds.left, event.clientY - bounds.top); }} onKeyDown={(event) => {
      const step = 80 / scaleFor(camera.current.zoom);
      if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "+", "=", "-", "Enter"].includes(event.key)) event.preventDefault();
      if (event.key === "ArrowLeft") change({ x: camera.current.x - step });
      if (event.key === "ArrowRight") change({ x: camera.current.x + step });
      if (event.key === "ArrowUp") change({ z: camera.current.z - step });
      if (event.key === "ArrowDown") change({ z: camera.current.z + step });
      if (event.key === "+" || event.key === "=") change({ zoom: clampZoom(camera.current.zoom + 1) });
      if (event.key === "-") change({ zoom: clampZoom(camera.current.zoom - 1) });
      if (event.key === "Enter") { const bounds = event.currentTarget.getBoundingClientRect(); selectAt(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2); }
    }} />
    {tileStatus && <div className={styles.tileStatus} role="status">{tileStatus}</div>}
  </div>;
});

export default NativeMapCanvas;
