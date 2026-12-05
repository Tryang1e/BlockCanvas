"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import Link from "next/link";
import { ArrowLeft, ArrowUpRight, Bookmark, Check, ChevronRight, Compass, Copy, Crosshair, Globe2, Layers, LoaderCircle, MapPin, Maximize, Menu, Minus, Plus, RefreshCw, RotateCcw, RotateCw, Search, Share2, Trash2, Users, X } from "lucide-react";
import { mapExplorerVisibility, type MapExplorerCommand, type MapExplorerState, type MapSnapshot } from "@/lib/map-explorer";
import type { NativeMapHandle, InitialMapLocation } from "./NativeMapCanvas";
import NativeMap3D from "./NativeMap3D";
import { useNativeMapPlots } from "./useNativeMapPlots";
import { purgeRemovedMapWorlds } from "@/lib/native-map/browser-cache-authorization";
import { clientMapRequests, type MapClientRequestLease } from "@/lib/native-map/client-request-queue";
import styles from "./map.module.css";

type SavedPlace = { id: string; label: string; world: string; map: string; x: number; y: number; z: number; zoom: number; yaw?: number; pitch?: number; lighting?: "server" | "day" | "night" };
const STORAGE_KEY = "blockcanvas:map-places:v1";
const coordinate = (value: number) => Math.round(value).toLocaleString("ko-KR");
// Accept signed pitch and a complete turn; the renderer normalizes orbit angles.
const isSavedAngle = (angle: unknown) => angle === undefined || (typeof angle === "number" && Number.isFinite(angle) && angle >= -360 && angle <= 360);

function loadPlaces(raw: string): SavedPlace[] {
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    return value.filter((place): place is SavedPlace => place && typeof place.id === "string" && typeof place.label === "string" && typeof place.world === "string" && typeof place.map === "string" && [place.x, place.y, place.z, place.zoom].every(Number.isFinite)
      && [place.yaw, place.pitch].every(isSavedAngle)
      && (place.lighting === undefined || ["server", "day", "night"].includes(place.lighting))).slice(0, 50);
  } catch { return []; }
}

function subscribePlaces(listener: () => void) {
  window.addEventListener("storage", listener);
  window.addEventListener("blockcanvas-map-places", listener);
  return () => { window.removeEventListener("storage", listener); window.removeEventListener("blockcanvas-map-places", listener); };
}
function placesSnapshot() { try { return localStorage.getItem(STORAGE_KEY) || "[]"; } catch { return "[]"; } }
function subscribeMobile(listener: () => void) {
  const media = window.matchMedia("(max-width: 700px)");
  media.addEventListener("change", listener);
  return () => media.removeEventListener("change", listener);
}
const isMobile = () => window.matchMedia("(max-width: 700px)").matches;

export default function MapExplorer({ initialLocation }: { initialLocation: InitialMapLocation }) {
  const nativeMap = useRef<NativeMapHandle>(null);
  const shell = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const authorizedCatalog = useRef<MapSnapshot | null>(null);
  const [snapshot, setSnapshot] = useState<MapSnapshot | null>(null);
  const [connectionError, setConnectionError] = useState("");
  const [mapState, setMapState] = useState<MapExplorerState | null>(null);
  const [connection, setConnection] = useState<"loading" | "ready" | "error">("loading");
  const [attempt, setAttempt] = useState(0);
  const mobile = useSyncExternalStore(subscribeMobile, isMobile, () => false);
  const [panelPreference, setPanelOpen] = useState<boolean | null>(null);
  const panelOpen = panelPreference ?? !mobile;
  const [tab, setTab] = useState<"worlds" | "players" | "saved">("worlds");
  const [search, setSearch] = useState("");
  const [x, setX] = useState("");
  const [z, setZ] = useState("");
  const savedPlaces = useSyncExternalStore(subscribePlaces, placesSnapshot, () => "[]");
  const places = useMemo(() => loadPlaces(savedPlaces), [savedPlaces]);
  const [saveOpen, setSaveOpen] = useState(false);
  const [placeName, setPlaceName] = useState("");
  const [saveTarget, setSaveTarget] = useState<SavedPlace | null>(null);
  const [shareUrl, setShareUrl] = useState("");
  const [shareWorld, setShareWorld] = useState("");
  const [copied, setCopied] = useState(false);
  const [notice, setNotice] = useState("");
  const [playersVisible, setPlayersVisible] = useState(true);
  const [plotsVisible, setPlotsVisible] = useState(false);
  const [selectedPlotId, setSelectedPlotId] = useState("");
  const visible = useMemo(() => mapExplorerVisibility(snapshot, mapState?.world, places), [snapshot, mapState?.world, places]);
  const currentWorld = visible.currentWorld;
  const plotLayer = useNativeMapPlots(currentWorld?.name, plotsVisible);
  const selectedPlot = plotLayer.plots.find((plot) => plot.world === currentWorld?.name && `${plot.world}:${plot.id}` === selectedPlotId);
  const isPlotWorld = ["plotworld", "plot_300", "plot_500", "plot_1000"].includes(currentWorld?.name || "");
  const ready = connection === "ready" && !!mapState && !!currentWorld;
  const canRotate = ready && mapState?.map === "isometric";
  const currentMap = currentWorld?.maps.find((map) => map.name === mapState?.map);
  const showSave = saveOpen && visible.worlds.some(world => world.name === saveTarget?.world);
  const showShare = !!shareUrl && visible.worlds.some(world => world.name === shareWorld);
  const matches = (value: string) => value.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase());

  const send = useCallback((command: MapExplorerCommand) => nativeMap.current?.command(command), []);
  const receiveState = useCallback((state: MapExplorerState) => { setMapState(state); setConnection("ready"); setPlayersVisible(state.playersVisible ?? true); }, []);

  useEffect(() => {
    let canceled = false, running = false, firstResponse = true, lastSuccess = 0;
    const controller = new AbortController();
    const refresh = async () => {
      if (running) return;
      running = true;
      let denied = false;
      let lease: MapClientRequestLease | undefined, response: Response | undefined;
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]);
      try {
        lease = await clientMapRequests.acquire("control", signal);
        if (canceled || signal.aborted) return;
        response = await fetch("/api/map/worlds", { cache: "no-store", signal });
        lease.observe(response);
        denied = response.status === 401 || response.status === 403;
        if (!response.ok) throw new Error("월드 정보를 불러오지 못했습니다.");
        const data = await response.json() as MapSnapshot;
        if (!Array.isArray(data.worlds) || !Array.isArray(data.players)) throw new Error("월드 정보를 확인할 수 없습니다.");
        if (!data.worlds.length) { denied = true; throw new Error("현재 열 수 있는 월드가 없습니다. 로그인 상태와 월드 공개 설정을 확인해 주세요."); }
        if (!canceled) {
          void purgeRemovedMapWorlds(authorizedCatalog.current, data); authorizedCatalog.current = data;
          if (firstResponse && initialLocation.world && !data.worlds.some((world) => world.name === initialLocation.world)) setNotice("요청한 월드를 열 수 없어 이용 가능한 월드의 시작 위치로 이동했습니다.");
          firstResponse = false;
          lastSuccess = Date.now();
          setSnapshot(data); setConnectionError("");
        }
      } catch (error) {
        if (!canceled) {
          if (denied) { void purgeRemovedMapWorlds(authorizedCatalog.current, null); authorizedCatalog.current = null; }
          if (denied || !lastSuccess || Date.now() - lastSuccess >= 90_000) { setSnapshot(null); setMapState(null); setConnection("error"); }
          setConnectionError(error instanceof Error ? error.message : "지도 정보를 불러오지 못했습니다.");
        }
      } finally {
        if (response?.body && !response.bodyUsed) await response.body.cancel().catch(() => {});
        lease?.release(); running = false;
      }
    };
    void refresh();
    const resume = () => { if (!document.hidden) void refresh(); };
    document.addEventListener("visibilitychange", resume);
    const timer = setInterval(() => { if (!document.hidden) void refresh(); }, 5_000);
    return () => { canceled = true; controller.abort(); clearInterval(timer); document.removeEventListener("visibilitychange", resume); };
  }, [attempt, initialLocation.world]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 4500);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const selectWorld = (world: string) => {
    send({ action: "world", world });
    if (window.matchMedia("(max-width: 700px)").matches) setPanelOpen(false);
  };

  const goTo = (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    const nextX = Number(x), nextZ = Number(z);
    if (!x.trim() || !z.trim() || !Number.isFinite(nextX) || !Number.isFinite(nextZ) || Math.abs(nextX) > 30_000_000 || Math.abs(nextZ) > 30_000_000) {
      setNotice("X와 Z에 -30,000,000부터 30,000,000 사이의 좌표를 입력해 주세요.");
      return;
    }
    send({ action: "goto", world: mapState?.world, x: nextX, y: mapState?.center.y, z: nextZ });
    setNotice(`X ${coordinate(nextX)} · Z ${coordinate(nextZ)}로 이동했습니다.`);
    if (window.matchMedia("(max-width: 700px)").matches) setPanelOpen(false);
  };

  const persistPlaces = (next: SavedPlace[]) => {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)); window.dispatchEvent(new Event("blockcanvas-map-places")); return true; }
    catch { setNotice("브라우저 저장 공간을 사용할 수 없어 위치를 저장하지 못했습니다."); return false; }
  };

  const beginSave = () => {
    if (!mapState || !ready) return;
    setSaveTarget({ id: crypto.randomUUID(), label: "", world: mapState.world, map: mapState.map, ...mapState.center, zoom: mapState.zoom, yaw: mapState.yaw, pitch: mapState.pitch, lighting: mapState.lighting });
    setPlaceName(`${currentWorld?.title || mapState.world} · ${coordinate(mapState.center.x)}, ${coordinate(mapState.center.z)}`);
    setSaveOpen(true); setShareUrl("");
    setSelectedPlotId("");
  };

  const savePlace = (event: FormEvent) => {
    event.preventDefault();
    if (!saveTarget || !placeName.trim() || !visible.worlds.some(world => world.name === saveTarget.world)) return;
    if (places.length >= 50) { setNotice("위치는 최대 50개까지 저장할 수 있습니다."); return; }
    if (persistPlaces([{ ...saveTarget, label: placeName.trim().slice(0, 80) }, ...places])) {
      setSaveOpen(false); setNotice("이 브라우저에 위치를 저장했습니다.");
    }
  };

  const share = () => {
    if (!mapState || !ready) return;
    const url = new URL("/map", window.location.origin);
    Object.entries({ world: mapState.world, map: mapState.map, x: Math.round(mapState.center.x), y: Math.round(mapState.center.y), z: Math.round(mapState.center.z), zoom: mapState.zoom, yaw: mapState.yaw, pitch: mapState.pitch, lighting: mapState.lighting }).forEach(([key, value]) => { if (value !== undefined) url.searchParams.set(key, String(value)); });
    setShareUrl(url.href); setShareWorld(mapState.world); setCopied(false); setSaveOpen(false);
    setSelectedPlotId("");
  };

  const copyShare = async () => {
    if (!showShare) return;
    try { await navigator.clipboard.writeText(shareUrl); setCopied(true); }
    catch { setNotice("링크 입력란을 선택해 직접 복사해 주세요."); }
  };

  const fullscreen = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else if (shell.current?.requestFullscreen) await shell.current.requestFullscreen();
      else setNotice("이 브라우저에서는 전체 화면을 지원하지 않습니다.");
    } catch { setNotice("전체 화면을 열 수 없습니다. 브라우저의 전체 화면 기능을 이용해 주세요."); }
  };

  const retry = () => { setConnection("loading"); setMapState(null); setSnapshot(null); setAttempt((value) => value + 1); };

  return (
    <div className={styles.shell} ref={shell} data-lenis-prevent>
      <header className={styles.header}>
        <Link href="/" className={styles.brand} aria-label="BlockCanvas 홈으로">
          <span className={styles.brandMark}><Layers size={21} strokeWidth={2.5} /></span>
          <span>BLOCKCANVAS<span className={styles.brandCaption}>WORLD EXPLORER</span></span>
        </Link>
        <div className={styles.headerDivider} />
        <h1>월드 지도</h1>
        <div className={styles.connection} data-status={mapState?.updateFailed ? "error" : connection}><span />{connection === "ready" ? (mapState?.updateFailed ? "업데이트 지연" : "지도 연결됨") : connection === "error" ? "연결 확인 필요" : "지도 연결 중"}</div>
        <Link href="/" className={styles.homeLink}><ArrowLeft size={15} /> 사이트로 돌아가기</Link>
      </header>

      <main className={styles.workspace} aria-label="마인크래프트 월드 탐색">
        {snapshot && <NativeMap3D key={attempt} ref={nativeMap} snapshot={snapshot} initial={initialLocation} onState={receiveState} plots={plotLayer.plots} onPlotSelect={({ plot }) => { setSelectedPlotId(`${plot.world}:${plot.id}`); setSaveOpen(false); setShareUrl(""); }} />}
        {!ready && <div className={styles.connectionOverlay}>
          <div className={styles.connectionCard} role="status">
            <span className={styles.connectionIcon}>{connection === "loading" ? <LoaderCircle className={styles.spin} size={28} /> : <Globe2 size={28} />}</span>
            <span className={styles.eyebrow}>BLOCKCANVAS MAP</span>
            <h2>{connection === "loading" ? "세계를 펼치는 중입니다" : "지도에 연결하지 못했습니다"}</h2>
            <p>{connection === "loading" ? "월드 파일에서 지형을 읽고 있어요. 처음 여는 지역은 조금 더 걸릴 수 있습니다." : connectionError || "지도 정보를 불러오지 못했습니다. 잠시 후 다시 연결해 주세요."}</p>
            {connection === "error" && <button className={styles.primaryButton} onClick={retry}><RefreshCw size={16} /> 다시 연결</button>}
          </div>
        </div>}

        <div className={styles.panelAnchor}>
          <button className={styles.panelToggle} onClick={() => setPanelOpen(!panelOpen)} aria-expanded={panelOpen} aria-controls="map-explorer-panel"><Menu size={18} /><span>{panelOpen ? "탐색 닫기" : "월드 탐색"}</span>{!panelOpen && <ChevronRight size={15} />}</button>
          {panelOpen && <aside id="map-explorer-panel" className={styles.panel} aria-label="월드 탐색 패널">
            <div className={styles.panelHeading}><span className={styles.eyebrow}>EXPLORE YOUR WORLD</span><h2>어디로 떠나볼까요?</h2><p>함께 만든 세계를 한눈에.</p></div>
            <label className={styles.search}><Search size={17} /><input ref={searchInput} value={search} onChange={(event) => setSearch(event.target.value)} placeholder="월드, 플레이어, 저장한 위치 검색" aria-label="지도 항목 검색" />{search && <button onClick={() => { setSearch(""); searchInput.current?.focus(); }} aria-label="검색어 지우기"><X size={14} /></button>}</label>
            <div className={styles.tabs} role="tablist" aria-label="탐색 종류" onKeyDown={(event) => {
              const tabs = ["worlds", "players", "saved"] as const;
              const current = tabs.indexOf(tab);
              const index = event.key === "ArrowRight" ? (current + 1) % 3 : event.key === "ArrowLeft" ? (current + 2) % 3 : event.key === "Home" ? 0 : event.key === "End" ? 2 : -1;
              if (index < 0) return;
              event.preventDefault(); setTab(tabs[index]);
              event.currentTarget.querySelectorAll<HTMLButtonElement>("button")[index]?.focus();
            }}>
              {([ ["worlds", "월드", Globe2], ["players", "플레이어", Users], ["saved", "저장", Bookmark] ] as const).map(([value, label, Icon]) => <button key={value} role="tab" id={`map-tab-${value}`} tabIndex={tab === value ? 0 : -1} aria-selected={tab === value} aria-controls="map-items" onClick={() => setTab(value)}><Icon size={15} />{label}{value === "players" && <span>{visible.players.length}</span>}</button>)}
            </div>
            <div id="map-items" className={styles.items} role="tabpanel" aria-labelledby={`map-tab-${tab}`}>
              {tab === "worlds" && <>
                {visible.worlds.filter((world) => matches(`${world.name} ${world.title}`)).map((world) => <button className={styles.worldItem} key={world.name} onClick={() => selectWorld(world.name)} disabled={!ready} aria-pressed={mapState?.world === world.name}>
                  <span className={styles.worldIcon} data-kind={world.name.includes("nether") ? "nether" : world.name.includes("end") ? "end" : "world"}><Globe2 size={22} /></span>
                  <span className={styles.itemText}><strong>{world.title || world.name}</strong><small>{world.name} · {world.maps.length}개 시점</small></span>
                  {mapState?.world === world.name ? <span className={styles.activeDot} /> : <ArrowUpRight size={15} className={styles.muted} />}
                </button>)}
                {!visible.worlds.filter((world) => matches(`${world.name} ${world.title}`)).length && <p className={styles.empty}>{ready ? "검색된 월드가 없습니다." : "지도 연결 후 월드가 표시됩니다."}</p>}
              </>}
              {tab === "players" && <>
                {visible.players.filter((player) => matches(`${player.name} ${player.account}`)).map((player) => <button className={styles.playerItem} key={player.account} disabled={!ready} onClick={() => { send({ action: "goto", world: player.world, x: player.x, y: player.y, z: player.z }); setNotice(`${player.name}의 위치로 이동했습니다.`); if (window.matchMedia("(max-width: 700px)").matches) setPanelOpen(false); }}>
                  <span className={styles.playerAvatar}>{(player.name || player.account).slice(0, 2).toUpperCase()}</span><span className={styles.itemText}><strong>{player.name || player.account}</strong><small>{player.world} · {coordinate(player.x)}, {coordinate(player.z)}</small></span><Crosshair size={16} />
                </button>)}
                {!visible.players.filter((player) => matches(`${player.name} ${player.account}`)).length && <p className={styles.empty}>{search ? "검색된 플레이어가 없습니다." : "현재 지도에 표시되는 플레이어가 없습니다."}</p>}
                <p className={styles.panelNote}>{snapshot?.playersAvailable ? "공개된 위치만 표시합니다. 약 15초마다 갱신됩니다." : "플레이어 위치 연동을 기다리고 있습니다."}</p>
              </>}
              {tab === "saved" && <>
                {visible.places.filter((place) => matches(`${place.label} ${place.world}`)).map((place) => <div className={styles.savedItem} key={place.id}><button disabled={!ready} onClick={() => { if (!visible.worlds.some((world) => world.name === place.world)) return; send({ action: "goto", world: place.world, map: place.map, x: place.x, y: place.y, z: place.z, zoom: place.zoom, yaw: place.yaw, pitch: place.pitch }); send({ action: "lighting", mode: place.lighting ?? "server" }); if (window.matchMedia("(max-width: 700px)").matches) setPanelOpen(false); }}><MapPin size={18} /><span className={styles.itemText}><strong>{place.label}</strong><small>{place.world} · {coordinate(place.x)}, {coordinate(place.z)}</small></span></button><button className={styles.removePlace} aria-label={`${place.label} 삭제`} onClick={() => persistPlaces(places.filter((item) => item.id !== place.id))}><Trash2 size={14} /></button></div>)}
                {!visible.places.filter((place) => matches(`${place.label} ${place.world}`)).length && <div className={styles.empty}><Bookmark size={23} /><p>{search ? "검색된 저장 위치가 없습니다." : "현재 볼 수 있는 월드의 저장 위치가 없습니다."}</p></div>}
                <p className={styles.panelNote}>저장한 위치는 이 브라우저에서만 볼 수 있어요.</p>
              </>}
            </div>
            <form className={styles.coordinatesForm} onSubmit={goTo}>
              <label>좌표로 바로 이동<span>현재 월드</span></label>
              <div><label><span>X</span><input aria-label="이동할 X 좌표" inputMode="text" placeholder="0" value={x} onChange={(event) => setX(event.target.value)} /></label><label><span>Z</span><input aria-label="이동할 Z 좌표" inputMode="text" placeholder="0" value={z} onChange={(event) => setZ(event.target.value)} /></label><button type="submit" disabled={!ready} aria-label="입력한 좌표로 이동"><ChevronRight size={19} /></button></div>
            </form>
          </aside>}
        </div>

        <div className={styles.tools}>
          <div className={styles.toolGroup}><button title="확대" aria-label="지도 확대" disabled={!ready || (mapState ? mapState.zoom >= mapState.maxZoom : false)} onClick={() => send({ action: "zoom", delta: 1 })}><Plus size={20} /></button><span /><button title="축소" aria-label="지도 축소" disabled={!ready || (mapState ? mapState.zoom <= mapState.minZoom : false)} onClick={() => send({ action: "zoom", delta: -1 })}><Minus size={20} /></button></div>
          <div className={styles.toolGroup}><button title={mapState?.map === "surface" ? "회전은 3D 시점에서만 가능합니다" : "왼쪽으로 45° 회전"} aria-label="지도를 왼쪽으로 45도 회전" disabled={!canRotate} onClick={() => send({ action: "rotate", delta: -45 })}><RotateCcw size={18} /></button><span /><button title={mapState?.map === "surface" ? "회전은 3D 시점에서만 가능합니다" : "오른쪽으로 45° 회전"} aria-label="지도를 오른쪽으로 45도 회전" disabled={!canRotate} onClick={() => send({ action: "rotate", delta: 45 })}><RotateCw size={18} /></button></div>
          <div className={styles.toolGroup}><button title="월드 시작 위치" aria-label="월드 시작 위치로 이동" disabled={!ready} onClick={() => send({ action: "spawn" })}><Crosshair size={20} /></button><button title="플레이어 표시" aria-label="지도에 플레이어 표시" aria-pressed={playersVisible} disabled={!ready || !mapState?.playersAvailable} onClick={() => { setPlayersVisible(!playersVisible); send({ action: "players", visible: !playersVisible }); }}><Users size={20} /></button></div>
          <div className={styles.toolGroup}><button title="전체 화면" aria-label="전체 화면 전환" onClick={fullscreen}><Maximize size={19} /></button></div>
          {isPlotWorld && <div className={styles.toolGroup}><button title="플롯 경계 표시" aria-label="플롯 경계 표시" aria-pressed={plotsVisible} onClick={() => { setPlotsVisible(!plotsVisible); setSelectedPlotId(""); }}><Layers size={19} /></button></div>}
        </div>

        {plotsVisible && isPlotWorld && <div className={styles.plotLegend} role="status">{plotLayer.error || (plotLayer.loading ? "플롯 정보를 불러오는 중…" : "초록 · 분양 가능　파랑 · 소유 중　주황 · 판매 중")}</div>}

        {ready && <div className={styles.viewSelector}>
          <Layers size={16} /><label htmlFor="map-perspective">시점</label><select id="map-perspective" value={mapState.map} onChange={(event) => send({ action: "map", map: event.target.value })}>{currentWorld?.maps.map((map) => <option key={map.name} value={map.name}>{map.name === "surface" ? "2D 평면" : map.name === "isometric" ? "3D 입체" : map.title || map.name}</option>)}</select>
          <label htmlFor="map-lighting">조명</label><select id="map-lighting" value={mapState.lighting ?? "server"} onChange={(event) => send({ action: "lighting", mode: event.target.value as "server" | "day" | "night" })}><option value="server">{currentWorld?.time === undefined ? "서버 시간 대기" : "서버 시간"}</option><option value="day">낮</option><option value="night">밤</option></select>
        </div>}

        <div className={styles.bottomBar}>
          <div className={styles.location}><span className={styles.locationIcon}><Compass size={23} /></span><span><strong>{currentWorld?.title || "월드를 선택하세요"}</strong><small>{ready ? <><span>X <b>{coordinate(mapState.center.x)}</b></span><span>Z <b>{coordinate(mapState.center.z)}</b></span><span className={styles.mapLabel}>{currentMap?.title}</span></> : "월드의 중심에서 탐색을 시작하세요"}</small></span></div>
          <div className={styles.locationActions}><button disabled={!ready} onClick={beginSave} title="현재 위치 저장"><Bookmark size={17} /><span>위치 저장</span></button><button disabled={!ready} className={styles.shareButton} onClick={share} title="현재 위치 공유"><Share2 size={17} /><span>공유</span></button></div>
        </div>
        <span className={styles.attribution} title="이미 저장된 청크만 표시 · 새 지형 생성 없음 · 접속자가 없어도 탐색 가능 · 지형 변경은 월드 저장 후 반영">BlockCanvas Map · 휠: 확대·축소 · 휠 드래그: 3D에서만 회전</span>

        {selectedPlot && <div className={styles.popover} role="dialog" aria-label="플롯 정보" onKeyDown={(event) => { if (event.key === "Escape") setSelectedPlotId(""); }}>
          <div className={styles.popoverHeading}><strong>플롯 {selectedPlot.id}</strong><button autoFocus aria-label="플롯 정보 닫기" onClick={() => setSelectedPlotId("")}><X size={17} /></button></div>
          <p>{selectedPlot.status === "empty" ? "분양 가능한 플롯" : selectedPlot.status === "auction" ? "판매 중인 플롯" : "소유 중인 플롯"}{selectedPlot.owner && ` · ${selectedPlot.owner}`}</p>
          {selectedPlot.status !== "owned" && <p><strong>{selectedPlot.price.toLocaleString("ko-KR")} 코인</strong></p>}
          <p>구매와 관리는 건축 대시보드의 플롯 지도에서 할 수 있어요.</p>
        </div>}

        {(showSave || showShare) && <div className={styles.popover} role="dialog" aria-label={showSave ? "현재 위치 저장" : "지도 위치 공유"} onKeyDown={(event) => { if (event.key === "Escape") { setSaveOpen(false); setShareUrl(""); } }}><div className={styles.popoverHeading}><strong>{showSave ? "다시 오고 싶은 장소" : "이 풍경을 함께 보세요"}</strong><button aria-label="닫기" onClick={() => { setSaveOpen(false); setShareUrl(""); }}><X size={17} /></button></div>{showSave ? <form onSubmit={savePlace}><label htmlFor="place-name">장소 이름</label><input id="place-name" autoFocus value={placeName} onChange={(event) => setPlaceName(event.target.value)} maxLength={80} required /><p>현재 월드, 시점과 좌표를 이 브라우저에 저장합니다.</p><button type="submit" className={styles.primaryButton}><Bookmark size={15} /> 위치 저장</button></form> : <><p>현재 월드와 좌표, 확대 수준이 링크에 담깁니다.</p><input autoFocus aria-label="공유할 지도 링크" readOnly value={shareUrl} onFocus={(event) => event.target.select()} /><button className={styles.primaryButton} onClick={copyShare}>{copied ? <Check size={15} /> : <Copy size={15} />}{copied ? "복사했습니다" : "링크 복사"}</button></>}</div>}
        <div className={styles.toast} role="status" aria-live="polite" data-visible={!!notice}>{notice}</div>
      </main>
    </div>
  );
}
