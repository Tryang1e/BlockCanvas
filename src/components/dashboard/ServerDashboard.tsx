"use client";

import { useState, useEffect, useCallback, useRef, type ReactNode } from "react";
import { useGSAP } from "@gsap/react";
import gsap from "gsap";
import Image from "next/image";
import Link from "next/link";
import dynamic from "next/dynamic";
import CreatorSiteLink from "./CreatorSiteLink";
import {
  Plus,
  HardDrive,
  Globe,
  Users,
  Download,
  Map as MapIcon,
  ArrowUpRight,
  Clock,
  Loader2,
  ShieldAlert,
  Boxes,
  Calendar,
  Layers,
  Trash2,
  Power,
  PowerOff,
  LogOut,
  Archive,
  Pencil,
  Check,
  X,
  UserPlus,
  ChevronDown,
  Coins,
  Send,
  Ban,
  BookOpen,
  Sunrise,
  Sun,
  Sunset,
  Moon,
  CloudRain,
  CloudLightning,
  Lock,
  Ticket,
  RefreshCw,
  Copy,
  Link2,
  LogIn,
  Wifi,
  Search,
  type LucideIcon,
} from "lucide-react";
import { getMyWorlds, getInvitedWorlds, getWorldLive, setWorldGamerule, setWorldSetting, setWorldBorder, setWorldBorderCenter, setWorldBorderCenterToPlayer, backupWorld, duplicateWorld, deleteWorld, leaveWorld, restoreWorld, renameWorld, setWorldIcon, deactivateWorld, inviteWorldMember, kickWorldMember, setMemberPermission, transferWorld, acceptWorldTransfer, cancelWorldTransfer, getIncomingTransfers, setWorldExploreShare, teleportToWorld } from "@/app/actions/worlds";
import { getMyPlots, getInvitedPlots, getMyClaimInfo, getMyBalance, transferCoinsAction, setInviteBlock, getInviteBlock, getServerPresence } from "@/app/actions/minecraft";
import { formatBytes } from "@/lib/worldQuota";
import EmbeddedWorldMap from "./EmbeddedWorldMap";
import type { MapPlayerAction } from "./MapPlayerContextMenu";
import { worldIconSrc, WORLD_ICONS } from "@/lib/worldIcons";
import { PERM_KEYS, type MemberPerms } from "@/lib/worldPerms";
import UserSidebar from "@/components/layout/UserSidebar";
import PlotsView from "./PlotsView";
import SchematicsView from "./SchematicsView";
import BuildWorkspaceTabs from "./BuildWorkspaceTabs";
import workspaceStyles from "./BuildWorkspace.module.css";
import WorldCreateModal from "./WorldCreateModal";
import WorldHeightControl from "./WorldHeightControl";
import McAvatar, { McMemberChip } from "./McAvatar";
import { ConfirmModal, DuplicateWorldModal, DownloadModal, ExploreShareWarningModal, type ConfirmType, type DownloadBackup, type DownloadModalState } from "./WorldActionModals";
import { transferMultiplier } from "@/lib/transferEta";
import Toast, { type ToastMsg } from "./Toast";
import WorkspacePortal from "./WorkspacePortal";
import WorkspaceDialog from "./SchematicDialog";
import WorldActionDialog from "./WorldActionDialog";
import WorldMapShareDialog from "./WorldMapShareDialog";
import { useRevalidateOnFocus } from "./useRevalidateOnFocus";
import { useWorkspaceJump } from "./useWorkspaceJump";
import { recoverFromDeploySkew } from "@/lib/deploySkew";
import { WORLD_BORDER_CENTER_MAX, WORLD_BORDER_MAX, WORLD_BORDER_MIN, validateWorldBorderCenter } from "@/lib/worldBorder";
import worldDetailStyles from "./WorldDetail.module.css";
import { readWorldDrafts, writeWorldDrafts, type WorldDraft } from "@/lib/worldDrafts";
import { readWorldDownloadResume, worldDownloadResumeStorageKey, type WorldDownloadResume } from "@/lib/worldDownloadResume";

gsap.registerPlugin(useGSAP);

// 새 타일 지도(BLOCKCANVAS_MAP_TILES=1)의 월드 지도. 꺼져 있으면 불러오지 않는다(렌더러 코드가 번들에 실리지 않음).
const TileWorldMap = dynamic(() => import("./TileWorldMap"), {
  ssr: false,
  loading: () => <div className="overflow-hidden rounded-2xl border border-neutral-200 bg-white"><div className={`flex items-center justify-center bg-neutral-100 text-sm text-neutral-500 ${worldDetailStyles.mapFrame}`}>지도를 불러오는 중…</div></div>,
});

// 온보딩 카드의 "서버 주소 복사" — 미설정이면 복사 버튼 대신 위키(접속 가이드) 링크를 보여준다.
const MC_ADDRESS = process.env.NEXT_PUBLIC_MINECRAFT_SERVER_ADDRESS || "";
const WIKI_URL = "/wiki";
interface Member {
  uuid?: string;
  name: string;
  perms?: MemberPerms;
}
const PERM_LABELS: Record<string, string> = { edit: "편집", gamerule: "게임룰", backup: "백업", download: "다운로드", invite: "초대", kick: "추방" };
const PERM_DESC: Record<string, string> = { edit: "인게임 빌드", gamerule: "게임룰 변경", backup: "백업 생성", download: "월드 다운로드", invite: "멤버 초대", kick: "멤버 추방" };
interface World {
  id: string;
  name: string;
  icon: string | null;
  mvWorld: string | null;
  source: string;
  ownerName: string;
  generator: string;
  version: string | null;
  sizeBytes: number;
  border: number;
  borderCenterX: number;
  borderCenterZ: number;
  flags: Record<string, unknown>;
  trusted: Member[];
  myPerms?: MemberPerms;
  status: string;
  lastSaved: string | null;
  lastBackupAt: string | null;
  archivedAt: string | null;
  createdAt: string;
  backups: DownloadBackup[];
  owned: boolean;
  pendingTransfer?: { name: string } | null; // 소유권 양도 대기(받는 사람 닉)
  exploreShared?: boolean;    // 탐방 공유 ON 여부(소유자 토글)
  exploreSuspended?: boolean; // 관리자 정지 여부
}
interface IncomingTransfer {
  id: string;
  name: string;
  icon: string | null;
  version: string | null;
  sizeBytes: number;
  fromName: string; // 양도해준 사람
}
type WorldRequest = { kind: ConfirmType | "duplicate" | "explore"; world: World };
interface Quota {
  usedBytes: number;
  totalBytes: number | null;
  worldCount: number;
  worldBytes?: number; // 월드/스키매틱 공동 풀 분해 표시용
  schemBytes?: number;
  level?: number | null; // 일반 사용자만 숫자, 그 외 null
}
interface PlotLite {
  id: string;
  alias: string | null;
  world: string;
  ownerName?: string;
}

const FLAGS: { key: string; label: string }[] = [
  { key: "doMobSpawning", label: "몹 스폰 (Mob Spawn)" },
  { key: "doWeatherCycle", label: "날씨 (Weather)" },
  { key: "doDaylightCycle", label: "낮/밤 순환 (Daylight)" },
  { key: "doFireTick", label: "불 번짐 (Fire Tick)" },
  { key: "mobGriefing", label: "몹 그리핑 (Mob Griefing)" },
  { key: "doTileDrops", label: "블록 드롭 (Tile Drops)" },
  { key: "doTraderSpawning", label: "방랑상인 (Wandering Trader)" },
];
const DIFFICULTIES: { id: string; label: string }[] = [
  { id: "peaceful", label: "평화 (Peaceful)" },
  { id: "easy", label: "쉬움 (Easy)" },
  { id: "normal", label: "보통 (Normal)" },
  { id: "hard", label: "어려움 (Hard)" },
];
const GAMEMODES: { id: string; label: string }[] = [
  { id: "creative", label: "크리에이티브 (Creative)" },
  { id: "survival", label: "서바이벌 (Survival)" },
  { id: "adventure", label: "모험 (Adventure)" },
  { id: "spectator", label: "관전 (Spectator)" },
];
// 월드 시간 프리셋(틱) — /time set 표준값 + 노을. 낮/밤 순환(doDaylightCycle)이 꺼져 있으면 시간이 고정된다.
const TIME_PRESETS: { ticks: number; label: string; icon: typeof Sun }[] = [
  { ticks: 1000, label: "아침", icon: Sunrise },
  { ticks: 6000, label: "정오", icon: Sun },
  { ticks: 12500, label: "노을", icon: Sunset },
  { ticks: 13000, label: "밤", icon: Moon },
  { ticks: 18000, label: "자정", icon: Moon },
];
// 월드 날씨 — 바닐라 /weather 3값. 날씨 변화(doWeatherCycle)가 꺼져 있으면 날씨가 고정된다.
const WEATHER_PRESETS: { id: string; label: string; icon: typeof Sun }[] = [
  { id: "clear", label: "맑음", icon: Sun },
  { id: "rain", label: "비", icon: CloudRain },
  { id: "thunder", label: "천둥", icon: CloudLightning },
];

/** 마크 틱(0=06:00) → "HH:MM" 시계 표기. */
function ticksToClock(t: number): string {
  const total = ((t % 24000) + 24000) % 24000;
  const h = Math.floor(total / 1000 + 6) % 24;
  const m = Math.floor(((total % 1000) / 1000) * 60);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

function fmtDate(iso: string | null): string {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleDateString("ko-KR", { year: "numeric", month: "short", day: "numeric" });
  } catch {
    return "—";
  }
}

// ===== 초기 데이터(SSR 프리페치) — page.tsx 가 DB-only 5조회를 서버에서 병렬 실행해 넘긴다.
// 클라이언트 서버액션 큐는 직렬이라 마운트 후 5왕복이 그대로 지연이 되지만, 서버에서는 진짜 병렬이고
// 첫 HTML 에 목록이 이미 실려 온다. 코인/구매한도(마크 서버 HTTP)는 여전히 클라이언트에서 지연 로딩.
type WorldsRes = Awaited<ReturnType<typeof getMyWorlds>>;
type InvitedRes = Awaited<ReturnType<typeof getInvitedWorlds>>;
type PlotsRes = Awaited<ReturnType<typeof getMyPlots>>;
type InvitedPlotsRes = Awaited<ReturnType<typeof getInvitedPlots>>;
type TransfersRes = Awaited<ReturnType<typeof getIncomingTransfers>>;
export type ServerDashboardInitial = { wRes: WorldsRes; iRes: InvitedRes; pRes: PlotsRes; ipRes: InvitedPlotsRes; tRes: TransfersRes };

function mapOwnedWorlds(wRes: WorldsRes): World[] {
  return wRes.success ? wRes.worlds.map((w) => ({ ...w, owned: true })) : [];
}

function mapInvitedWorlds(iRes: InvitedRes): World[] {
  if (!iRes.success) return [];
  return iRes.worlds.map((w) => ({
    id: w.id,
    name: w.name,
    icon: w.icon ?? null,
    mvWorld: w.mvWorld ?? null,
    source: w.source ?? "basic",
    ownerName: w.ownerName,
    generator: w.generator,
    version: w.version ?? null,
    sizeBytes: w.sizeBytes ?? 0,
    border: w.border ?? 3000,
    borderCenterX: w.borderCenterX ?? 0,
    borderCenterZ: w.borderCenterZ ?? 0,
    flags: w.flags ?? {},
    trusted: (w.trusted as Member[]) ?? [],
    myPerms: w.myPerms,
    status: w.status,
    lastSaved: null,
    lastBackupAt: null,
    archivedAt: null,
    createdAt: w.createdAt ?? "",
    backups: [],
    owned: false,
  }));
}

function addDays(iso: string, days: number): string {
  try {
    return new Date(new Date(iso).getTime() + days * 86400000).toISOString();
  } catch {
    return iso;
  }
}

export default function ServerDashboard({
  userName,
  userHandle,
  avatarUrl,
  userRole,
  minecraftUsername,
  minecraftUuid,
  blockInvites,
  viewAs,
  readOnly = false,
  initial = null,
  mapTiles = false,
}: {
  userName: string;
  userHandle: string;
  avatarUrl: string;
  userRole: string;
  minecraftUsername: string;
  minecraftUuid?: string | null;
  blockInvites: boolean;
  // 어드민이 다른 유저의 건축 대시보드를 읽기 전용으로 조회할 때: 조회 대상 핸들 + 읽기 전용 플래그.
  viewAs?: string;
  readOnly?: boolean;
  // page.tsx SSR 프리페치(DB-only 5조회) — 있으면 첫 렌더부터 목록이 채워진 채 시작.
  initial?: ServerDashboardInitial | null;
  // 플롯 지도를 새 타일 지도로(서버 BLOCKCANVAS_MAP_TILES=1). 끄면 기존 Dynmap 지도.
  mapTiles?: boolean;
}) {
  // 등급 전송속도 배수(creator 이상 2배) — 업로드 페이싱·ETA 표시에 반영. 다운로드는 서버 라우트가 재적용(권위).
  const speedMult = transferMultiplier(userRole);
  const [worlds, setWorlds] = useState<World[]>(() => (initial ? mapOwnedWorlds(initial.wRes) : []));
  const [invited, setInvited] = useState<World[]>(() => (initial ? mapInvitedWorlds(initial.iRes) : []));
  const [plots, setPlots] = useState<PlotLite[]>(() => (initial?.pRes.success ? ((initial.pRes.plots as PlotLite[]) || []) : []));
  const [invitedPlots, setInvitedPlots] = useState<PlotLite[]>(() => (initial?.ipRes.success ? ((initial.ipRes.plots as PlotLite[]) || []) : []));
  const [incoming, setIncoming] = useState<IncomingTransfer[]>(() => (initial ? initial.tRes || [] : [])); // 나에게 양도 요청된 월드
  const [quota, setQuota] = useState<Quota | null>(() => (initial?.wRes.success ? initial.wRes.quota : null));
  const [quotaState, setQuotaState] = useState<string>(() => (initial?.wRes.success ? initial.wRes.quotaState || "ok" : "ok"));
  const [claimRemaining, setClaimRemaining] = useState<number | null>(null); // 플롯 구매 가능 횟수(남은 한도, -1=무제한)
  const [balance, setBalance] = useState<number | null>(null); // CMI 코인 잔액(null=경제 미연동/미연동계정)
  const [presenceInfo, setPresenceInfo] = useState<{ online: boolean; count: number } | null>(null); // 서버 프레즌스(하트비트, null=미수신→표시 생략)
  const [loading, setLoading] = useState(!initial); // 프리페치가 있으면 스켈레톤 없이 시작
  const [statsBusy, setStatsBusy] = useState(true); // 코인/구매한도(마크 서버 HTTP 의존) 별도 로딩 — 목록 렌더를 막지 않음
  const [loadError, setLoadError] = useState(() => (initial ? !initial.wRes.success || !initial.pRes.success : false)); // 핵심 조회(월드/플롯) 실패 — "월드 없음" 빈 상태와 구분해 재시도 유도
  const [invitedLoadError, setInvitedLoadError] = useState(() => !!initial && !initial.iRes.success);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null); // 마지막 성공 갱신 시각(신선도 표시)
  const [refreshing, setRefreshing] = useState(false); // 수동 새로고침 진행 표시

  const [view, setView] = useState<"plots" | "world" | "schematic">("plots");
  const [selectedWorldId, setSelectedWorldId] = useState<string | null>(null);
  const [urlReady, setUrlReady] = useState(false);
  const [schematicsVisited, setSchematicsVisited] = useState(false);
  const [worldListOpen, setWorldListOpen] = useState(false);
  const [worldSearch, setWorldSearch] = useState("");
  const [worldFilter, setWorldFilter] = useState<"all" | "owned" | "invited">("all");
  const worldContentRef = useRef<HTMLDivElement>(null);
  const worldSelectionJump = useRef<"workspace" | "selection" | null>(null);
  const jumpToWorld = useWorkspaceJump(view === "world");
  const mainScrollRef = useRef<HTMLElement>(null);
  const inviteSettingsRef = useRef<HTMLDetailsElement>(null);
  useGSAP(() => {
    const panel = mainScrollRef.current?.querySelector<HTMLElement>(`#build-panel-${view}`);
    if (!panel) return;
    const media = gsap.matchMedia();
    media.add("(prefers-reduced-motion: no-preference)", () => {
      // No transforms on panels: fixed menus must stay relative to the viewport.
      gsap.fromTo(panel, { opacity: 0 }, { opacity: 1, duration: 0.28, ease: "power2.out", clearProps: "opacity" });
    });
    return () => media.revert();
  }, { scope: mainScrollRef, dependencies: [view], revertOnUpdate: true });
  const switchView = (next: "plots" | "world" | "schematic") => {
    if (next === "schematic" && readOnly) return;
    if (next === "schematic") setSchematicsVisited(true);
    if (next === "world") {
      const nextWorldId = selectedWorldId ?? worlds[0]?.id ?? invited[0]?.id ?? null;
      setSelectedWorldId(nextWorldId);
      setWorldListOpen(false);
      worldSelectionJump.current = "workspace";
      if (view === "world" && !worldListOpen && nextWorldId === selectedWorldId) {
        worldSelectionJump.current = null;
        jumpToWorld(selected ? worldContentRef.current : document.getElementById("build-panel-world"), { align: "start", focus: false, highlight: false });
      }
    } else {
      worldSelectionJump.current = null;
    }
    setMessage(null);
    setView(next);
    if (next !== "world") mainScrollRef.current?.scrollTo({ top: 0 });
  };
  const [focusPlotId, setFocusPlotId] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [worldRequest, setWorldRequest] = useState<WorldRequest | null>(null);
  const [downloadTarget, setDownloadTarget] = useState<Pick<World, "id" | "name" | "status" | "backups" | "sizeBytes"> | null>(null);
  const [downloadOpen, setDownloadOpen] = useState(false);
  const [downloadSession, setDownloadSession] = useState(0);
  const [downloadState, setDownloadState] = useState<DownloadModalState | null>(null);
  const downloadResumeScope = `${userHandle}:${minecraftUuid ?? "unlinked"}`;
  const [initialDownloadResume, setInitialDownloadResume] = useState<WorldDownloadResume | null>(null);
  const [downloadRestoredScope, setDownloadRestoredScope] = useState<string | null>(null);
  const downloadRestoreReady = downloadRestoredScope === downloadResumeScope && !readOnly;
  useEffect(() => {
    const timer = setTimeout(() => {
      setInitialDownloadResume(null);
      setDownloadTarget(null);
      setDownloadState(null);
      setDownloadOpen(false);
      if (!readOnly) {
        try {
          const record = readWorldDownloadResume(sessionStorage.getItem(worldDownloadResumeStorageKey(downloadResumeScope)), downloadResumeScope);
          if (record) {
            setInitialDownloadResume(record);
            // The authenticated status endpoint validates access even if the world list is stale.
            setDownloadTarget({ id: record.worldId, name: record.worldName, status: "unknown", backups: [], sizeBytes: 0 });
            setDownloadState({ worldId: record.worldId, worldName: record.worldName, phase: "preparing", error: null, resume: record });
            setDownloadOpen(false);
          }
        } catch { /* The modal reports persistence availability before starting a new request. */ }
      }
      setDownloadRestoredScope(downloadResumeScope);
    }, 0);
    return () => clearTimeout(timer);
  }, [downloadResumeScope, readOnly]);
  const downloadPending = !!downloadState && (["preparing", "checking-height", "ready", "review"].includes(downloadState.phase)
    || downloadState.phase === "error" && !!downloadState.resume && !!downloadState.resumeRetryable);
  const downloadRunning = !!downloadState && ["preparing", "checking-height"].includes(downloadState.phase);
  const downloadProtected = !!downloadState?.resume && !downloadState.persistenceError;
  const downloadNeedsLeaveWarning = downloadPending && !downloadProtected;
  const openDownload = (world: World) => {
    if (!downloadRestoreReady) return;
    if (!downloadPending || !downloadTarget) {
      setDownloadTarget(world);
      setDownloadSession(session => session + 1);
      setDownloadState(null);
      setInitialDownloadResume(null);
    }
    setDownloadOpen(true);
  };
  const dismissDownloadTask = () => {
    try { sessionStorage.removeItem(worldDownloadResumeStorageKey(downloadResumeScope)); } catch { /* Clear the visible task even if storage is unavailable. */ }
    setDownloadTarget(null);
    setDownloadState(null);
    setInitialDownloadResume(null);
  };
  const [duplicateError, setDuplicateError] = useState<string | null>(null);
  const confirmType = worldRequest && ["backup", "deactivate", "delete"].includes(worldRequest.kind) ? worldRequest.kind as ConfirmType : null;
  const [busy, setBusy] = useState(false);
  const worldMutationRef = useRef(false);
  const worldMutationEpoch = useRef(0);
  const liveRequests = useRef(new Set<string>());
  const [worldDrafts, setWorldDrafts] = useState<Record<string, WorldDraft>>({});
  const draftCache = useRef<Record<string, WorldDraft>>({});
  const draftStorageKey = `bc-world-drafts:${userHandle}:${minecraftUuid ?? "unlinked"}`;
  const [draftsReady, setDraftsReady] = useState(false);
  const [draftStorageAvailable, setDraftStorageAvailable] = useState(true);
  useEffect(() => {
    // Restore browser-only drafts after hydration, before mounting editable fields.
    const timer = setTimeout(() => {
      let restored: Record<string, WorldDraft> = {};
      try { if (!readOnly) restored = readWorldDrafts(sessionStorage.getItem(draftStorageKey)); }
      catch { setDraftStorageAvailable(false); }
      draftCache.current = restored;
      setWorldDrafts(restored);
      setDraftsReady(true);
    }, 0);
    return () => clearTimeout(timer);
  }, [draftStorageKey, readOnly]);
  const rememberWorldDraft = useCallback((id: string, draft: WorldDraft) => {
    if (readOnly || JSON.stringify(draftCache.current[id] || {}) === JSON.stringify(draft)) return;
    const next = { ...draftCache.current };
    if (Object.keys(draft).length) next[id] = draft;
    else delete next[id];
    draftCache.current = next;
    setWorldDrafts(next);
    try {
      if (Object.keys(next).length) sessionStorage.setItem(draftStorageKey, writeWorldDrafts(next));
      else sessionStorage.removeItem(draftStorageKey);
      setDraftStorageAvailable(true);
    } catch { setDraftStorageAvailable(false); }
  }, [draftStorageKey, readOnly]);
  useEffect(() => {
    if (!Object.keys(worldDrafts).length && !downloadNeedsLeaveWarning) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [worldDrafts, downloadNeedsLeaveWarning]);
  useEffect(() => {
    const protectNavigation = (event: MouseEvent) => {
      const link = (event.target as Element | null)?.closest("a[href]") as HTMLAnchorElement | null;
      if (!link || link.target === "_blank" || link.hasAttribute("download") || event.ctrlKey || event.metaKey || event.shiftKey || event.button !== 0) return;
      const next = new URL(link.href, window.location.href);
      if (next.pathname === window.location.pathname && next.search === window.location.search) return;
      const unsaved = !draftStorageAvailable && Object.keys(draftCache.current).length > 0;
      if (!downloadNeedsLeaveWarning && !unsaved) return;
      const reason = downloadNeedsLeaveWarning ? "다운로드 준비 상태를 이 브라우저에 보관하지 못했습니다. 페이지를 떠나도 서버 작업은 계속될 수 있습니다. 이동할까요?" : "입력을 브라우저에 보관하지 못했습니다. 저장하지 않고 이동할까요?";
      if (!window.confirm(reason)) { event.preventDefault(); event.stopPropagation(); }
    };
    document.addEventListener("click", protectNavigation, true);
    return () => document.removeEventListener("click", protectNavigation, true);
  }, [draftStorageAvailable, downloadNeedsLeaveWarning]);
  const [message, setMessage] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [inviteBlocked, setInviteBlocked] = useState(blockInvites); // 초대 차단: 켜면 누구도 나를 플롯/월드에 초대 불가
  const [inviteBlockBusy, setInviteBlockBusy] = useState(false);
  // 토글 왕복 중 도착한 재검증이 낙관값을 서버 구값으로 되돌리지 않게 막는다.
  // load() 는 [viewAs] 로 고정된 안정 콜백이라 inviteBlockBusy 상태를 직접 읽을 수 없어 ref 로 둔다.
  const inviteBlockBusyRef = useRef(false);
  const [liveBusy, setLiveBusy] = useState(false);
  const [ruleBusy, setRuleBusy] = useState<string | null>(null);
  const [transferOpen, setTransferOpen] = useState(false); // 코인 송금 모달
  const [transferTo, setTransferTo] = useState("");
  const [transferAmt, setTransferAmt] = useState("");
  const [transferBusy, setTransferBusy] = useState(false);
  const transferBusyRef = useRef(false);

  // 2단계 배치: 코인 잔액·플롯 구매한도는 마크 서버 HTTP 의존(타임아웃 8초)이라 별도로 가져온다 —
  // 서버가 재시작 중이어도 DB에 있는 월드/플롯 목록은 즉시 뜨고, 이 두 셀만 늦게 채워진다.
  const loadStats = useCallback(async () => {
    setStatsBusy(true);
    try {
      const [claimRes, balRes, presRes] = await Promise.all([getMyClaimInfo(viewAs), getMyBalance(viewAs), getServerPresence()]);
      setClaimRemaining(claimRes.success && typeof claimRes.remaining === "number" ? claimRes.remaining : null);
      setBalance(typeof balRes.balance === "number" ? balRes.balance : null);
      // updatedAt=null = 하트비트를 아직 한 번도 못 받음(플러그인 미배포/웹 재시작 직후) → 표시 생략(오프라인 오판 방지)
      setPresenceInfo(presRes.success && presRes.updatedAt !== null ? { online: presRes.online, count: presRes.count } : null);
    } catch (err) {
      // 배포 직후 열려 있던 탭(옛 서버 액션 ID) — 새로고침으로 자가복구(아래 조용한 무시에 삼켜지면 영원히 안 낫는다)
      recoverFromDeploySkew(err);
      // 조회 실패 — 직전 표시값 유지(재검증 중 일시 오류로 셀이 사라지지 않게)
    } finally {
      setStatsBusy(false);
    }
  }, [viewAs]);

  const load = useCallback(async () => {
    // 1단계: DB-only 조회 — 도착 즉시 목록 렌더. 실패는 빈 상태로 위장하지 않고 loadError 로 드러낸다.
    try {
      const [wRes, iRes, pRes, ipRes, tRes, ibRes] = await Promise.all([getMyWorlds(viewAs), getInvitedWorlds(viewAs), getMyPlots(viewAs), getInvitedPlots(viewAs), getIncomingTransfers(viewAs), getInviteBlock(viewAs)]);
      setLoadError(!wRes.success || !pRes.success);
      setInvitedLoadError(!iRes.success);
      if (wRes.success || pRes.success) setLastUpdated(new Date());
      if (wRes.success) {
        setWorlds(mapOwnedWorlds(wRes));
        setQuota(wRes.quota);
        setQuotaState(wRes.quotaState || "ok");
      }
      if (iRes.success) setInvited(mapInvitedWorlds(iRes));
      if (pRes.success) setPlots((pRes.plots as PlotLite[]) || []);
      if (ipRes.success) setInvitedPlots((ipRes.plots as PlotLite[]) || []);
      setIncoming(tRes || []);
      // 인게임 /설정 의 초대 차단을 열린 탭에 반영. blocked=null(조회 실패) 이면 직전 표시값 유지.
      if (typeof ibRes.blocked === "boolean" && !inviteBlockBusyRef.current) setInviteBlocked(ibRes.blocked);
    } catch (err) {
      if (recoverFromDeploySkew(err)) return; // 배포 스큐 — 새로고침 중이니 에러 UI 로 깜빡이지 않게 여기서 끝
      setLoadError(true); // 네트워크/세션 오류 — 목록이 사라진 게 아니라 조회가 실패한 것
      setInvitedLoadError(true);
    }
    setLoading(false);
    // 2단계는 기다리지 않는다 — 서버 액션 큐 특성상 뒤이어 실행되지만 목록 렌더는 막지 않음.
    void loadStats();
  }, [viewAs, loadStats]);

  // 프리페치(initial)가 있으면 최초 마운트의 5조회는 건너뛰고 코인/한도만 마저 가져온다.
  const skipFirstLoad = useRef(!!initial);
  useEffect(() => {
    if (skipFirstLoad.current) {
      skipFirstLoad.current = false;
      const t = setTimeout(() => void loadStats(), 0);
      return () => clearTimeout(t);
    }
    load();
  }, [load, loadStats]);

  // 마크 창 ↔ 웹 탭 알트탭 복귀 시 조용한 재검증(30초 스로틀) — 인게임 변경이 열린 탭에 자동 반영.
  useRevalidateOnFocus(load);

  const handleManualRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await load();
    } finally {
      setRefreshing(false);
    }
  }, [load]);

  const handleWorldCreated = async (worldId: string) => {
    setWorldSearch("");
    setWorldFilter("all");
    setWorldListOpen(false);
    setView("world");
    worldSelectionJump.current = "selection";
    setSelectedWorldId(worldId);
    setMessage({ type: "success", text: "새 월드를 만들었습니다. 입장하거나 친구를 초대해 보세요." });
    // Select before refreshing so a later response never overrides a newer user choice.
    await load();
  };

  // URL ↔ 뷰 상태 동기화 — 새로고침/재방문 시 보던 화면 복원 + 월드/플롯 딥링크(?v=world&w=<id>).
  // 어드민 조회(viewAs)에서는 주소를 건드리지 않는다. 마운트 1회 복원 후엔 상태→URL 방향만 동기화.
  useEffect(() => {
    if (viewAs) return;
    // 복원을 마칠 때까지 기본 탭이 기존 딥링크를 덮어쓰지 않도록 한다.
    const sp = new URLSearchParams(window.location.search);
    const t = setTimeout(() => {
      const v = sp.get("v");
      const w = sp.get("w");
      const p = sp.get("p");
      if (v === "world" || v === "plots" || (v === "schematic" && !readOnly)) setView(v);
      if (v === "schematic" && !readOnly) setSchematicsVisited(true);
      if (w) setSelectedWorldId(w);
      else if (v === "world") setSelectedWorldId(worlds[0]?.id ?? invited[0]?.id ?? null);
      if (p) setFocusPlotId(p);
      setUrlReady(true);
    }, 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (viewAs || !urlReady) return;
    const url = new URL(window.location.href);
    if (view === "plots") url.searchParams.delete("v"); // 기본 뷰는 깨끗한 URL 유지
    else url.searchParams.set("v", view);
    if (view === "world" && selectedWorldId) url.searchParams.set("w", selectedWorldId);
    else url.searchParams.delete("w");
    if (view === "plots" && focusPlotId) url.searchParams.set("p", focusPlotId);
    else url.searchParams.delete("p");
    window.history.replaceState(window.history.state, "", url);
  }, [view, selectedWorldId, focusPlotId, viewAs, urlReady]);

  const allWorlds = [...worlds, ...invited];
  const currentDownloadWorld = allWorlds.find(world => world.id === downloadTarget?.id) ?? downloadTarget;
  const selected = allWorlds.find((w) => w.id === selectedWorldId) || null;
  const worldQuery = worldSearch.trim().toLocaleLowerCase();
  const matchesWorld = (world: World) => !worldQuery || `${world.name} ${world.ownerName}`.toLocaleLowerCase().includes(worldQuery);
  const filteredOwnedWorlds = worldFilter === "invited" ? [] : worlds.filter(matchesWorld);
  const filteredInvitedWorlds = worldFilter === "owned" ? [] : invited.filter(matchesWorld);
  const visibleWorldCount = filteredOwnedWorlds.length + filteredInvitedWorlds.length;

  const selectWorld = (id: string) => {
    if (worldRequest || modalOpen || transferOpen) return;
    setMessage(null);
    worldSelectionJump.current = "selection";
    setSelectedWorldId(id);
    setWorldListOpen(false);
    setView("world");
    if (id === selectedWorldId && view === "world" && !worldListOpen) {
      worldSelectionJump.current = null;
      jumpToWorld(worldContentRef.current, { align: "start", focus: false, highlight: false });
    }
  };
  useEffect(() => {
    if (view !== "world") {
      worldSelectionJump.current = null;
      return;
    }
    if (!worldSelectionJump.current || (worldSelectionJump.current === "selection" && !selected)) return;
    worldSelectionJump.current = null;
    jumpToWorld(selected ? worldContentRef.current : document.getElementById("build-panel-world"), { align: "start", focus: false, highlight: false });
  }, [selectedWorldId, selected, worldListOpen, view, jumpToWorld]);

  // 선택된(활성) 월드의 실시간 정보(크기·게임룰)를 서버에서 가져와 병합 + 30일 수명주기 갱신.
  const refreshLive = useCallback(async (worldId: string) => {
    if (liveRequests.current.has(worldId) || worldMutationRef.current) return;
    liveRequests.current.add(worldId);
    const epoch = worldMutationEpoch.current;
    setLiveBusy(true);
    try {
      const res = await getWorldLive(worldId);
      if (epoch !== worldMutationEpoch.current) return;
      if (!res.success) {
        setMessage({ type: "error", text: res.error || "월드의 실시간 상태를 확인하지 못했습니다. 잠시 후 다시 시도해 주세요." });
        return;
      }
      const patch = (arr: World[]) =>
        arr.map((w) =>
          w.id === worldId
            ? {
                ...w,
                sizeBytes: res.live.sizeBytes,
                border: res.live.border,
                borderCenterX: res.live.borderCenterX,
                borderCenterZ: res.live.borderCenterZ,
                flags: res.live.gamerules,
                version: res.live.version ?? w.version,
                status: w.status === "provisioning" ? "active" : w.status,
              }
            : w
        );
      setWorlds((a) => patch(a));
      setInvited((a) => patch(a));
    } catch (error) {
      if (epoch === worldMutationEpoch.current && !recoverFromDeploySkew(error)) setMessage({ type: "error", text: "월드의 실시간 상태를 확인하지 못했습니다. 목록을 새로고침해 주세요." });
    } finally {
      liveRequests.current.delete(worldId);
      setLiveBusy(liveRequests.current.size > 0);
    }
  }, []);

  useEffect(() => {
    if (view !== "world" || !selectedWorldId) return;
    const w = [...worlds, ...invited].find((x) => x.id === selectedWorldId);
    if (w?.mvWorld && w.status === "active") {
      const timer = setTimeout(() => void refreshLive(selectedWorldId), 0);
      return () => clearTimeout(timer);
    }
    // 선택 변경 시 1회만 호출(patch 로 인한 재실행 방지 위해 worlds/invited 제외)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedWorldId, view, refreshLive]);

  const patchWorld = (id: string, fn: (w: World) => World) => {
    setWorlds((a) => a.map((w) => (w.id === id ? fn(w) : w)));
    setInvited((a) => a.map((w) => (w.id === id ? fn(w) : w)));
  };

  const runWorldMutation = async <T,>(operation: () => Promise<T>): Promise<T | undefined> => {
    if (readOnly || worldMutationRef.current) return;
    worldMutationRef.current = true;
    worldMutationEpoch.current++;
    setBusy(true);
    setMessage(null);
    try { return await operation(); }
    catch (error) {
      if (!recoverFromDeploySkew(error)) setMessage({ type: "error", text: "요청 결과를 확인하지 못했습니다. 서버에 적용됐을 수 있으니 목록을 새로고침한 뒤 확인해 주세요." });
    } finally {
      worldMutationRef.current = false;
      setBusy(false);
      setRuleBusy(null);
      setTeleportBusy(false);
    }
  };
  const openWorldRequest = (kind: WorldRequest["kind"], world: World) => {
    if (readOnly || worldMutationRef.current) return;
    setMessage(null);
    setDuplicateError(null);
    setWorldRequest({ kind, world });
  };

  const handleToggleRule = async (world: World, key: string, next: boolean) => {
    return runWorldMutation(async () => {
      setRuleBusy(key);
      const res = await setWorldGamerule(world.id, key, next);
      setRuleBusy(null);
      if (res.success) {
        patchWorld(world.id, (w) => ({ ...w, flags: res.flags }));
      } else {
        setMessage({ type: "error", text: res.error || "게임룰 변경에 실패했습니다." });
      }
    });
  };

  const handleSetting = async (world: World, key: string, value: string | number | boolean) => {
    return (await runWorldMutation(async () => {
      setRuleBusy(key);
      const res = await setWorldSetting(world.id, key, value);
      setRuleBusy(null);
      if (res.success) {
        patchWorld(world.id, (w) => ({ ...w, flags: res.flags }));
        // 동물·골렘 차단을 켜면 서버가 있던 개체를 정리한다 — 몇 마리 지웠는지 알린다(조용한 삭제 방지).
        if (typeof res.removed === "number" && res.removed > 0) {
          setMessage({ type: "success", text: `${res.removed}마리를 정리했습니다. (언로드된 구역은 다음 입장 때 정리)` });
        }
      } else {
        setMessage({ type: "error", text: res.error || "설정 변경에 실패했습니다." });
      }

      return res.success;
    })) ?? false;
  };

  const handleBorder = async (world: World, size: number) => {
    return runWorldMutation(async () => {
      setRuleBusy("border");

      const res = await setWorldBorder(world.id, size);
      setRuleBusy(null);
      if (res.success) {
        patchWorld(world.id, (w) => ({ ...w, border: res.border }));
        setMessage({ type: "success", text: `월드보더를 ${res.border.toLocaleString("ko-KR")}×${res.border.toLocaleString("ko-KR")} 블록으로 변경했습니다.` });
      } else {
        setMessage({ type: "error", text: res.error || "월드보더 변경에 실패했습니다." });
      }
    });
  };

  const handleBorderCenter = async (world: World, x: number, z: number) => {
    return runWorldMutation(async () => {
      setRuleBusy("borderCenter");

      const res = await setWorldBorderCenter(world.id, x, z);
      setRuleBusy(null);
      if (res.success) {
        patchWorld(world.id, (w) => ({
          ...w,
          borderCenterX: res.borderCenterX,
          borderCenterZ: res.borderCenterZ,
          flags: { ...w.flags, borderCenterX: res.borderCenterX, borderCenterZ: res.borderCenterZ },
        }));
        setMessage({ type: "success", text: `월드보더 중심을 X ${res.borderCenterX} / Z ${res.borderCenterZ}(으)로 변경했습니다.` });
      } else {
        setMessage({ type: "error", text: res.error || "월드보더 중심 변경에 실패했습니다." });
      }
    });
  };

  const handleBorderCenterToPlayer = async (world: World) => {
    return runWorldMutation(async () => {
      setRuleBusy("borderCenterPlayer");

      const res = await setWorldBorderCenterToPlayer(world.id);
      setRuleBusy(null);
      if (res.success) {
        patchWorld(world.id, (w) => ({
          ...w,
          borderCenterX: res.borderCenterX,
          borderCenterZ: res.borderCenterZ,
          flags: { ...w.flags, borderCenterX: res.borderCenterX, borderCenterZ: res.borderCenterZ },
        }));
        setMessage({ type: "success", text: `현재 플레이어 위치 X ${res.borderCenterX} / Z ${res.borderCenterZ}(으)로 월드보더 중심을 옮겼습니다.` });
      } else {
        setMessage({ type: "error", text: res.error || "현재 위치로 월드보더 중심을 옮기지 못했습니다." });
      }
    });
  };

  // 백업/비활성화/삭제 확인 모달의 실제 실행기.
  const runConfirm = async () => {
    if (!worldRequest || !confirmType) return;
    const { world: target } = worldRequest;
    const t = confirmType;
    await runWorldMutation(async () => {
      const res =
        t === "backup" ? await backupWorld(target.id) : t === "deactivate" ? await deactivateWorld(target.id) : await deleteWorld(target.id);
      if (res.success) {
        setWorldRequest(null);
        if (t === "delete") {
          setSelectedWorldId(current => current === target.id ? null : current);
          rememberWorldDraft(target.id, {});
        }
        setMessage({
          type: "success",
          text: t === "backup" ? "백업을 완료했습니다." : t === "deactivate" ? "월드를 비활성화했습니다." : "월드를 삭제했습니다.",
        });
        await load();
      } else {
        setMessage({ type: "error", text: res.error || "처리에 실패했습니다." });
      }
    });
  };

  const runDuplicate = async (name: string) => {
    if (worldRequest?.kind !== "duplicate") return;
    const target = worldRequest.world;
    setDuplicateError(null);
    await runWorldMutation(async () => {
      const res = await duplicateWorld(target.id, name);
      if (res.success) {
        setWorldRequest(null);
        await load();
        setSelectedWorldId(res.worldId);
        setMessage({ type: "success", text: `월드 '${res.name}' 복제를 완료했습니다.` });
      } else {
        setDuplicateError(res.error || "월드 복제에 실패했습니다.");
      }
    });
  };

  // 첫 방문 온보딩 — 월드·플롯이 하나도 없을 때 3단계 카드. 닫으면 localStorage 로 기억.
  const [onboardHidden, setOnboardHidden] = useState(true); // SSR 불일치 방지 — 마운트 후 판정
  useEffect(() => {
    const t = setTimeout(() => {
      try {
        setOnboardHidden(localStorage.getItem("bc-onboard-hidden") === "1");
      } catch {
        setOnboardHidden(false);
      }
    }, 0);
    return () => clearTimeout(t);
  }, []);
  const dismissOnboard = () => {
    setOnboardHidden(true);
    try { localStorage.setItem("bc-onboard-hidden", "1"); } catch { /* ignore */ }
  };
  const showOnboard =
    !loading && !readOnly && !loadError && !invitedLoadError && !onboardHidden &&
    worlds.length === 0 && plots.length === 0 && invited.length === 0 && invitedPlots.length === 0;

  // "인게임 입장" — 접속 중인 내 캐릭터를 이 월드로 텔레포트(플러그인 브릿지, 오프라인이면 안내).
  // 이동 요청도 공유 잠금으로 중복 실행을 막고, 버튼에는 별도 진행 표시를 유지한다.
  const [teleportBusy, setTeleportBusy] = useState(false);
  const handleTeleport = async (world: World) => {
    return runWorldMutation(async () => {
      setTeleportBusy(true);
      const res = await teleportToWorld(world.id);
      setTeleportBusy(false);
      setMessage(res.success ? { type: "success", text: res.message || "이동했습니다." } : { type: "error", text: res.error || "이동에 실패했습니다." });
    });
  };

  // 초대받은 월드에서 나가기(본인 trust 회수). 소유 월드엔 노출 안 됨.
  const handleLeaveWorld = async (world: World) => {
    return runWorldMutation(async () => {
      if (!confirm(`'${world.name}' 월드에서 나가시겠습니까?\n이 월드의 빌드 권한이 사라집니다.`)) return;
      const res = await leaveWorld(world.id);
      if (res.success) {
        setSelectedWorldId(null);
        setView("plots");
        setMessage({ type: "success", text: "월드에서 나갔습니다." });
        await load();
      } else {
        setMessage({ type: "error", text: res.error || "나가기에 실패했습니다." });
      }
    });
  };

  // 비활성(아카이브) 월드를 다시 활성화(복구).
  const handleRestore = async (world: World) => {
    return runWorldMutation(async () => {
      const res = await restoreWorld(world.id);
      if (res.success) {
        setMessage({ type: "success", text: "월드를 활성화했습니다." });
        await load();
      } else {
        setMessage({ type: "error", text: res.error || "활성화에 실패했습니다." });
      }
    });
  };

  const handleRename = async (world: World, newName: string): Promise<boolean> => {
    return (await runWorldMutation(async () => {
      if (newName.trim() === world.name) return true;
      const res = await renameWorld(world.id, newName);
      if (res.success) {
        patchWorld(world.id, (w) => ({ ...w, name: res.name }));
        return true;
      }
      setMessage({ type: "error", text: res.error || "이름 변경에 실패했습니다." });
      return false;
    })) ?? false;
  };

  const handleSetIcon = async (world: World, icon: string | null) => {
    return runWorldMutation(async () => {
      if (icon === world.icon) return;
      const res = await setWorldIcon(world.id, icon);
      if (res.success) {
        patchWorld(world.id, (w) => ({ ...w, icon: res.icon }));
      } else {
        setMessage({ type: "error", text: res.error || "아이콘 변경에 실패했습니다." });
      }
    });
  };

  const handleExploreShare = async (world: World, shared: boolean) => {
    return (await runWorldMutation(async () => {
      const res = await setWorldExploreShare(world.id, shared);
      if (res.success) {
        patchWorld(world.id, (w) => ({ ...w, exploreShared: res.shared }));
        setMessage({ type: "success", text: res.shared ? "탐방 공유를 켰습니다. 이제 /탐방 에 노출됩니다." : "탐방 공유를 껐습니다." });
      } else {
        setMessage({ type: "error", text: res.error || "탐방 공유 설정에 실패했습니다." });
      }

      return res.success;
    })) ?? false;
  };

  const handleInvite = async (world: World, name: string, withEdit = true) => {
    return (await runWorldMutation(async () => {
      const res = await inviteWorldMember(world.id, name, withEdit);
      if (res.success) {
        patchWorld(world.id, (w) => ({ ...w, trusted: res.trusted }));
        // 권한 상태를 토스트에서 바로 알림 — "초대했는데 빌드가 안 돼요" 함정 방지.
        const permNote = withEdit ? " (빌드 권한 포함)" : " — 아직 권한이 없어요. 멤버의 '권한' 버튼에서 부여하세요.";
        setMessage({ type: "success", text: `${name} 님을 초대했습니다${permNote}` });
      } else {
        setMessage({ type: "error", text: res.error || "초대에 실패했습니다." });
      }

      return res.success;
    })) ?? false;
  };

  const handleKick = async (world: World, name: string) => {
    return runWorldMutation(async () => {
      const res = await kickWorldMember(world.id, name);
      if (res.success) {
        patchWorld(world.id, (w) => ({ ...w, trusted: res.trusted }));
      } else {
        setMessage({ type: "error", text: res.error || "제외에 실패했습니다." });
      }
    });
  };

  const handleSetMemberPerm = async (world: World, name: string, perm: string, value: boolean) => {
    return runWorldMutation(async () => {
      const res = await setMemberPermission(world.id, name, perm, value);
      if (res.success) {
        patchWorld(world.id, (w) => ({ ...w, trusted: res.trusted }));
      } else {
        setMessage({ type: "error", text: res.error || "권한 변경에 실패했습니다." });
      }
    });
  };

  const handleTransfer = async (world: World, name: string) => {
    return (await runWorldMutation(async () => {
      const res = await transferWorld(world.id, name);
      if (res.success) {
        patchWorld(world.id, (w) => ({ ...w, pendingTransfer: { name: res.recipientName } }));
        setMessage({ type: "success", text: `${res.recipientName} 님에게 양도를 요청했습니다. 상대가 수락하면 완료됩니다.` });
      } else {
        setMessage({ type: "error", text: res.error || "양도 요청에 실패했습니다." });
      }

      return res.success;
    })) ?? false;
  };

  const handleCancelTransfer = async (world: World) => {
    return runWorldMutation(async () => {
      const res = await cancelWorldTransfer(world.id);
      if (res.success) patchWorld(world.id, (w) => ({ ...w, pendingTransfer: null }));
      else setMessage({ type: "error", text: res.error || "양도 취소에 실패했습니다." });
    });
  };

  const handleAcceptTransfer = async (worldId: string) => {
    return runWorldMutation(async () => {
      const res = await acceptWorldTransfer(worldId);
      if (res.success) {
        setMessage({ type: "success", text: "월드를 양도받았습니다." });
        await load();
      } else {
        setMessage({ type: "error", text: res.error || "양도 수락에 실패했습니다." });
      }
    });
  };

  const handleRejectTransfer = async (worldId: string) => {
    return runWorldMutation(async () => {
      const res = await cancelWorldTransfer(worldId);
      if (res.success) setIncoming((a) => a.filter((t) => t.id !== worldId));
      else setMessage({ type: "error", text: res.error || "거절에 실패했습니다." });
    });
  };

  const pct = quota && quota.totalBytes ? Math.min(100, (quota.usedBytes / quota.totalBytes) * 100) : 0;

  const handleSendCoins = async () => {
    if (readOnly || transferBusyRef.current) return;
    const amt = Math.floor(Number(transferAmt));
    if (!transferTo.trim()) { setMessage({ type: "error", text: "받는 사람 닉네임을 입력해주세요." }); return; }
    if (!Number.isFinite(amt) || amt <= 0) { setMessage({ type: "error", text: "보낼 코인은 1 이상의 정수여야 합니다." }); return; }
    transferBusyRef.current = true;
    setTransferBusy(true);
    setMessage(null);
    try {
      const res = await transferCoinsAction(transferTo.trim(), amt);
      if (res.success) {
        setTransferOpen(false);
        setTransferTo("");
        setTransferAmt("");
        if (typeof res.balance === "number") setBalance(res.balance);
        setMessage({ type: "success", text: res.message || "송금했습니다." });
        load();
      } else {
        setMessage({ type: "error", text: res.error || "송금에 실패했습니다." });
      }
    } catch (error) {
      if (!recoverFromDeploySkew(error)) setMessage({ type: "error", text: "송금 결과를 확인하지 못했습니다. 중복 송금을 피하려면 잔액을 새로고침한 뒤 확인해 주세요." });
    } finally {
      transferBusyRef.current = false;
      setTransferBusy(false);
    }
  };

  // 초대 차단 토글 — 켜면 누구도 나(내 마크 닉네임)를 플롯·월드에 초대(trust)할 수 없다(웹+인게임).
  const toggleInviteBlock = async () => {
    if (readOnly || inviteBlockBusyRef.current) return;
    inviteBlockBusyRef.current = true;
    setInviteBlockBusy(true);
    setMessage(null);
    const next = !inviteBlocked;
    try {
      const res = await setInviteBlock(next);
      if (res.success) {
        setInviteBlocked(next);
        setMessage({
          type: "success",
          text: next ? "초대 차단을 켰습니다. 이제 누구도 나를 플롯·월드에 초대할 수 없습니다." : "초대 차단을 껐습니다.",
        });
      } else {
        setMessage({ type: "error", text: res.error || "초대 차단 설정에 실패했습니다." });
      }
    } catch (error) {
      if (!recoverFromDeploySkew(error)) setMessage({ type: "error", text: "초대 차단 설정을 확인하지 못했습니다. 잠시 후 다시 시도해 주세요." });
    } finally {
      inviteBlockBusyRef.current = false;
      setInviteBlockBusy(false);
    }
  };

  return (
    <div className={workspaceStyles.shell}>
      {/* ===== 상단 바 ===== */}
      <header className={`h-14 shrink-0 bg-white border-b border-neutral-200 flex items-center justify-between px-4 sm:px-6 ${workspaceStyles.topbar}`}>
        <div className="flex items-center gap-3 min-w-0">
          <CreatorSiteLink href="/dashboard" className="flex items-center gap-2 shrink-0">
            <Image src="/logo_icon.png" alt="BlockCanvas" width={26} height={26} className="object-contain w-auto h-auto" />
            {/* 타이핑 워드마크 → 브랜드 로고 이미지 */}
            <Image src="/logo_text.png" alt="BLOCK CANVAS" width={133} height={16} className="h-4 w-auto object-contain max-[359px]:hidden" />
          </CreatorSiteLink>
          {/* 플레이어 정보: 마크 닉네임 + 코인(추후 제공) */}
          <div className="hidden sm:flex items-center gap-2 pl-3 border-l border-neutral-200 min-w-0">
            <span className="flex items-center gap-1.5 text-sm font-bold text-neutral-800 min-w-0">
              <McAvatar id={minecraftUuid} name={minecraftUsername} size={22} />
              <span className="truncate max-w-[140px]">{minecraftUsername}</span>
            </span>
            {/* 코인 잔액 — 하우스 웜 칩(#F1EFE8) + 픽셀 뉴메럴. 구매 가능 횟수는 메인 상태 스트립으로 이동. */}
            <button
              type="button"
              onClick={() => balance !== null && !readOnly && setTransferOpen(true)}
              disabled={balance === null || readOnly}
              className="flex items-center gap-1.5 pl-2 pr-2.5 py-1 bg-[#F1EFE8] text-neutral-800 border border-transparent rounded-full text-xs font-extrabold shrink-0 enabled:hover:border-black enabled:cursor-pointer disabled:cursor-default disabled:opacity-60 transition-colors"
              title={balance !== null ? "코인 잔액 · 클릭하면 송금" : "코인 (경제 미연동)"}
            >
              <Coins size={13} className="text-amber-500" />
              {balance !== null ? (
                <span className="bc-stat-num">{balance.toLocaleString(undefined, { maximumFractionDigits: 0 })}</span>
              ) : (
                <span>—</span>
              )}
              {balance !== null && <Send size={11} className="text-neutral-400" />}
            </button>
          </div>
        </div>
        <div className="flex items-center gap-2 sm:gap-3">
          <a
            href={WIKI_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-lg bg-white hover:border-black text-neutral-700 border border-neutral-200 text-xs font-bold transition-colors shrink-0"
            title="위키 — 가이드·문서"
          >
            <BookOpen size={14} className="text-neutral-500" />
            <span className="hidden sm:inline">위키</span>
          </a>
          <Link
            href="/gallery"
            className="flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-lg bg-white hover:border-black text-neutral-700 border border-neutral-200 text-xs font-bold transition-colors shrink-0"
            title="블루프린트 갤러리 — .bp/.schem 공유"
          >
            <Boxes size={14} className="text-neutral-500" />
            <span className="hidden sm:inline">블루프린트 갤러리</span>
            <span className="sm:hidden">갤러리</span>
          </Link>
          <UserSidebar userName={userName} userHandle={userHandle} avatarUrl={avatarUrl} isOwner userRole={userRole} />
        </div>
      </header>

      <div className="flex-1 min-h-0 flex">
        {/* ===== 메인 — 크림 캔버스 + CAD 그리드 ===== */}
        <main ref={mainScrollRef} className={workspaceStyles.main} data-view={view} data-onboarding={showOnboard || undefined} data-workspace-scroll onScroll={() => {
          if (inviteSettingsRef.current?.open) inviteSettingsRef.current.open = false;
        }}>
          <div className={workspaceStyles.navigation}>
          <div className={workspaceStyles.workspaceHeader}>
            <div>
              <h1>건축 대시보드</h1>
              <p className={workspaceStyles.subtitle}>내 플롯, 스키매틱 파일, 월드를 관리합니다.</p>
            </div>
            <details ref={inviteSettingsRef} className={workspaceStyles.inviteSettings}>
              <summary><Ban size={14} /> 초대 설정 <ChevronDown size={13} /></summary>
              <div className={workspaceStyles.invitePopover}>
                <div className="flex items-center justify-between gap-4">
                  <span className="text-sm font-bold">플롯·월드 초대 차단</span>
                  <button type="button" onClick={toggleInviteBlock} disabled={inviteBlockBusy || readOnly}
                    role="switch" aria-label="플롯·월드 초대 차단" aria-checked={inviteBlocked}
                    className={workspaceStyles.inviteSwitch} data-checked={inviteBlocked}>
                    <span />
                  </button>
                </div>
                <p>{inviteBlocked ? "다른 사람이 나를 플롯·월드에 초대할 수 없습니다." : "다른 사람이 보내는 플롯·월드 초대를 받을 수 있습니다."}</p>
              </div>
            </details>
          </div>
          <div className={workspaceStyles.tabs} data-workspace-sticky>
            <BuildWorkspaceTabs value={view} onChange={switchView} onActivate={(tab) => { if (tab === "world" && view === "world") switchView(tab); }} counts={{ plots: plots.length + invitedPlots.length, world: worlds.length + invited.length }} readOnly={readOnly} />
          </div>
          </div>
          {readOnly && <p className={workspaceStyles.readOnly}><ShieldAlert size={14} /> 관리자 읽기 전용 · {minecraftUsername} 님의 건축 공간</p>}
          {/* ===== 상태 요약 스트립 — 빌더가 가장 먼저 확인하는 숫자들(월드·플롯·쿼터·코인·구매 한도).
               아이콘 + 한글 라벨 + 큰 값으로 누구나 한눈에 읽을 수 있게 구성. ===== */}
          {view !== "schematic" && <div className={workspaceStyles.summary}>
            <div className="bg-white border border-neutral-200 rounded-2xl px-3 py-3">
              {loading ? (
                <div className="flex flex-wrap items-center gap-x-8 gap-y-3 px-1">
                  <div className="bc-skeleton h-11 w-24 rounded-lg" />
                  <div className="bc-skeleton h-11 w-24 rounded-lg" />
                  <div className="bc-skeleton h-11 w-44 rounded-lg" />
                  <div className="bc-skeleton h-11 w-28 rounded-lg" />
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
                  {view === "world" && <StatCell icon={Globe} label="월드" title="내 월드 수 (+초대된 월드)">
                    {worlds.length}
                    {invited.length > 0 && <span className="ml-1 align-middle text-sm font-bold text-emerald-600">+{invited.length}</span>}
                  </StatCell>}
                  {view === "plots" && <StatCell icon={Layers} label="플롯" title="내 플롯 수 (+초대된 플롯)">
                    {plots.length}
                    {invitedPlots.length > 0 && <span className="ml-1 align-middle text-sm font-bold text-emerald-600">+{invitedPlots.length}</span>}
                  </StatCell>}
                  {/* 클라우드 — 사용량 / 총량 + 게이지(값 아래 전체폭 바) */}
                  {view === "world" && <div
                    className="flex items-center gap-2.5 px-1"
                    title={quota?.schemBytes ? `월드 ${formatBytes(quota.worldBytes ?? 0)} · 스키매틱 ${formatBytes(quota.schemBytes)}` : "클라우드 사용량 (월드+스키매틱 공동 풀)"}
                  >
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#F1EFE8] text-neutral-500">
                      <HardDrive size={18} />
                    </span>
                    <div className="flex flex-col leading-none">
                      <span className="text-[11px] font-bold uppercase tracking-wide text-neutral-500">
                        클라우드
                        {quota?.level != null && <span className="ml-1.5 rounded-full normal-case bg-[#F1EFE8] px-1.5 py-0.5 text-neutral-900">Lv.{quota.level}</span>}
                      </span>
                      <span className="mt-1 text-xl font-extrabold tabular-nums text-neutral-900 whitespace-nowrap">
                        {quota ? formatBytes(quota.usedBytes) : "0 B"}
                        <span className="text-sm font-bold text-neutral-400">
                          {" / "}
                          {quota?.totalBytes == null ? "무제한" : formatBytes(quota.totalBytes)}
                        </span>
                      </span>
                      {quota && quota.totalBytes !== null && <HouseGauge pct={pct} className="mt-1.5 w-full min-w-[8rem]" />}
                      {!readOnly && quota?.level != null && (
                        <CreatorSiteLink href="/dashboard/shop" className="mt-1.5 text-[11px] font-bold text-neutral-500 underline hover:text-neutral-900">용량 늘리기</CreatorSiteLink>
                      )}
                    </div>
                  </div>}
                  {statsBusy ? (
                    /* 코인/구매한도 — 마크 서버 응답 대기 중(목록과 분리 로딩) */
                    <div className="bc-skeleton h-11 w-40 rounded-lg" title="코인·구매 한도 확인 중 (마인크래프트 서버 응답 대기)" />
                  ) : (
                    <>
                      {view === "plots" && balance !== null && (
                        <StatCell icon={Coins} label="코인" title="코인 잔액">
                          {balance.toLocaleString(undefined, { maximumFractionDigits: 0 })}
                        </StatCell>
                      )}
                      {view === "plots" && claimRemaining !== null && (
                        <StatCell icon={Ticket} label="구매 가능" title="플롯 구매 가능 횟수 (역할별 한도 − 보유)">
                          {claimRemaining < 0 ? "무제한" : claimRemaining}
                        </StatCell>
                      )}
                      {presenceInfo && (
                        <StatCell
                          icon={Wifi}
                          label="서버"
                          title={presenceInfo.online ? "마인크래프트 서버 온라인 — 현재 접속 인원 (약 1분 주기 갱신)" : "서버 신호 없음 — 점검/재시작 중일 수 있어요. 서버 적용 작업은 잠시 후 시도하세요."}
                        >
                          {presenceInfo.online ? (
                            <>
                              {presenceInfo.count}
                              <span className="ml-1 align-middle text-sm font-bold text-emerald-600">명 접속</span>
                            </>
                          ) : (
                            <span className="text-base font-extrabold text-rose-500">오프라인</span>
                          )}
                        </StatCell>
                      )}
                    </>
                  )}
                  {/* 신선도 — 마지막 갱신 시각 + 수동 새로고침(탭 복귀 시엔 자동 갱신) */}
                  <div className="ml-auto flex items-center gap-1.5 self-start sm:self-center" title="탭으로 돌아오면 자동으로 갱신됩니다 (30초 간격)">
                    {lastUpdated && (
                      <span className="text-[10px] text-neutral-400 whitespace-nowrap hidden sm:inline">
                        갱신 <span className="bc-stat-num text-neutral-500">{lastUpdated.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" })}</span>
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={handleManualRefresh}
                      disabled={refreshing}
                      aria-label="지금 새로고침"
                      className="min-h-11 min-w-11 flex items-center justify-center rounded-lg text-neutral-400 hover:text-neutral-700 hover:bg-neutral-100 transition-colors disabled:opacity-50"
                    >
                      <RefreshCw size={13} className={refreshing ? "animate-spin" : ""} />
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>}
          {view !== "plots" && quotaState !== "ok" && (
            <div
              role="alert"
              className={`mx-5 md:mx-8 mt-4 p-3 rounded-xl text-xs font-medium flex items-start gap-2 ${quotaState === "locked" ? "bg-rose-50 text-rose-700 border border-rose-100" : "bg-amber-50 text-amber-700 border border-amber-100"
                }`}
            >
              <ShieldAlert size={14} className="mt-px shrink-0" />
              <span>
                {quotaState === "locked"
                  ? "클라우드 용량을 초과해 모든 월드가 비활성화되었습니다. 지금은 다운로드/삭제만 가능합니다. 월드를 삭제해 용량을 확보하면 다시 활성화·사용할 수 있습니다."
                  : "클라우드 용량이 거의 찼습니다(90% 이상). 용량을 초과하면 모든 월드가 자동 비활성화됩니다. 미리 정리해 주세요."}
              </span>
            </div>
          )}
          {/* 첫 방문 온보딩 — 월드·플롯이 하나도 없는 신규 유저에게 첫 여정 3단계 안내 */}
          {showOnboard && (
            <div className="mx-5 md:mx-8 mt-4 bg-white border border-neutral-200 rounded-2xl p-4 md:p-5">
              <div className="flex items-start justify-between gap-2 mb-3">
                <div>
                  <h3 className="text-sm font-black text-neutral-900">🏗️ 처음 오셨네요! 이렇게 시작해보세요</h3>
                  <p className="text-[11px] text-neutral-500 mt-0.5">건축 대시보드는 인게임과 실시간으로 연결됩니다 — 첫 공간을 얻으면 이 안내는 사라져요.</p>
                </div>
                <button type="button" onClick={dismissOnboard} aria-label="온보딩 안내 닫기" className="p-1 rounded-lg text-neutral-400 hover:text-neutral-700 hover:bg-neutral-100">
                  <X size={15} />
                </button>
              </div>
              <div className="grid sm:grid-cols-3 gap-2.5">
                <div className="rounded-xl border border-neutral-200 p-3">
                  <div className="flex items-center gap-1.5 text-[11px] font-bold text-neutral-500 mb-1">
                    <span className="flex h-[18px] w-[18px] items-center justify-center rounded-full bg-[#1E2022] text-white text-[10px] font-black">1</span>
                    서버 접속
                  </div>
                  <p className="text-xs text-neutral-600 leading-snug mb-2">마인크래프트(정품)에서 서버에 접속하세요. 웹과 같은 계정으로 연동되어 있어요.</p>
                  {MC_ADDRESS ? (
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(MC_ADDRESS).then(
                          () => setMessage({ type: "success", text: `서버 주소를 복사했습니다: ${MC_ADDRESS}` }),
                          () => setMessage({ type: "error", text: "복사에 실패했습니다. 직접 입력해주세요." })
                        );
                      }}
                      className="w-full py-1.5 rounded-lg bg-[#1E2022] text-white text-[11px] font-bold hover:bg-neutral-700 transition-colors"
                    >
                      {MC_ADDRESS} 복사
                    </button>
                  ) : (
                    <a
                      href={WIKI_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="block w-full py-1.5 rounded-lg border border-neutral-200 text-center text-[11px] font-bold text-neutral-700 hover:border-black transition-colors"
                    >
                      접속 방법 보기 (위키)
                    </a>
                  )}
                </div>
                <div className="rounded-xl border border-neutral-200 p-3">
                  <div className="flex items-center gap-1.5 text-[11px] font-bold text-neutral-500 mb-1">
                    <span className="flex h-[18px] w-[18px] items-center justify-center rounded-full bg-[#1E2022] text-white text-[10px] font-black">2</span>
                    첫 공간 얻기
                  </div>
                  <p className="text-xs text-neutral-600 leading-snug mb-2">나만의 개인 월드를 만들거나, 아래 지도의 초록 플롯을 구매하세요.</p>
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      onClick={() => setModalOpen(true)}
                      className="flex-1 py-1.5 rounded-lg bg-[#1E2022] text-white text-[11px] font-bold hover:bg-neutral-700 transition-colors"
                    >
                      월드 만들기
                    </button>
                    <button
                      type="button"
                      onClick={() => switchView("plots")}
                      className="flex-1 py-1.5 rounded-lg border border-neutral-200 text-[11px] font-bold text-neutral-700 hover:border-black transition-colors"
                    >
                      플롯 보기
                    </button>
                  </div>
                </div>
                <div className="rounded-xl border border-neutral-200 p-3">
                  <div className="flex items-center gap-1.5 text-[11px] font-bold text-neutral-500 mb-1">
                    <span className="flex h-[18px] w-[18px] items-center justify-center rounded-full bg-[#1E2022] text-white text-[10px] font-black">3</span>
                    클라우드 활용
                  </div>
                  <p className="text-xs text-neutral-600 leading-snug mb-2">월드 백업·다운로드, 스키매틱(.schem/.bp) 보관·공유까지 — 인게임 //schem 과 실시간 동기화됩니다.</p>
                  <button
                    type="button"
                    onClick={() => switchView("schematic")}
                    className="w-full py-1.5 rounded-lg border border-neutral-200 text-[11px] font-bold text-neutral-700 hover:border-black transition-colors"
                  >
                    스키매틱 클라우드 열기
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* PlotsView 는 탭 전환 시 언마운트하지 않고 hidden 토글(keep-alive) —
              지도·플롯 데이터·필터 상태가 유지돼 되돌아와도 재로딩이 없다. */}
          <section id="build-panel-plots" data-plot-panel role="tabpanel" aria-labelledby="build-tab-plots" tabIndex={0} hidden={view !== "plots"} className={workspaceStyles.panel}>
            <PlotsView active={view === "plots"} focusPlotId={focusPlotId} onSelectionChange={setFocusPlotId} onClaimed={load} viewAs={viewAs} readOnly={readOnly} balance={balance} mapTiles={mapTiles} />
          </section>
          {!readOnly && <section id="build-panel-schematic" role="tabpanel" aria-labelledby="build-tab-schematic" tabIndex={0} hidden={view !== "schematic"} className={workspaceStyles.panel}>
            {schematicsVisited && <SchematicsView active={view === "schematic"} />}
          </section>}
          <section id="build-panel-world" role="tabpanel" aria-labelledby="build-tab-world" tabIndex={0} hidden={view !== "world"} className={workspaceStyles.panel}>
            <div className={workspaceStyles.worldToolbar}>
              <div><h2>월드 보관함</h2></div>
              {!readOnly && <button type="button" onClick={() => setModalOpen(true)} className={workspaceStyles.createButton}><Plus size={16} /> 월드 만들기</button>}
            </div>
            {selected && <button type="button" className={workspaceStyles.listToggle} aria-expanded={worldListOpen} aria-controls="build-world-list" onClick={() => setWorldListOpen((open) => !open)}>
              <Boxes size={16} /><span>월드 바꾸기 · {selected.name}</span><span>{worlds.length + invited.length}개</span><ChevronDown size={15} />
            </button>}
            <div className={workspaceStyles.worldLayout}>
              <aside id="build-world-list" aria-label="월드 목록" className={`${workspaceStyles.worldList} ${worldListOpen || !selected ? workspaceStyles.worldListOpen : ""}`}>
                <div className={workspaceStyles.worldFinder}>
                  <label className={workspaceStyles.worldSearch}><Search size={16} aria-hidden="true" /><input type="search" aria-label="월드 검색" placeholder="월드 이름·소유자 검색" value={worldSearch} onChange={(event) => setWorldSearch(event.target.value)} />{worldSearch && <button type="button" aria-label="월드 검색 지우기" onClick={() => setWorldSearch("")}><X size={14} /></button>}</label>
                  <div className={workspaceStyles.worldFilters} aria-label="월드 목록 필터">
                    {([{ id: "all", label: "전체", count: allWorlds.length }, { id: "owned", label: "내 월드", count: worlds.length }, { id: "invited", label: "초대", count: invited.length }] as const).map((filter) => <button key={filter.id} type="button" aria-pressed={worldFilter === filter.id} onClick={() => setWorldFilter(filter.id)}>{filter.label}<span>{invitedLoadError && filter.id !== "owned" ? "확인 필요" : filter.count}</span></button>)}
                  </div>
                  {!loading && !invitedLoadError && allWorlds.length > 0 && visibleWorldCount === 0 && <div className={workspaceStyles.noWorldResults}><p>조건에 맞는 월드가 없습니다.</p><button type="button" onClick={() => { setWorldSearch(""); setWorldFilter("all"); }}>전체 월드 보기</button></div>}
                  {invitedLoadError && <div className="mt-3 rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs leading-relaxed text-rose-700" role="alert"><p>초대받은 월드 목록을 불러오지 못했습니다. {invited.length ? "이전에 확인한 목록을 표시합니다." : "초대된 월드가 없는 상태로 확인된 것은 아닙니다."}</p><button type="button" disabled={refreshing} onClick={handleManualRefresh} className="mt-2 min-h-11 font-bold underline underline-offset-2">{refreshing ? "확인 중…" : "초대 목록 다시 확인"}</button></div>}
                </div>
          {/* 내 월드 */}
          {worldFilter !== "invited" && (filteredOwnedWorlds.length > 0 || worlds.length === 0 || loading) && <div className="p-3 border-b border-neutral-100">
            <div className="flex items-center justify-between px-2.5 mb-2">
              <span className="flex items-center gap-2 text-sm font-bold text-neutral-900">
                <Boxes size={16} className="text-neutral-500" /> 내 월드
                {!loading && worlds.length > 0 && <span className="text-[11px] text-neutral-600 bc-stat-num">{worlds.length}</span>}
              </span>

            </div>

            <div className="space-y-0.5">
              {loading ? (
                /* 블록셀 스켈레톤 — 월드 행 자리 표시 */
                <div className="space-y-1.5" aria-label="불러오는 중">
                  <div className="bc-skeleton h-[52px] rounded-xl" />
                  <div className="bc-skeleton h-[52px] rounded-xl" />
                  <div className="bc-skeleton h-[52px] rounded-xl" />
                </div>
              ) : loadError && worlds.length === 0 ? (
                /* 오류 상태 — 조회 실패를 "월드 없음"으로 위장하지 않는다(데이터 소실 공포 방지) */
                <div className="px-3 py-4 rounded-xl border border-rose-200 bg-rose-50/60 text-center">
                  <p className="text-[11px] text-rose-600 font-bold leading-relaxed">목록을 불러오지 못했습니다.</p>
                  <button
                    onClick={handleManualRefresh}
                    disabled={refreshing}
                    className="mt-2 inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-1.5 rounded-lg bg-white border border-rose-200 text-rose-600 hover:bg-rose-50 transition-colors disabled:opacity-50"
                  >
                    <RefreshCw size={11} className={refreshing ? "animate-spin" : ""} /> 다시 시도
                  </button>
                </div>
              ) : worlds.length === 0 ? (
                /* 빈 상태 — 첫 월드 생성 유도(기존 생성 플로우 연결) */
                <div className="px-3 py-4 rounded-xl border border-dashed border-neutral-200 text-center">
                  <p className="text-[11px] text-neutral-400 leading-relaxed">아직 월드가 없습니다.</p>
                  {!readOnly && !invitedLoadError && (
                    <button
                      onClick={() => setModalOpen(true)}
                      data-world-action="primary"
                      className="mt-2 inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-1.5 rounded-lg bg-[#1E2022] text-white hover:bg-neutral-700 transition-colors"
                    >
                      <Plus size={12} /> 첫 월드 만들기
                    </button>
                  )}
                </div>
              ) : (
                filteredOwnedWorlds.map((w) => <WorldRow key={w.id} world={w} active={view === "world" && selectedWorldId === w.id} onClick={() => selectWorld(w.id)} />)
              )}
            </div>
          </div>}

          {/* 초대된 월드 */}
          {filteredInvitedWorlds.length > 0 && (
            <div className="p-3">
              <div className="px-2.5 mb-2 flex items-center gap-1.5 text-[11px] font-mono font-bold tracking-wide uppercase text-neutral-500 select-none">
                <span data-world-accent="fill" className="w-1 h-1 rounded-full" aria-hidden /> 초대된 월드
              </div>
              <div className="space-y-0.5">
                {filteredInvitedWorlds.map((w) => (
                  <WorldRow key={w.id} world={w} shared active={view === "world" && selectedWorldId === w.id} onClick={() => selectWorld(w.id)} />
                ))}
              </div>
            </div>
          )}

          {/* 받은 양도 요청 — 읽기 전용 조회에서는 수락/거절 불가(목록 숨김) */}
          {!readOnly && incoming.length > 0 && (
            <div className="p-3">
              <div className="px-2.5 mb-2 flex items-center gap-1.5 text-[11px] font-mono font-bold tracking-wide uppercase text-amber-600 select-none">
                <span className="w-1 h-1 rounded-full bg-amber-400" aria-hidden /> 받은 양도
              </div>
              <div className="space-y-1.5">
                {incoming.map((t) => (
                  <div key={t.id} className="px-2.5 py-2 rounded-lg bg-amber-50 border border-amber-100">
                    <div className="text-xs font-medium text-neutral-700 truncate">{t.name}</div>
                    <div className="text-[11px] text-neutral-500 mb-1.5">{t.fromName} 님이 양도 · {formatBytes(t.sizeBytes)}</div>
                    <div className="flex gap-1">
                      <button onClick={() => handleAcceptTransfer(t.id)} disabled={busy} data-world-action="primary" className="min-h-11 flex-1 text-xs font-bold py-2 rounded-md text-white disabled:opacity-50">수락</button>
                      <button onClick={() => handleRejectTransfer(t.id)} disabled={busy} className="min-h-11 flex-1 text-xs font-bold py-2 rounded-md bg-white border border-neutral-200 text-neutral-500 hover:bg-neutral-50 disabled:opacity-50">거절</button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
              </aside>
              <div ref={worldContentRef} id="build-world-detail" tabIndex={-1} aria-label={selected ? `${selected.name} 관리` : "월드 상세"} className={workspaceStyles.worldContent}>
          {selected && draftsReady ? (
            <WorldDetail
              key={`${selected.id}:${selected.owned && !readOnly ? "owner" : "guest"}`}
              world={selected}
              workspaceActive={view === "world"}
              draft={selected.owned && !readOnly ? worldDrafts[selected.id] : undefined}
              draftStorageAvailable={draftStorageAvailable}
              onDraftChange={rememberWorldDraft}
              actionMessage={message}
              onClearMessage={() => setMessage(null)}
              busy={busy}
              liveBusy={liveBusy}
              ruleBusy={ruleBusy}
              readOnly={readOnly}
              locked={quotaState === "locked"}
              onToggleRule={(key, next) => handleToggleRule(selected, key, next)}
              onSetting={(key, value) => handleSetting(selected, key, value)}
              onBorder={(size) => handleBorder(selected, size)}
              onBorderCenter={(x, z) => handleBorderCenter(selected, x, z)}
              onBorderCenterToPlayer={() => handleBorderCenterToPlayer(selected)}
              onBackup={() => openWorldRequest("backup", selected)}
              onDuplicate={() => openWorldRequest("duplicate", selected)}
              onDownload={() => openDownload(selected)}
              onDeactivate={() => openWorldRequest("deactivate", selected)}
              onDelete={() => openWorldRequest("delete", selected)}
              onRestore={() => handleRestore(selected)}
              onRename={(newName) => handleRename(selected, newName)}
              onSetIcon={(icon) => handleSetIcon(selected, icon)}
              onInvite={(name, withEdit) => handleInvite(selected, name, withEdit)}
              onKick={(name) => handleKick(selected, name)}
              onSetMemberPerm={(name, perm, value) => handleSetMemberPerm(selected, name, perm, value)}
              onTransfer={(name) => handleTransfer(selected, name)}
              onCancelTransfer={() => handleCancelTransfer(selected)}
              onLeave={() => handleLeaveWorld(selected)}
              onExploreShare={(shared) => (shared ? openWorldRequest("explore", selected) : handleExploreShare(selected, false))}
              onTeleport={() => handleTeleport(selected)}
              teleportBusy={teleportBusy}
              mapTiles={mapTiles}
            />
          ) : (loadError || invitedLoadError) && allWorlds.length === 0 ? (
            /* 오류 상태 — 세션 만료/일시 오류를 빈 화면으로 위장하지 않고 재시도를 유도 */
            <div className={workspaceStyles.worldEmpty}>
              <div className="w-16 h-16 rounded-2xl bg-white border border-rose-200 flex items-center justify-center mb-4">
                <ShieldAlert size={26} className="text-rose-400" />
              </div>
              <p className="text-sm font-bold text-neutral-800">대시보드를 불러오지 못했습니다.</p>
              <p className="text-xs text-neutral-500 mt-1">일시적인 오류이거나 로그인이 만료되었을 수 있어요. 다시 시도해 주세요.</p>
              <button
                onClick={handleManualRefresh}
                disabled={refreshing}
                data-world-action="primary"
                className="mt-4 flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#1E2022] text-white text-sm font-bold hover:bg-neutral-700 transition-colors disabled:opacity-50"
              >
                <RefreshCw size={14} className={refreshing ? "animate-spin" : ""} /> 다시 시도
              </button>
            </div>
          ) : (
            /* 빈 상태 — 월드 미선택/미보유. 미보유면 생성 플로우로 바로 연결. */
            <div className={workspaceStyles.worldEmpty}>
              <div className="w-16 h-16 rounded-2xl bg-white border border-neutral-200 flex items-center justify-center mb-4">
                <Boxes size={26} className="text-neutral-300" />
              </div>
              <p className="text-sm text-neutral-500">
                {allWorlds.length === 0 ? "아직 월드가 없습니다. 첫 월드를 만들어보세요." : "목록에서 관리할 월드를 선택하세요."}
              </p>
              {!readOnly && allWorlds.length === 0 && (
                <button
                  onClick={() => setModalOpen(true)}
                  data-world-action="primary"
                  className="mt-4 flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#1E2022] text-white text-sm font-bold hover:bg-neutral-700 transition-colors"
                >
                  <Plus size={15} /> 첫 월드 만들기
                </button>
              )}
            </div>
          )}
              </div>
            </div>
          </section>
        </main>
      </div>

      {/* 액션 결과 토스트 — 우하단 고정. 하단(게임룰·멤버·지도)에서 작업해도 결과가 항상 보인다. */}
      <Toast message={message} onClose={() => setMessage(null)} />
      <WorkspacePortal>
      <WorldCreateModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        onDone={handleWorldCreated}
        onRefresh={() => { setWorldSearch(""); setWorldFilter("all"); setWorldListOpen(true); void load(); }}
        quota={quota ? { usedBytes: quota.usedBytes, totalBytes: quota.totalBytes } : null}
        speedMultiplier={speedMult}
      />
      {worldRequest && confirmType && <ConfirmModal key={`${worldRequest.world.id}:${confirmType}`} type={confirmType} worldName={worldRequest.world.name} busy={busy} error={message?.type === "error" ? message.text : null} onConfirm={runConfirm} onClose={() => !worldMutationRef.current && setWorldRequest(null)} />}
      {worldRequest?.kind === "duplicate" && <DuplicateWorldModal key={worldRequest.world.id} open worldName={worldRequest.world.name} busy={busy} error={duplicateError || (message?.type === "error" ? message.text : null)} onConfirm={runDuplicate} onClose={() => !worldMutationRef.current && setWorldRequest(null)} />}
      <ExploreShareWarningModal
        open={worldRequest?.kind === "explore"}
        worldName={worldRequest?.world.name || ""}
        busy={busy}
        error={message?.type === "error" ? message.text : null}
        onConfirm={async () => {
          if (worldRequest?.kind === "explore" && await handleExploreShare(worldRequest.world, true)) setWorldRequest(null);
        }}
        onClose={() => !worldMutationRef.current && setWorldRequest(null)}
      />
      {transferOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => !transferBusy && setTransferOpen(false)}>
          <div className="w-full max-w-sm bg-white rounded-2xl shadow-xl p-5" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-1">
              <h3 className="text-base font-black flex items-center gap-2"><Send size={16} className="text-amber-500" /> 코인 송금</h3>
              <button type="button" onClick={() => !transferBusy && setTransferOpen(false)} className="text-neutral-400 hover:text-neutral-700 disabled:opacity-50" disabled={transferBusy}>
                <X size={18} />
              </button>
            </div>
            <p className="text-xs text-neutral-500 mb-4 flex items-center gap-1">
              <Coins size={12} className="text-amber-500" /> 내 잔액{" "}
              {balance !== null ? <span className="bc-stat-num text-neutral-700">{balance.toLocaleString(undefined, { maximumFractionDigits: 0 })}</span> : "—"}코인
            </p>
            <label className="block text-xs font-bold text-neutral-600 mb-1">받는 사람 (마인크래프트 닉네임)</label>
            <input
              value={transferTo}
              onChange={(e) => setTransferTo(e.target.value)}
              disabled={transferBusy}
              placeholder="닉네임"
              className="w-full mb-3 px-3 py-2 rounded-lg border border-neutral-200 text-sm focus:outline-none focus:ring-2 focus:ring-amber-200 disabled:bg-neutral-50"
            />
            <label className="block text-xs font-bold text-neutral-600 mb-1">보낼 코인</label>
            <input
              type="number"
              min={1}
              step={1}
              value={transferAmt}
              onChange={(e) => setTransferAmt(e.target.value)}
              disabled={transferBusy}
              placeholder="0"
              className="w-full mb-4 px-3 py-2 rounded-lg border border-neutral-200 text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-amber-200 disabled:bg-neutral-50"
            />
            <div className="flex gap-2 justify-end">
              <button type="button" onClick={() => setTransferOpen(false)} disabled={transferBusy} className="px-3 py-2 rounded-lg text-sm font-bold text-neutral-600 hover:bg-neutral-100 disabled:opacity-50">
                취소
              </button>
              <button type="button" onClick={handleSendCoins} disabled={transferBusy} className="px-4 py-2 rounded-lg text-sm font-bold bg-amber-500 text-white hover:bg-amber-600 disabled:opacity-60 flex items-center gap-1.5">
                <Send size={14} /> {transferBusy ? "보내는 중…" : "보내기"}
              </button>
            </div>
          </div>
        </div>
      )}
      {downloadRestoreReady && downloadTarget && (
        <DownloadModal
          key={`${downloadResumeScope}:${downloadTarget.id}:${downloadSession}`}
          open={downloadOpen}
          worldId={downloadTarget.id}
          worldName={downloadTarget.name}
          active={currentDownloadWorld?.status === "active"}
          backups={currentDownloadWorld?.backups ?? []}
          worldSizeBytes={currentDownloadWorld?.sizeBytes ?? 0}
          speedMultiplier={speedMult}
          resumeScope={downloadResumeScope}
          initialResume={initialDownloadResume}
          onClose={() => setDownloadOpen(false)}
          onStateChange={setDownloadState}
          onRefresh={load}
        />
      )}
      {downloadRestoreReady && downloadTarget && !downloadOpen && downloadState && !["list", "done"].includes(downloadState.phase) && <div className={workspaceStyles.downloadTask} role="status">
        <div><strong>{downloadTarget.name}</strong><span>{downloadRunning ? "다운로드 준비 중 · 다른 작업을 계속할 수 있습니다" : downloadState.phase === "height" ? "높이 확인 완료 · 다운로드를 계속해 주세요" : downloadState.phase === "error" ? "다운로드 확인이 필요합니다" : "다운로드 준비 완료 · 백업 목록에도 보관됩니다"}</span>{downloadState.persistenceError && <span role="alert">작업 정보를 보관하지 못했습니다. 확인이 끝날 때까지 이 페이지를 유지해 주세요.</span>}</div>
        <button type="button" onClick={() => setDownloadOpen(true)}>진행 상태 보기</button>
        {!downloadRunning && <button type="button" aria-label="다운로드 알림 닫기" onClick={dismissDownloadTask}><X size={18} /></button>}
      </div>}
      </WorkspacePortal>
    </div>
  );
}

function IconImg({ iconKey, size }: { iconKey: string | null; size: number }) {
  const [err, setErr] = useState(false);
  const src = worldIconSrc(iconKey);
  if (src && !err) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={src}
        alt=""
        onError={() => setErr(true)}
        style={{ width: size, height: size, imageRendering: "pixelated" }}
        className="object-cover rounded"
      />
    );
  }
  return (
    <span className="rounded bg-neutral-100 flex items-center justify-center" style={{ width: size, height: size }}>
      <Boxes size={Math.round(size * 0.5)} className="text-neutral-400" />
    </span>
  );
}

// 헤더 아이콘 — 소유자는 클릭해 프리셋(또는 기본)으로 변경. 비소유/잠금 시엔 단순 표시.
function IconEditor({ world, editable, onSetIcon }: { world: World; editable: boolean; onSetIcon: (icon: string | null) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("mousedown", onDoc);
    return () => window.removeEventListener("mousedown", onDoc);
  }, [open]);

  if (!editable) return <IconImg iconKey={world.icon} size={48} />;

  const pick = (icon: string | null) => {
    onSetIcon(icon);
    setOpen(false);
  };

  return (
    <div className="relative shrink-0" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title="아이콘 변경"
        className="group relative rounded-lg overflow-hidden focus:outline-none focus:ring-1 focus:ring-black"
      >
        <IconImg iconKey={world.icon} size={48} />
        <span className="absolute inset-0 flex items-center justify-center bg-black/0 group-hover:bg-black/40 transition-colors">
          <Pencil size={14} className="text-white opacity-0 group-hover:opacity-100" />
        </span>
      </button>
      {open && (
        <div className="absolute z-30 mt-2 left-0 w-64 bg-white border border-neutral-200 rounded-xl shadow-lg p-3">
          <div className="text-[11px] text-neutral-500 font-bold mb-1.5">아이콘 변경</div>
          <div className="grid grid-cols-6 gap-1.5">
            <button
              type="button"
              onClick={() => pick(null)}
              title="기본"
              data-world-icon
              data-selected={world.icon == null}
              className={`aspect-square rounded-lg border flex items-center justify-center ${world.icon == null ? "border-black ring-1 ring-black" : "border-neutral-200 hover:border-neutral-400"
                }`}
            >
              <Boxes size={16} className="text-neutral-400" />
            </button>
            {WORLD_ICONS.map((ic) => (
              <button
                key={ic.key}
                type="button"
                onClick={() => pick(ic.key)}
                title={ic.label}
                data-world-icon
                data-selected={world.icon === ic.key}
                className={`aspect-square rounded-lg border flex items-center justify-center overflow-hidden ${world.icon === ic.key ? "border-black ring-1 ring-black" : "border-neutral-200 hover:border-neutral-400"
                  }`}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={ic.src} alt={ic.label} style={{ imageRendering: "pixelated" }} className="w-6 h-6 object-cover rounded" />
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function WorldRow({ world, active, shared, onClick }: { world: World; active: boolean; shared?: boolean; onClick: () => void }) {
  const archived = world.status === "archived";
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? "true" : undefined}
      title={`${world.name} · ${formatBytes(world.sizeBytes)}`}
      className={`w-full min-h-14 text-left px-2.5 py-2 rounded-xl transition-colors motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-800 flex items-center gap-2.5 ${workspaceStyles.worldRow} ${archived ? "opacity-60" : ""}`}
    >
      <IconImg iconKey={world.icon} size={32} />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <span className={`block text-sm font-bold truncate ${workspaceStyles.worldRowTitle}`}>{world.name}</span>
          {active && <span className={`w-1 h-1 rounded-full shrink-0 ${workspaceStyles.worldRowMarker}`} aria-hidden />}
          {world.source === "import" && <span className="text-[10px] font-bold px-1 py-px rounded bg-violet-50 text-violet-700 shrink-0">삽입</span>}
          {world.source === "duplicate" && <span className="text-[10px] font-bold px-1 py-px rounded bg-sky-50 text-sky-700 shrink-0">복제</span>}
          {archived && <span className="text-[10px] font-bold px-1 py-px rounded bg-neutral-200 text-neutral-600 shrink-0">비활성</span>}
        </span>
        {/* 메타(픽셀 뉴메럴): 내 월드 = 버전 · 용량 · 업로드날짜 / 공유된 월드 = 버전 · 날짜 · 용량 · 소유자 */}
        <span className={`block text-[11px] truncate ${workspaceStyles.worldRowMeta}`}>
          <span className="bc-stat-num">{world.version || "?"}</span>
          {shared ? (
            <> · {fmtDate(world.createdAt)} · <span className="bc-stat-num">{formatBytes(world.sizeBytes)}</span> · {world.ownerName}</>
          ) : (
            <> · <span className="bc-stat-num">{formatBytes(world.sizeBytes)}</span> · {fmtDate(world.createdAt)}</>
          )}
        </span>
      </span>
      {world.status === "provisioning" && <span className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0" title="프로비저닝 중" />}
    </button>
  );
}

function WorldDetail({
  world,
  workspaceActive,
  draft,
  draftStorageAvailable,
  onDraftChange,
  actionMessage,
  onClearMessage,
  busy,
  liveBusy,
  ruleBusy,
  locked,
  readOnly = false,
  onToggleRule,
  onSetting,
  onBorder,
  onBorderCenter,
  onBorderCenterToPlayer,
  onBackup,
  onDuplicate,
  onDownload,
  onDeactivate,
  onDelete,
  onRestore,
  onRename,
  onSetIcon,
  onInvite,
  onKick,
  onSetMemberPerm,
  onTransfer,
  onCancelTransfer,
  onLeave,
  onExploreShare,
  onTeleport,
  teleportBusy = false,
  mapTiles = false,
}: {
  world: World;
  workspaceActive: boolean;
  draft?: WorldDraft;
  draftStorageAvailable: boolean;
  onDraftChange?: (id: string, draft: WorldDraft) => void;
  actionMessage: ToastMsg;
  onClearMessage: () => void;
  busy: boolean;
  liveBusy: boolean;
  ruleBusy: string | null;
  locked: boolean;
  readOnly?: boolean;
  onToggleRule: (key: string, next: boolean) => void;
  onSetting: (key: string, value: string | number | boolean) => Promise<boolean> | boolean;
  onBorder: (size: number) => void;
  onBorderCenter: (x: number, z: number) => void;
  onBorderCenterToPlayer: () => void;
  onBackup: () => void;
  onDuplicate: () => void;
  onDownload: () => void;
  onDeactivate: () => void;
  onDelete: () => void;
  onRestore: () => void;
  onRename: (newName: string) => Promise<boolean>;
  onSetIcon: (icon: string | null) => void;
  onInvite: (name: string, withEdit?: boolean) => Promise<boolean> | boolean;
  onKick: (name: string) => void;
  onSetMemberPerm: (name: string, perm: string, value: boolean) => void;
  onTransfer: (name: string) => Promise<boolean> | boolean;
  onCancelTransfer: () => void;
  onLeave: () => void;
  onExploreShare?: (shared: boolean) => void;
  onTeleport?: () => void;
  teleportBusy?: boolean;
  /** 월드 지도를 새 타일 지도로(서버 BLOCKCANVAS_MAP_TILES=1). 타일이 아직 없는 월드는 기존 Dynmap 지도. */
  mapTiles?: boolean;
}) {
  const flagEntries = FLAGS.map((f) => ({ ...f, v: world.flags?.[f.key] }));
  const archived = world.status === "archived";
  const active = world.status === "active";
  // 읽기 전용(어드민 조회)에서는 모든 소유자/권한 기반 동작을 비활성화한다.
  const canGamerule = !readOnly && (world.owned || !!world.myPerms?.gamerule);
  const editable = canGamerule && active && !locked; // 게임룰/설정 편집 가능
  const canBackup = !readOnly && (world.owned || !!world.myPerms?.backup);
  const canDownload = !readOnly && (world.owned || !!world.myPerms?.download);
  const canInvite = !readOnly && (world.owned || !!world.myPerms?.invite); // 부반장: 멤버 초대
  const canKick = !readOnly && (world.owned || !!world.myPerms?.kick); // 부반장: 멤버 추방
  const ownerControls = world.owned && !readOnly; // 소유자 전용 변경 컨트롤(읽기 전용 조회 시 숨김)
  const borderEditable = ownerControls && active && !locked;
  const difficulty = typeof world.flags?.difficulty === "string" ? (world.flags.difficulty as string) : "";
  const gamemode = typeof world.flags?.gamemode === "string" ? (world.flags.gamemode as string) : "";
  const tick = typeof world.flags?.randomTickSpeed === "number" ? (world.flags.randomTickSpeed as number) : 3;
  const worldTime = typeof world.flags?.time === "number" ? (world.flags.time as number) : null; // 현재 인게임 시간(틱)
  const timeFixed = world.flags?.doDaylightCycle === false; // 낮/밤 순환 꺼짐 = 시간 고정
  const worldWeather = typeof world.flags?.weather === "string" ? (world.flags.weather as string) : null; // clear|rain|thunder
  const weatherFixed = world.flags?.doWeatherCycle === false; // 날씨 변화 꺼짐 = 날씨 고정
  const explosionOn = world.flags?.explosionBlocked === true;
  // 개인 월드 보호 오버라이드(기본=서버 보호 ON). allow*=미설정 시 차단, trampleProtect=미설정 시 보호.
  const allowItemDrop = world.flags?.allowItemDrop === true;
  const allowRedstone = world.flags?.allowRedstone === true;
  const allowPhysics = world.flags?.allowPhysics === true;
  const trampleProtect = world.flags?.trampleProtect !== false;
  const blockFriendlyMobs = world.flags?.blockFriendlyMobs === true; // 미설정=차단 안 함
  const settingBusy = busy || ruleBusy !== null || liveBusy;
  const inputRequest = useRef(false);
  const submitInput = async (operation: () => unknown) => {
    if (inputRequest.current || busy || readOnly) return;
    inputRequest.current = true;
    try { return await operation(); }
    finally { inputRequest.current = false; }
  };

  const [detailTab, setDetailTab] = useState<"overview" | "members" | "settings" | "map">("overview");
  const [visitedMapWorld, setVisitedMapWorld] = useState<string | null>(null);
  if (detailTab === "map" && active && world.mvWorld && visitedMapWorld !== world.mvWorld) {
    setVisitedMapWorld(world.mvWorld);
  }
  // 지도 링크 공유(소유자 전용·새 타일 지도일 때만): 링크를 받은 사람은 로그인 없이 지도만 둘러본다(WorldMapShareDialog).
  const [mapShareOpen, setMapShareOpen] = useState(false);
  const canShareMap = ownerControls && active && mapTiles && !!world.mvWorld;
  const [settingGroup, setSettingGroup] = useState<"gameplay" | "climate" | "space" | "rules">("climate");
  const detailJumpPending = useRef<"menu" | "quick" | null>(null);
  const jumpTo = useWorkspaceJump(workspaceActive);
  const detailMenuRef = useRef<HTMLDivElement>(null);
  const managementRef = useRef<HTMLDetailsElement>(null);
  const borderSectionRef = useRef<HTMLDivElement>(null);
  const timeSectionRef = useRef<HTMLDivElement>(null);
  const weatherSectionRef = useRef<HTMLDivElement>(null);
  const detailTabs = [
    { id: "overview", label: "월드 정보", icon: Boxes },
    { id: "members", label: "멤버 관리", icon: Users },
    { id: "settings", label: "환경 설정", icon: Layers },
    { id: "map", label: "지도", icon: MapIcon },
  ] as const;
  const tabPrefix = `world-detail-${world.id}`;
  const openDetailTab = (tab: typeof detailTab) => {
    if (!workspaceActive) return;
    setPermBubble(null);
    setProtectOpen(false);
    if (tab === detailTab) {
      detailJumpPending.current = null;
      jumpTo(detailMenuRef.current, { align: "start", focus: false, highlight: false });
      return;
    }
    detailJumpPending.current = "menu";
    setDetailTab(tab);
  };
  const openQuickTab = (tab: "members" | "settings") => {
    if (!workspaceActive) return;
    setPermBubble(null);
    setProtectOpen(false);
    if (tab === detailTab) {
      detailJumpPending.current = null;
      jumpTo((tab === "members" ? document.getElementById(`${tabPrefix}-invite-name`) : null) ?? document.getElementById(`${tabPrefix}-panel-${tab}`));
      return;
    }
    detailJumpPending.current = "quick";
    setDetailTab(tab);
  };
  useEffect(() => {
    const pending = detailJumpPending.current;
    detailJumpPending.current = null;
    if (!pending || !workspaceActive) return;
    if (pending === "menu") jumpTo(detailMenuRef.current, { align: "start", focus: false, highlight: false });
    else jumpTo((detailTab === "members" ? document.getElementById(`${tabPrefix}-invite-name`) : null) ?? document.getElementById(`${tabPrefix}-panel-${detailTab}`));
  }, [detailTab, tabPrefix, workspaceActive, jumpTo]);
  const [editingName, setEditingName] = useState(ownerControls && draft?.name !== undefined);
  const [permBubble, setPermBubble] = useState<string | null>(null); // 권한 버블이 열린 멤버 이름
  const [nameDraft, setNameDraft] = useState(draft?.name ?? world.name);
  const [nameSource, setNameSource] = useState(world.name);
  const [inviteInput, setInviteInput] = useState("");
  const [inviteEdit, setInviteEdit] = useState(true); // 초대와 함께 빌드(편집) 권한 부여 — 기본 ON("초대했는데 빌드 불가" 함정 방지)
  const [transferInput, setTransferInput] = useState("");
  const [borderDraft, setBorderDraft] = useState(draft?.border ?? String(world.border));
  const [borderCenterXDraft, setBorderCenterXDraft] = useState(draft?.centerX ?? String(world.borderCenterX));
  const [borderCenterZDraft, setBorderCenterZDraft] = useState(draft?.centerZ ?? String(world.borderCenterZ));
  const [protectOpen, setProtectOpen] = useState(false); // 월드 보호 설정 모달
  const [confirmMobRemoval, setConfirmMobRemoval] = useState(false);
  // Server-confirmed border changes update drafts without resetting the selected detail tab.
  const confirmedBorder = `${world.border}:${world.borderCenterX}:${world.borderCenterZ}`;
  const [draftBorderSource, setDraftBorderSource] = useState(confirmedBorder);
  if (draftBorderSource !== confirmedBorder) {
    const [previousBorder, previousX, previousZ] = draftBorderSource.split(":");
    setDraftBorderSource(confirmedBorder);
    setBorderDraft(current => current === previousBorder ? String(world.border) : current);
    setBorderCenterXDraft(current => current === previousX ? String(world.borderCenterX) : current);
    setBorderCenterZDraft(current => current === previousZ ? String(world.borderCenterZ) : current);
  }
  if (nameSource !== world.name) {
    setNameSource(world.name);
    if (nameDraft === nameSource) setNameDraft(world.name);
  }
  useEffect(() => {
    const pending: WorldDraft = {};
    if (ownerControls) {
      if (nameDraft !== world.name) pending.name = nameDraft;
      if (borderDraft !== String(world.border)) pending.border = borderDraft;
      if (borderCenterXDraft !== String(world.borderCenterX)) pending.centerX = borderCenterXDraft;
      if (borderCenterZDraft !== String(world.borderCenterZ)) pending.centerZ = borderCenterZDraft;
    }
    onDraftChange?.(world.id, pending);
  }, [ownerControls, world.id, world.name, world.border, world.borderCenterX, world.borderCenterZ, nameDraft, borderDraft, borderCenterXDraft, borderCenterZDraft, onDraftChange]);
  const hasPendingDraft = ownerControls && (nameDraft !== world.name || borderDraft !== String(world.border) || borderCenterXDraft !== String(world.borderCenterX) || borderCenterZDraft !== String(world.borderCenterZ));
  const resetDraft = () => {
    setNameDraft(world.name);
    setEditingName(false);
    setBorderDraft(String(world.border));
    setBorderCenterXDraft(String(world.borderCenterX));
    setBorderCenterZDraft(String(world.borderCenterZ));
  };
  const borderSize = Number(borderDraft);
  const borderValid = Number.isInteger(borderSize) && borderSize >= WORLD_BORDER_MIN && borderSize <= WORLD_BORDER_MAX;
  const borderCenter = validateWorldBorderCenter(borderCenterXDraft, borderCenterZDraft);
  const borderCenterChanged = borderCenter.ok
    && (borderCenter.x !== world.borderCenterX || borderCenter.z !== world.borderCenterZ);
  const saveBorder = async () => {
    if (borderEditable && !settingBusy && borderValid && borderSize !== world.border) await submitInput(() => onBorder(borderSize));
  };

  const saveBorderCenter = async () => {
    if (borderEditable && !settingBusy && borderCenter.ok && borderCenterChanged) await submitInput(() => onBorderCenter(borderCenter.x, borderCenter.z));
  };
  const saveName = async () => {
    if (!ownerControls || locked || busy) return;
    if (await submitInput(() => onRename(nameDraft))) setEditingName(false);
  };
  const doInvite = async () => {
    const n = inviteInput.trim();
    if (canInvite && !busy && n.length >= 2 && await submitInput(() => onInvite(n, inviteEdit))) setInviteInput("");
  };
  const doTransfer = async () => {
    const n = transferInput.trim();
    if (ownerControls && active && !busy && n.length >= 2 && await submitInput(() => onTransfer(n))) setTransferInput("");
  };

  // 백업 24시간 쿨다운 사전 계산 — 실패 후에야 알리지 않고 버튼에서 미리 보여준다.
  // 렌더 중 Date.now() 호출을 피해 효과에서 계산(분 단위 갱신으로 남은 시간이 실시간 감소).
  const [backupCoolMs, setBackupCoolMs] = useState(0);
  useEffect(() => {
    const compute = () => {
      if (!world.lastBackupAt) {
        setBackupCoolMs(0);
        return;
      }
      const t = new Date(world.lastBackupAt).getTime();
      setBackupCoolMs(Number.isFinite(t) ? Math.max(0, t + 24 * 60 * 60 * 1000 - Date.now()) : 0);
    };
    const t0 = setTimeout(compute, 0);
    const iv = setInterval(compute, 60_000);
    return () => {
      clearTimeout(t0);
      clearInterval(iv);
    };
  }, [world.id, world.lastBackupAt]);

  // 지도 플레이어 메뉴 — 멤버 여부(캐시)로 유력 액션을 위에 두되, 권한이 있는 두 액션을 모두 노출(막다른 길 방지).
  const buildWorldMapActions = (player: string): MapPlayerAction[] => {
    const invite: MapPlayerAction | null = canInvite ? { label: `'${world.name}' 에 초대`, run: (p) => onInvite(p) } : null;
    const kick: MapPlayerAction | null = canKick ? { label: `'${world.name}' 에서 추방`, run: (p) => onKick(p), danger: true } : null;
    const isMember = world.trusted.some((m) => (m.name || "").toLowerCase() === player.toLowerCase());
    return (isMember ? [kick, invite] : [invite, kick]).filter((a): a is MapPlayerAction => a !== null);
  };
  const backupReason = busy ? "진행 중인 작업이 끝나면 사용할 수 있습니다." : !active ? "활성 상태인 월드만 백업할 수 있습니다." : locked ? "용량 초과 잠금을 해제한 뒤 백업할 수 있습니다." : backupCoolMs > 0 ? `${fmtCooldown(backupCoolMs)} 후 다시 백업할 수 있습니다.` : "현재 월드를 ZIP으로 보관 · 24시간에 한 번";

  const dynmapWorldMap = world.mvWorld ? (
    <EmbeddedWorldMap
      active={workspaceActive && detailTab === "map"}
      world={world.mvWorld}
      x={world.borderCenterX}
      z={world.borderCenterZ}
      title={`월드 ${world.name}`}
      className={worldDetailStyles.mapFrame}
      playerActions={buildWorldMapActions}
    />
  ) : null;

  return (
    <div className={`space-y-5 ${worldDetailStyles.detail}`}>
      {/* 헤더 + 액션 — 화이트 카드(하우스 카드 문법: hover 보더 다크닝 + 크롭마크 점등) */}
      <div className={`bg-white border border-neutral-200 rounded-2xl p-4 md:p-5 ${worldDetailStyles.header}`}>
        <div className="flex items-center gap-3 min-w-0">
          <IconEditor world={world} editable={world.owned && !locked && !readOnly} onSetIcon={onSetIcon} />
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              {editingName && ownerControls ? (
                <span className="flex items-center gap-1.5 min-w-0 flex-wrap">
                  <input
                    autoFocus
                    value={nameDraft}
                    onChange={(e) => setNameDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
                      if (e.key === "Enter") saveName();
                      if (e.key === "Escape") {
                        setEditingName(false);
                        setNameDraft(world.name);
                      }
                    }}
                    maxLength={32}
                    aria-label="월드 이름"
                    className="text-lg font-bold border border-neutral-300 rounded-lg px-2 py-1 w-44 max-w-full focus:outline-none focus:border-black"
                  />
                  <button onClick={saveName} disabled={busy} data-world-action="primary" className="p-1.5 rounded-lg disabled:opacity-40" title="저장" aria-label="월드 이름 저장">
                    {busy ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
                  </button>
                  <button
                    onClick={() => {
                      setEditingName(false);
                      setNameDraft(world.name);
                    }}
                    disabled={busy}
                    className="p-1.5 rounded-lg hover:bg-neutral-100 text-neutral-500 disabled:opacity-40"
                    title="취소"
                    aria-label="월드 이름 변경 취소"
                  >
                    <X size={14} />
                  </button>
                </span>
              ) : (
                <h2 className="text-xl font-bold text-neutral-900 truncate flex items-center gap-1">
                  {world.name}
                  {world.owned && !locked && !readOnly && (
                    <button
                      onClick={() => {
                        setNameDraft(world.name);
                        setEditingName(true);
                      }}
                      className="p-1 rounded text-neutral-300 hover:text-neutral-700 hover:bg-neutral-100"
                      title="이름 변경"
                      aria-label="월드 이름 변경"
                    >
                      <Pencil size={13} />
                    </button>
                  )}
                </h2>
              )}
              <StatusPill status={world.status} />
              {world.source === "import" && <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-violet-50 text-violet-700">삽입</span>}
              {world.source === "duplicate" && <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-sky-50 text-sky-700">복제</span>}
              {!world.owned && <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-sky-50 text-sky-700">초대됨</span>}
            </div>
            <p className="text-xs text-neutral-500 mt-0.5">
              소유자: {world.ownerName} · <span className="bc-stat-num">{world.version || "?"}</span> · 보더{" "}
              <span className="bc-stat-num">{world.border}</span>×<span className="bc-stat-num">{world.border}</span>
            </p>
          </div>
        </div>

        {/* Frequently used actions stay beside the world name; maintenance lives in Overview. */}
        {(canDownload || canInvite || (!readOnly && active && onTeleport)) && (
          <div className={worldDetailStyles.primaryActions}>
            {!readOnly && active && onTeleport && (
              <ActionBtn
                onClick={onTeleport}
                disabled={teleportBusy}
                icon={teleportBusy ? <Loader2 size={15} className="animate-spin" /> : <LogIn size={15} />}
                label="인게임 입장"
                primary
                title="접속 중인 내 캐릭터를 이 월드로 순간이동합니다 (마인크래프트 접속 중일 때만 동작)"
              />
            )}
            {canInvite && active && <ActionBtn onClick={() => openQuickTab("members")} disabled={busy} icon={<UserPlus size={15} />} label="친구 초대" title="초대할 닉네임 입력으로 이동합니다" />}
            {canDownload && (
              <ActionBtn
                onClick={onDownload}
                disabled={busy || (!archived && !active)}
                icon={<Download size={15} />}
                label="다운로드"
                primary={!active || !onTeleport}
                title={busy ? "다른 작업이 끝난 뒤 다운로드할 수 있습니다." : !archived && !active ? "월드가 활성화되면 다운로드할 수 있습니다." : "백업본을 선택하거나 지금 백업한 뒤 다운로드합니다."}
              />
            )}
          </div>
        )}
        {!readOnly && active && onTeleport && <p className={worldDetailStyles.headerHint}>인게임 입장은 마인크래프트 서버에 접속 중일 때 사용할 수 있습니다.</p>}
      </div>

      {(readOnly || locked) && <p className={worldDetailStyles.notice}><Lock size={14} aria-hidden="true" />{readOnly ? "읽기 전용으로 조회 중입니다. 월드 설정은 변경할 수 없습니다." : "저장 용량을 초과해 일부 관리 기능이 잠겼습니다. 용량을 정리한 뒤 다시 시도하세요."}</p>}
      {hasPendingDraft && !readOnly && <div className={worldDetailStyles.draftNotice} role="status"><div><strong>아직 적용하지 않은 입력이 있습니다.</strong><p>{draftStorageAvailable ? "이 탭에서 다른 페이지에 다녀와도 입력을 보관합니다(최대 24시간)." : "브라우저에 입력을 보관하지 못했습니다. 이동하기 전에 저장해 주세요."} 이름은 저장, 보더와 중심 좌표는 적용을 눌러 주세요.</p></div><button type="button" onClick={resetDraft} disabled={busy}>입력 되돌리기</button></div>}

      <div ref={detailMenuRef} id={`${tabPrefix}-menu`} tabIndex={-1} className={worldDetailStyles.tabList} role="tablist" aria-label="월드 상세 메뉴">
        {detailTabs.map((tab, index) => (
          <button
            key={tab.id}
            id={`${tabPrefix}-tab-${tab.id}`}
            type="button"
            role="tab"
            aria-selected={detailTab === tab.id}
            aria-controls={`${tabPrefix}-panel-${tab.id}`}
            tabIndex={detailTab === tab.id ? 0 : -1}
            onClick={() => openDetailTab(tab.id)}
            onKeyDown={(event) => {
              if (event.altKey || event.ctrlKey || event.metaKey) return;
              const nextIndex = event.key === "ArrowRight" ? (index + 1) % detailTabs.length
                : event.key === "ArrowLeft" ? (index - 1 + detailTabs.length) % detailTabs.length
                  : event.key === "Home" ? 0 : event.key === "End" ? detailTabs.length - 1 : null;
              if (nextIndex === null) return;
              event.preventDefault();
              event.stopPropagation();
              openDetailTab(detailTabs[nextIndex].id);
              document.getElementById(`${tabPrefix}-tab-${detailTabs[nextIndex].id}`)?.focus({ preventScroll: true });
            }}
          >
            <tab.icon size={18} aria-hidden="true" />
            <span className={worldDetailStyles.tabLabel}>{tab.label}{tab.id === "members" && <span className={worldDetailStyles.tabCount}>{world.trusted.length}</span>}</span>
          </button>
        ))}
      </div>

      <section id={`${tabPrefix}-panel-overview`} role="tabpanel" aria-labelledby={`${tabPrefix}-tab-overview`} hidden={detailTab !== "overview"} className={`${worldDetailStyles.panel} ${worldDetailStyles.overviewPanel}`}>
      <div className={worldDetailStyles.quickActions} role="group" aria-label="자주 쓰는 월드 작업">
        {canBackup && !archived && <button type="button" onClick={onBackup} disabled={busy || !active || locked || backupCoolMs > 0} aria-label="백업 만들기" title={backupReason}><Archive size={19} aria-hidden="true" /><span><strong>백업 만들기</strong><small>{backupReason}</small></span><Plus size={16} aria-hidden="true" /></button>}
        {ownerControls && archived && <button type="button" onClick={onRestore} disabled={busy || locked} aria-label="월드 활성화" title={locked ? "용량 초과 잠금을 해제한 뒤 활성화할 수 있습니다." : "서버에서 월드를 다시 사용할 수 있게 합니다."}><Power size={19} aria-hidden="true" /><span><strong>월드 활성화</strong><small>{locked ? "용량을 정리한 뒤 사용할 수 있습니다." : "보관 중인 월드를 다시 열기"}</small></span><ArrowUpRight size={16} aria-hidden="true" /></button>}
        {ownerControls && (active || archived) && <button type="button" onClick={onDuplicate} disabled={busy || locked} aria-label="월드 복제하기"><Copy size={19} aria-hidden="true" /><span><strong>월드 복제하기</strong><small>{locked ? "용량을 정리한 뒤 사용할 수 있습니다." : "원본을 보존하고 새 월드 만들기"}</small></span><Plus size={16} aria-hidden="true" /></button>}
      </div>
      {/* 탐방 공유 — 소유자가 켜면 누구나 /탐방 에서 이 월드를 둘러볼 수 있다(빌드는 불가). 유저당 최대 9개. */}
      {ownerControls && (
        <div className={worldDetailStyles.shareCard}>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-xs font-bold text-neutral-700">
              <Globe size={14} aria-hidden="true" /> 탐방 공유
              {world.exploreSuspended && <span className="text-[9px] font-bold px-1 py-px rounded bg-rose-100 text-rose-600">관리자 정지됨</span>}
            </div>
            <div className="text-[11px] text-neutral-500 mt-0.5 leading-snug">
              {world.exploreSuspended
                ? "관리자가 이 월드의 탐방 공유를 정지했습니다."
                : world.exploreShared
                  ? "다른 유저가 인게임 /탐방 에서 이 월드를 둘러볼 수 있어요."
                  : "켜면 누구나 인게임 /탐방 에서 이 월드를 둘러볼 수 있어요. (유저당 최대 9개)"}
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={!!world.exploreShared}
            onClick={() => onExploreShare?.(!world.exploreShared)}
            disabled={busy || !!world.exploreSuspended || !active}
            title="탐방 공유 토글"
            aria-label="탐방 공유"
            className={worldDetailStyles.exploreSwitch}
          >
            <span
              aria-hidden="true"
            />
          </button>
        </div>
      )}

      {archived && (
        <div className="text-xs text-neutral-500 bg-neutral-100 rounded-xl px-4 py-3 flex items-start gap-2">
          <Archive size={14} className="mt-0.5 shrink-0" />
          <span>
            비활성 상태 — 서버에서 내려가(unload) 아카이브에 보관 중입니다. <b>활성화</b>하면 다시 사용할 수 있습니다.
            {world.archivedAt && (
              <> 아카이브 후 90일이 지나면 영구 삭제됩니다 (삭제 예정: <b>{fmtDate(addDays(world.archivedAt, 90))}</b>).</>
            )}
          </span>
        </div>
      )}

        {/* 월드 정보 */}
        <div className={worldDetailStyles.informationSection}>
          <SectionLabel>월드 정보</SectionLabel>
          <div className={`grid grid-cols-2 gap-px bg-neutral-200 rounded-2xl overflow-hidden border border-neutral-200 ${worldDetailStyles.infoGrid}`}>
            <Info icon={<HardDrive size={13} />} label="용량" value={formatBytes(world.sizeBytes)} pixel />
            <Info icon={<Globe size={13} />} label="버전" value={world.version || "?"} pixel />
            <Info icon={<Calendar size={13} />} label="업로드" value={fmtDate(world.createdAt)} />
            <Info icon={<Clock size={13} />} label="최근 저장" value={fmtDate(world.lastSaved)} />
            <Info icon={<Archive size={13} />} label="최근 백업" value={fmtDate(world.lastBackupAt)} />
            <Info icon={<Users size={13} />} label="초대 멤버" value={`${world.trusted.length}명`} />
          </div>
        </div>

        {ownerControls && (
          <details ref={managementRef} id={`${tabPrefix}-management`} tabIndex={-1} className={worldDetailStyles.management}>
            <summary><PowerOff size={15} aria-hidden="true" /><span>월드 관리</span><small>{archived ? "활성화 · 삭제" : "비활성화 · 삭제"}</small><ChevronDown size={15} aria-hidden="true" /></summary>
            <div className={worldDetailStyles.managementBody}>
              <div>
                <h3>{archived ? "월드 다시 활성화" : "월드 비활성화"}</h3>
                <p>{archived ? "보관 중인 월드를 서버에서 다시 사용할 수 있게 합니다." : "서버에서 월드를 내려 90일 동안 보관합니다. 보관 기간 안에는 다시 활성화할 수 있습니다."}</p>
                {archived ? (
                  <ActionBtn onClick={onRestore} disabled={busy || locked} icon={busy ? <Loader2 size={15} className="animate-spin" /> : <Power size={15} />} label="월드 활성화" title={locked ? "용량 초과 잠금 중에는 활성화할 수 없습니다." : "보관 중인 월드를 활성화합니다."} />
                ) : (
                  <ActionBtn onClick={onDeactivate} disabled={busy || !active || locked} icon={<PowerOff size={15} />} label="월드 비활성화" />
                )}
                {(busy || locked || (!archived && !active)) && <p className={worldDetailStyles.disabledReason}>{busy ? "진행 중인 작업이 끝나면 사용할 수 있습니다." : locked ? "용량 초과 잠금을 해제한 뒤 사용할 수 있습니다." : "월드가 활성화된 뒤 사용할 수 있습니다."}</p>}
              </div>
              <div>
                <h3>월드 삭제</h3>
                <p>월드와 백업본을 영구 삭제합니다. 다음 확인 창에서 월드 이름을 입력해야 진행됩니다.</p>
                <ActionBtn onClick={onDelete} disabled={busy} icon={<Trash2 size={15} />} label="월드 삭제" danger />
              </div>
            </div>
          </details>
        )}
      </section>

      <section id={`${tabPrefix}-panel-members`} tabIndex={-1} role="tabpanel" aria-labelledby={`${tabPrefix}-tab-members`} hidden={detailTab !== "members"} className={`${worldDetailStyles.panel} ${worldDetailStyles.membersPanel}`}>
          <div>
            <SectionLabel>초대된 멤버</SectionLabel>
            {/* 멤버 관리 — 화이트 카드로 묶어 크림 캔버스 위에서 한 덩어리로 읽히게 */}
            <div className={worldDetailStyles.membersCard}>
              {world.trusted.length === 0 ? (
                <p className="text-xs text-neutral-400">아직 초대된 멤버가 없습니다.</p>
              ) : ownerControls ? (
                <div className="space-y-1.5">
                  {world.trusted.map((m) => {
                    const granted = PERM_KEYS.filter((pk) => m.perms?.[pk]).length;
                    const open = permBubble === m.name;
                    return (
                      <div key={m.uuid || m.name} className={worldDetailStyles.memberRow}>
                        <McAvatar id={m.uuid} name={m.name} size={22} />
                        <span className="text-xs font-medium text-neutral-700 truncate max-w-[110px]">{m.name}</span>
                        <div className="ml-auto flex items-center gap-1.5">
                          <button
                            onClick={() => setPermBubble(open ? null : m.name)}
                            disabled={busy || locked}
                            data-granted={granted > 0}
                            className={`${worldDetailStyles.memberPermissionButton} flex items-center gap-1 text-[10px] font-bold px-2 py-1 rounded-md transition-colors disabled:opacity-50 ${granted > 0 ? "bg-[#F1EFE8] text-neutral-800 hover:bg-[#E9E6DC]" : "bg-neutral-100 text-neutral-400 hover:bg-neutral-200"
                              }`}
                          >
                            권한 <span className="bc-stat-num">{granted}/{PERM_KEYS.length}</span>
                            <ChevronDown size={11} className={`transition-transform ${open ? "rotate-180" : ""}`} />
                          </button>
                          <button onClick={() => onKick(m.uuid || m.name)} disabled={busy} className={worldDetailStyles.memberRemoveButton} title="제외">
                            <X size={18} />
                          </button>
                        </div>
                        {open && (
                          <>
                            <div className="fixed inset-0 z-10" onClick={() => setPermBubble(null)} />
                            <div className="absolute right-0 top-full mt-1 z-20 w-56 bg-white border border-neutral-200 rounded-xl shadow-lg p-1.5">
                              <div className="px-2 pt-1 pb-1.5 mb-1 text-[11px] font-bold text-neutral-500 border-b border-neutral-100">{m.name} 님 권한</div>
                              {PERM_KEYS.map((pk) => {
                                const on = !!m.perms?.[pk];
                                return (
                                  <button
                                    key={pk}
                                    onClick={() => onSetMemberPerm(m.uuid || m.name, pk, !on)}
                                    disabled={busy || locked}
                                    className="w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg hover:bg-neutral-50 disabled:opacity-50"
                                  >
                                    <span className="text-left">
                                      <span className="block text-xs font-medium text-neutral-700">{PERM_LABELS[pk]}</span>
                                      <span className="block text-[10px] text-neutral-400">{PERM_DESC[pk]}</span>
                                    </span>
                                    <span data-world-toggle={on} className="shrink-0 relative w-9 h-5 rounded-full transition-colors bg-neutral-200">
                                      <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-white shadow-sm transition-all ${on ? "left-[18px]" : "left-0.5"}`} />
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          </>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {world.trusted.map((m) => (
                    <McMemberChip
                      key={m.uuid || m.name}
                      id={m.uuid}
                      name={m.name}
                      onRemove={canKick ? () => onKick(m.uuid || m.name) : undefined}
                      disabled={busy}
                    />
                  ))}
                </div>
              )}
              {canInvite && (
                <>
                  <div className={`${worldDetailStyles.memberInputRow} flex gap-1.5 mt-2`}>
                    <input
                      id={`${tabPrefix}-invite-name`}
                      aria-label="초대할 마인크래프트 닉네임"
                      value={inviteInput}
                      onChange={(e) => setInviteInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
                        if (e.key === "Enter") doInvite();
                      }}
                      placeholder="초대할 닉네임"
                      maxLength={16}
                      className="flex-1 border border-neutral-200 px-2.5 py-1.5 rounded-lg text-xs focus:outline-none focus:border-black"
                    />
                    <button
                      onClick={doInvite}
                      disabled={busy || inviteInput.trim().length < 2}
                      data-world-action="primary"
                      className="flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-bold rounded-lg disabled:opacity-50"
                    >
                      <UserPlus size={12} /> 초대
                    </button>
                  </div>
                  {/* 기본 ON — 예전엔 권한 0으로 초대돼 "초대했는데 빌드 불가" 함정이 있었다 */}
                  <label className="flex items-center gap-1.5 mt-1.5 text-[11px] text-neutral-500 select-none cursor-pointer">
                    <input
                      type="checkbox"
                      checked={inviteEdit}
                      onChange={(e) => setInviteEdit(e.target.checked)}
                      className="w-3.5 h-3.5 accent-[#1E2022] cursor-pointer"
                    />
                    빌드(편집) 권한과 함께 초대 — 끄면 구경만 할 수 있어요
                  </label>
                </>
              )}
              <p className="text-[11px] text-neutral-500 mt-2">
                {world.owned
                  ? "권한 버튼으로 멤버별 기능을 켜고 끕니다. 편집=인게임 빌드, 게임룰/백업/다운로드=웹 기능."
                  : "내게 부여된 권한만 사용할 수 있습니다."}
              </p>
              {ownerControls && active && (
                <div className="mt-3 pt-3 border-t border-neutral-100">
                  <div className="text-[11px] font-bold text-neutral-500 mb-1.5">소유권 양도</div>
                  {world.pendingTransfer ? (
                    <div className="flex items-center gap-2 text-xs bg-amber-50 border border-amber-100 rounded-lg px-2.5 py-1.5">
                      <Clock size={13} className="text-amber-500 shrink-0" />
                      <span className="text-amber-700 truncate">
                        <b>{world.pendingTransfer.name}</b> 님 수락 대기중
                      </span>
                      <button onClick={onCancelTransfer} disabled={busy} className="ml-auto text-[10px] font-bold text-neutral-400 hover:text-rose-600 disabled:opacity-50">
                        취소
                      </button>
                    </div>
                  ) : (
                    <div className={`${worldDetailStyles.memberInputRow} flex gap-1.5`}>
                      <input
                        value={transferInput}
                        onChange={(e) => setTransferInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
                          if (e.key === "Enter") void doTransfer();
                        }}
                        placeholder="양도할 닉네임"
                        maxLength={16}
                        className="flex-1 border border-neutral-200 px-2.5 py-1.5 rounded-lg text-xs focus:outline-none focus:border-black"
                      />
                      <button
                        onClick={doTransfer}
                        disabled={busy || transferInput.trim().length < 2}
                        className="px-2.5 py-1.5 bg-amber-500 hover:bg-amber-600 text-white text-[11px] font-bold rounded-lg disabled:opacity-50"
                      >
                        양도
                      </button>
                    </div>
                  )}
                  <p className="text-[11px] text-neutral-500 mt-1.5">소유권을 넘기면 상대가 수락 시 이 월드가 상대 것이 됩니다 (용량도 이전).</p>
                </div>
              )}
              {!world.owned && !readOnly && (
                <div className="mt-3 pt-3 border-t border-neutral-100">
                  <button
                    onClick={onLeave}
                    disabled={busy}
                    className="w-full flex items-center justify-center gap-1 px-2.5 py-1.5 border border-rose-200 text-rose-600 hover:bg-rose-50 hover:border-rose-300 text-[11px] font-bold rounded-lg transition-colors disabled:opacity-50"
                  >
                    <LogOut size={12} /> 이 월드에서 나가기
                  </button>
                  <p className="text-[11px] text-neutral-400 mt-1.5">초대를 해제하고 이 월드 목록·빌드 권한에서 빠집니다.</p>
                </div>
              )}
            </div>
          </div>
      </section>

        {/* Gamerule */}
        <section id={`${tabPrefix}-panel-settings`} tabIndex={-1} role="tabpanel" aria-labelledby={`${tabPrefix}-tab-settings`} hidden={detailTab !== "settings"} className={`${worldDetailStyles.panel} ${worldDetailStyles.settingsPanel}`}>
          <nav className={worldDetailStyles.settingGroups} aria-label="환경 설정 분류">
            {([{ id: "climate", label: "시간·날씨", icon: Sun }, { id: "gameplay", label: "게임 방식", icon: Boxes }, { id: "space", label: "크기·경계", icon: MapIcon }, { id: "rules", label: "게임 규칙", icon: Layers }] as const).map((group) => <button key={group.id} type="button" aria-pressed={settingGroup === group.id} onClick={() => setSettingGroup(group.id)}><group.icon size={18} aria-hidden="true" />{group.label}</button>)}
          </nav>
          <SectionLabel>
            {settingGroup === "climate" ? "건축하기 좋은 시간과 날씨" : settingGroup === "gameplay" ? "게임모드와 난이도" : settingGroup === "space" ? "월드 높이와 건축 가능한 범위" : "월드 규칙과 보호"}
            {liveBusy && <Loader2 size={11} className="inline ml-1.5 animate-spin text-neutral-400" />}
          </SectionLabel>
          {editable && <p className={worldDetailStyles.settingsHint}>{settingGroup === "space" ? "보더와 중심 좌표는 입력 후 적용 버튼을 눌러야 저장됩니다. 높이 변경은 별도 확인을 거칩니다." : "버튼과 스위치를 바꾸면 서버에 바로 적용됩니다."}</p>}
          {/* 토글류(게임룰 + 폭발방지) — 2열 그리드로 높이 절감 */}
          <div data-world-setting="rules" hidden={settingGroup !== "rules"} className={`grid grid-cols-2 gap-px bg-neutral-200 rounded-2xl overflow-hidden border border-neutral-200 ${worldDetailStyles.rulesGrid}`}>
            {flagEntries.map((f) => {
              const known = typeof f.v === "boolean";
              const on = f.v === true;
              return (
                <div key={f.key} className="bg-white px-3 py-2 flex items-center justify-between gap-2">
                  <span className="text-[13px] text-neutral-700 leading-tight">{f.label}</span>
                  {editable ? (
                    <Toggle label={f.label} on={on} busy={ruleBusy === f.key} disabled={settingBusy} onClick={() => onToggleRule(f.key, !on)} />
                  ) : (
                    <span
                      data-world-state={known && on ? "on" : undefined}
                      className={`text-[11px] font-bold px-2 py-0.5 rounded shrink-0 ${!known ? "bg-neutral-100 text-neutral-400" : on ? "bg-[#1E2022] text-white" : "bg-neutral-100 text-neutral-500"
                        }`}
                    >
                      {!known ? "—" : on ? "켜짐" : "꺼짐"}
                    </span>
                  )}
                </div>
              );
            })}
            {/* 폭발 방지 (Explosion) — 토글 그리드의 8번째 칸 */}
            <div className="bg-white px-3 py-2 flex items-center justify-between gap-2">
              <span className="text-[13px] text-neutral-700 leading-tight">폭발 방지 (Explosion)</span>
              {editable ? (
                <Toggle label="폭발 방지 (Explosion)" on={explosionOn} busy={ruleBusy === "explosionBlocked"} disabled={settingBusy} onClick={() => onSetting("explosionBlocked", !explosionOn)} />
              ) : (
                <span data-world-state={explosionOn ? "on" : undefined} className={`text-[11px] font-bold px-2 py-0.5 rounded shrink-0 ${explosionOn ? "bg-[#1E2022] text-white" : "bg-neutral-100 text-neutral-500"}`}>
                  {explosionOn ? "켜짐" : "꺼짐"}
                </span>
              )}
            </div>
          </div>

          {/* 넓은 설정(게임모드/난이도/랜덤틱) — 풀폭 */}
          <div className="mt-2 bg-white rounded-2xl border border-neutral-200 divide-y divide-neutral-100" data-world-setting="details" hidden={settingGroup === "rules"}>
            {active && <div data-world-setting="space" hidden={settingGroup !== "space"}><WorldHeightControl key={world.id} worldId={world.id} editable={borderEditable && !settingBusy && !busy} /></div>}
            {/* 월드보더 — 디스크 확장 범위에 직접 영향하므로 소유자만 변경 가능. 값은 지름 기준. */}
            <div ref={borderSectionRef} id={`${tabPrefix}-border`} tabIndex={-1} aria-label="월드보더 설정" data-world-setting="space" hidden={settingGroup !== "space"} className="flex items-center justify-between gap-3 px-3 py-2.5 flex-wrap">
              <span className="text-[13px] text-neutral-700 shrink-0">
                월드보더 (지름)
                <span className="ml-1.5 text-[11px] text-neutral-400 bc-stat-num">
                  {world.border.toLocaleString("ko-KR")} × {world.border.toLocaleString("ko-KR")}
                </span>
              </span>
              {borderEditable ? (
                <div className="flex items-center gap-1.5">
                  <input
                    type="number"
                    min={WORLD_BORDER_MIN}
                    max={WORLD_BORDER_MAX}
                    step={1}
                    inputMode="numeric"
                    value={borderDraft}
                    onChange={(e) => setBorderDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
                      if (e.key === "Enter") saveBorder();
                    }}
                    aria-label="월드보더 지름"
                    aria-invalid={!borderValid}
                    className={`w-24 rounded-lg border px-2 py-1 text-right text-xs font-bold bc-stat-num focus:outline-none ${borderValid ? "border-neutral-200 focus:border-black" : "border-rose-300 text-rose-600"}`}
                  />
                  <span className="text-[11px] text-neutral-400">블록</span>
                  <button
                    type="button"
                    onClick={saveBorder}
                    disabled={settingBusy || !borderValid || borderSize === world.border}
                    data-world-action="primary"
                    className="rounded-lg px-2.5 py-1 text-[11px] font-bold disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {ruleBusy === "border" ? <Loader2 size={11} className="animate-spin" /> : "적용"}
                  </button>
                </div>
              ) : (
                <span className="text-[11px] font-bold px-2 py-0.5 rounded bg-neutral-100 text-neutral-500 bc-stat-num">
                  {world.border.toLocaleString("ko-KR")}블록
                </span>
              )}
              {borderEditable && (
                <p className={`basis-full text-right text-[10px] ${borderValid ? "text-neutral-400" : "text-rose-500"}`}>
                  {borderValid
                    ? `${WORLD_BORDER_MIN.toLocaleString("ko-KR")}~${WORLD_BORDER_MAX.toLocaleString("ko-KR")}블록 · 현재 중심을 유지합니다.`
                    : `${WORLD_BORDER_MIN.toLocaleString("ko-KR")}~${WORLD_BORDER_MAX.toLocaleString("ko-KR")} 사이의 정수를 입력하세요.`}
                </p>
              )}
            </div>

            {/* 월드보더 중심 — X/Z 직접 지정 또는 접속 중인 본인 위치 사용. */}
            <div data-world-setting="space" hidden={settingGroup !== "space"} className="flex items-center justify-between gap-3 px-3 py-2.5 flex-wrap">
              <span className="text-[13px] text-neutral-700 shrink-0">
                월드보더 중심 (X/Z)
                <span className="ml-1.5 text-[11px] text-neutral-400 bc-stat-num">
                  {world.borderCenterX.toLocaleString("ko-KR", { maximumFractionDigits: 2 })}, {world.borderCenterZ.toLocaleString("ko-KR", { maximumFractionDigits: 2 })}
                </span>
              </span>
              {borderEditable ? (
                <div className="flex items-center gap-1.5 flex-wrap justify-end">
                  <label className="flex items-center gap-1 text-[11px] text-neutral-400">
                    X
                    <input
                      type="number"
                      min={-WORLD_BORDER_CENTER_MAX}
                      max={WORLD_BORDER_CENTER_MAX}
                      step="0.01"
                      inputMode="decimal"
                      value={borderCenterXDraft}
                      onChange={(e) => setBorderCenterXDraft(e.target.value)}
                      onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) saveBorderCenter(); }}
                      aria-label="월드보더 중심 X"
                      aria-invalid={!borderCenter.ok}
                      className={`w-24 rounded-lg border px-2 py-1 text-right text-xs font-bold bc-stat-num focus:outline-none ${borderCenter.ok ? "border-neutral-200 focus:border-black" : "border-rose-300 text-rose-600"}`}
                    />
                  </label>
                  <label className="flex items-center gap-1 text-[11px] text-neutral-400">
                    Z
                    <input
                      type="number"
                      min={-WORLD_BORDER_CENTER_MAX}
                      max={WORLD_BORDER_CENTER_MAX}
                      step="0.01"
                      inputMode="decimal"
                      value={borderCenterZDraft}
                      onChange={(e) => setBorderCenterZDraft(e.target.value)}
                      onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) saveBorderCenter(); }}
                      aria-label="월드보더 중심 Z"
                      aria-invalid={!borderCenter.ok}
                      className={`w-24 rounded-lg border px-2 py-1 text-right text-xs font-bold bc-stat-num focus:outline-none ${borderCenter.ok ? "border-neutral-200 focus:border-black" : "border-rose-300 text-rose-600"}`}
                    />
                  </label>
                  <button
                    type="button"
                    onClick={saveBorderCenter}
                    disabled={settingBusy || !borderCenter.ok || !borderCenterChanged}
                    data-world-action="primary"
                    className="rounded-lg px-2.5 py-1 text-[11px] font-bold disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {ruleBusy === "borderCenter" ? <Loader2 size={11} className="animate-spin" /> : "적용"}
                  </button>
                  <button
                    type="button"
                    onClick={onBorderCenterToPlayer}
                    disabled={settingBusy}
                    title="마인크래프트 서버에 접속해 이 개인 월드 안에 서 있어야 합니다."
                    className="rounded-lg border border-neutral-200 bg-white px-2.5 py-1 text-[11px] font-bold text-neutral-600 hover:border-black hover:text-black disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {ruleBusy === "borderCenterPlayer" ? <Loader2 size={11} className="animate-spin" /> : "내 현재 위치로"}
                  </button>
                </div>
              ) : (
                <span className="text-[11px] font-bold px-2 py-0.5 rounded bg-neutral-100 text-neutral-500 bc-stat-num">
                  X {world.borderCenterX.toLocaleString("ko-KR", { maximumFractionDigits: 2 })} · Z {world.borderCenterZ.toLocaleString("ko-KR", { maximumFractionDigits: 2 })}
                </span>
              )}
              {borderEditable && (
                <p className={`basis-full text-right text-[10px] ${borderCenter.ok ? "text-neutral-400" : "text-rose-500"}`}>
                  {borderCenter.ok
                    ? "좌표를 직접 입력하거나, 접속 중 이 월드에 서서 ‘내 현재 위치로’를 누르세요."
                    : borderCenter.error}
                </p>
              )}
            </div>

            {/* 게임모드 (Game Mode) — Multiverse 가 월드별로 관리, 입장 시 적용 */}
            <div data-world-setting="gameplay" hidden={settingGroup !== "gameplay"} className="flex items-center justify-between gap-3 px-3 py-2">
              <span className="text-[13px] text-neutral-700 shrink-0">게임모드 (Game Mode)</span>
              {editable ? (
                <div className="flex flex-wrap gap-1 justify-end">
                  {GAMEMODES.map((g) => (
                    <button
                      key={g.id}
                      onClick={() => onSetting("gamemode", g.id)}
                      disabled={settingBusy}
                      aria-pressed={gamemode === g.id}
                      title={g.label}
                      className={`text-[11px] font-bold px-2 py-1 rounded-lg transition-colors disabled:opacity-50 ${gamemode === g.id ? "bg-[#1E2022] text-white" : "bg-neutral-100 text-neutral-500 hover:bg-neutral-200"
                        }`}
                    >
                      {g.label.split(" ")[0]}
                    </button>
                  ))}
                </div>
              ) : (
                <span className="text-[11px] font-bold px-2 py-0.5 rounded bg-neutral-100 text-neutral-500">{gamemodeLabel(gamemode)}</span>
              )}
            </div>

            {/* 난이도 (Difficulty) */}
            <div data-world-setting="gameplay" hidden={settingGroup !== "gameplay"} className="flex items-center justify-between gap-3 px-3 py-2">
              <span className="text-[13px] text-neutral-700 shrink-0">난이도 (Difficulty)</span>
              {editable ? (
                <div className="flex flex-wrap gap-1 justify-end">
                  {DIFFICULTIES.map((d) => (
                    <button
                      key={d.id}
                      onClick={() => onSetting("difficulty", d.id)}
                      disabled={settingBusy}
                      aria-pressed={difficulty === d.id}
                      title={d.label}
                      className={`text-[11px] font-bold px-2 py-1 rounded-lg transition-colors disabled:opacity-50 ${difficulty === d.id ? "bg-[#1E2022] text-white" : "bg-neutral-100 text-neutral-500 hover:bg-neutral-200"
                        }`}
                    >
                      {d.label.split(" ")[0]}
                    </button>
                  ))}
                </div>
              ) : (
                <span className="text-[11px] font-bold px-2 py-0.5 rounded bg-neutral-100 text-neutral-500">{difficultyLabel(difficulty)}</span>
              )}
            </div>

            {/* 월드 시간 (Time) — 프리셋 즉시 적용 + 시간 고정(doDaylightCycle 게임룰 바로가기) */}
            <div ref={timeSectionRef} id={`${tabPrefix}-time`} tabIndex={-1} aria-label="월드 시간 설정" data-world-setting="climate" hidden={settingGroup !== "climate"} className="flex items-center justify-between gap-3 px-3 py-2 flex-wrap">
              <span className="text-[13px] text-neutral-700 shrink-0 flex items-center gap-1.5">
                월드 시간 (Time)
                {worldTime !== null && (
                  <span
                    className="text-[11px] font-bold px-1.5 py-0.5 rounded bg-[#F1EFE8] text-neutral-500 bc-stat-num"
                    title={timeFixed ? "고정된 인게임 시간" : "마지막으로 확인한 시간 — 낮/밤 순환 중에는 실제 시간이 계속 흐릅니다"}
                  >
                    {ticksToClock(worldTime)}
                    {!timeFixed && <span className="text-neutral-400 font-normal"> 무렵</span>}
                  </span>
                )}
              </span>
              {editable ? (
                <div className="flex flex-wrap gap-1 justify-end items-center">
                  {TIME_PRESETS.map((t) => (
                    <button
                      key={t.ticks}
                      onClick={() => onSetting("time", t.ticks)}
                      disabled={settingBusy}
                      aria-pressed={timeFixed && worldTime === t.ticks}
                      title={`${t.label} (${ticksToClock(t.ticks)}) 로 변경`}
                      className={`flex items-center gap-1 text-[11px] font-bold px-2 py-1 rounded-lg transition-colors disabled:opacity-50 ${
                        // 하이라이트는 시간 고정 상태에서만 — 순환 중에는 시간이 계속 흘러 정확 일치 표시가 거짓이 된다.
                        timeFixed && worldTime === t.ticks ? "bg-[#1E2022] text-white" : "bg-neutral-100 text-neutral-500 hover:bg-neutral-200"
                        }`}
                    >
                      <t.icon size={11} /> {t.label}
                    </button>
                  ))}
                  {ruleBusy === "time" && <Loader2 size={12} className="animate-spin text-neutral-400" />}
                  {/* 시간 고정 = 낮/밤 순환(doDaylightCycle) 끄기. 고정 상태면 클릭 시 순환 재개. */}
                  <button
                    onClick={() => onToggleRule("doDaylightCycle", timeFixed)}
                    disabled={settingBusy}
                    aria-label="월드 시간 고정"
                    aria-pressed={timeFixed}
                    title={timeFixed ? "시간 고정 해제 — 낮/밤 순환을 다시 켭니다" : "현재 시간으로 고정 — 낮/밤 순환을 끕니다"}
                    className={`flex items-center gap-1 text-[11px] font-bold px-2 py-1 rounded-lg border transition-colors disabled:opacity-50 ${timeFixed ? "border-[#1E2022] bg-[#1E2022] text-white" : "border-neutral-200 bg-white text-neutral-500 hover:border-black"
                      }`}
                  >
                    {ruleBusy === "doDaylightCycle" ? <Loader2 size={11} className="animate-spin" /> : <Lock size={11} />} 고정
                  </button>
                </div>
              ) : (
                <span
                  className="text-[11px] font-bold px-2 py-0.5 rounded bg-neutral-100 text-neutral-500 bc-stat-num"
                  title={timeFixed ? "고정된 인게임 시간" : "마지막으로 확인한 시간 — 낮/밤 순환 중에는 실제 시간이 계속 흐릅니다"}
                >
                  {worldTime !== null ? ticksToClock(worldTime) : "—"}{timeFixed ? " · 고정" : worldTime !== null ? " 무렵" : ""}
                </span>
              )}
            </div>

            {/* 월드 날씨 (Weather) — 프리셋 즉시 적용 + 날씨 고정(doWeatherCycle 게임룰 바로가기) */}
            <div ref={weatherSectionRef} id={`${tabPrefix}-weather`} tabIndex={-1} aria-label="월드 날씨 설정" data-world-setting="climate" hidden={settingGroup !== "climate"} className="flex items-center justify-between gap-3 px-3 py-2 flex-wrap">
              <span className="text-[13px] text-neutral-700 shrink-0 flex items-center gap-1.5">
                월드 날씨 (Weather)
                {worldWeather !== null && (
                  <span
                    className="text-[11px] font-bold px-1.5 py-0.5 rounded bg-[#F1EFE8] text-neutral-500"
                    title={weatherFixed ? "고정된 날씨" : "마지막으로 확인한 날씨 — 날씨 변화가 켜져 있으면 5분 뒤 자연히 바뀝니다"}
                  >
                    {weatherLabel(worldWeather)}
                  </span>
                )}
              </span>
              {editable ? (
                <div className="flex flex-wrap gap-1 justify-end items-center">
                  {WEATHER_PRESETS.map((w) => (
                    <button
                      key={w.id}
                      onClick={() => onSetting("weather", w.id)}
                      disabled={settingBusy}
                      aria-pressed={weatherFixed && worldWeather === w.id}
                      title={`${w.label} 으로 변경`}
                      className={`flex items-center gap-1 text-[11px] font-bold px-2 py-1 rounded-lg transition-colors disabled:opacity-50 ${
                        // 하이라이트는 날씨 고정 상태에서만 — 변화 중에는 서버가 스스로 바꿔 정확 일치 표시가 거짓이 된다.
                        weatherFixed && worldWeather === w.id ? "bg-[#1E2022] text-white" : "bg-neutral-100 text-neutral-500 hover:bg-neutral-200"
                        }`}
                    >
                      <w.icon size={11} /> {w.label}
                    </button>
                  ))}
                  {ruleBusy === "weather" && <Loader2 size={12} className="animate-spin text-neutral-400" />}
                  {/* 날씨 고정 = 날씨 변화(doWeatherCycle) 끄기. 고정 상태면 클릭 시 변화 재개. */}
                  <button
                    onClick={() => onToggleRule("doWeatherCycle", weatherFixed)}
                    disabled={settingBusy}
                    aria-label="월드 날씨 고정"
                    aria-pressed={weatherFixed}
                    title={weatherFixed ? "날씨 고정 해제 — 날씨 변화를 다시 켭니다" : "현재 날씨로 고정 — 날씨 변화를 끕니다"}
                    className={`flex items-center gap-1 text-[11px] font-bold px-2 py-1 rounded-lg border transition-colors disabled:opacity-50 ${weatherFixed ? "border-[#1E2022] bg-[#1E2022] text-white" : "border-neutral-200 bg-white text-neutral-500 hover:border-black"
                      }`}
                  >
                    {ruleBusy === "doWeatherCycle" ? <Loader2 size={11} className="animate-spin" /> : <Lock size={11} />} 고정
                  </button>
                </div>
              ) : (
                <span
                  className="text-[11px] font-bold px-2 py-0.5 rounded bg-neutral-100 text-neutral-500"
                  title={weatherFixed ? "고정된 날씨" : "마지막으로 확인한 날씨 — 날씨 변화가 켜져 있으면 5분 뒤 자연히 바뀝니다"}
                >
                  {worldWeather !== null ? weatherLabel(worldWeather) : "—"}{weatherFixed && worldWeather !== null ? " · 고정" : ""}
                </span>
              )}
            </div>

            {/* 랜덤 틱 속도 (Random Tick Speed) */}
            <div data-world-setting="gameplay" hidden={settingGroup !== "gameplay"} className="flex items-center justify-between px-3 py-2">
              <span className="text-[13px] text-neutral-700">랜덤 틱 속도 (Random Tick Speed)</span>
              {editable ? (
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => onSetting("randomTickSpeed", Math.max(0, tick - 1))}
                    disabled={settingBusy || tick <= 0}
                    className="w-6 h-6 rounded-lg bg-neutral-100 hover:bg-neutral-200 text-neutral-600 font-bold leading-none disabled:opacity-40"
                  >
                    −
                  </button>
                  <span className="w-8 text-center text-sm font-bold bc-stat-num">
                    {ruleBusy === "randomTickSpeed" ? <Loader2 size={12} className="inline animate-spin text-neutral-400" /> : tick}
                  </span>
                  <button
                    onClick={() => onSetting("randomTickSpeed", Math.min(40, tick + 1))}
                    disabled={settingBusy || tick >= 40}
                    className="w-6 h-6 rounded-lg bg-neutral-100 hover:bg-neutral-200 text-neutral-600 font-bold leading-none disabled:opacity-40"
                  >
                    +
                  </button>
                </div>
              ) : (
                <span className="text-[11px] font-bold px-2 py-0.5 rounded bg-neutral-100 text-neutral-500 bc-stat-num">{tick}</span>
              )}
            </div>
          </div>
          <p className="text-[11px] text-neutral-500 mt-2">
            {editable
              ? settingGroup === "space"
                ? "보더와 중심 좌표는 각각 적용 버튼을 누른 뒤 저장됩니다."
                : "버튼 변경은 서버에 즉시 적용됩니다. 게임모드는 다음 입장부터 적용됩니다."
              : !active
                ? "활성 상태에서만 변경할 수 있습니다."
                : locked
                  ? "용량 초과 잠금 중에는 설정을 변경할 수 없습니다."
                : readOnly
                  ? "읽기 전용으로 조회 중입니다."
                : canGamerule
                  ? "변경할 수 있습니다."
                  : "게임룰 권한이 없어 읽기 전용입니다."}
          </p>

          {/* 월드 보호 설정 (개인 월드 오버라이드) — 모달 */}
          {editable && (
            <button
              data-world-setting="rules" hidden={settingGroup !== "rules"}
              onClick={() => { onClearMessage(); setProtectOpen(true); }}
              className="mt-2 w-full flex items-center justify-center gap-1.5 px-3 py-2 bg-white border border-neutral-200 hover:border-black text-[12px] font-bold text-neutral-700 rounded-xl transition-colors"
            >
              <ShieldAlert size={14} className="text-neutral-500" /> 월드 보호 설정
            </button>
          )}
          {editable && workspaceActive && detailTab === "settings" && protectOpen && !confirmMobRemoval && (
            <WorkspaceDialog title="월드 보호 설정" tone="world" onClose={() => setProtectOpen(false)}>
              <div className={`${worldDetailStyles.detail} ${worldDetailStyles.settingsPanel}`}>
                <p className="text-[12px] text-neutral-500 mb-4">이 개인 월드에만 적용됩니다. 기본은 서버 보호가 켜져 있습니다.</p>
                {actionMessage && <p role={actionMessage.type === "error" ? "alert" : "status"} className={worldDetailStyles.modalFeedback} data-error={actionMessage.type === "error"}>{actionMessage.text}</p>}
                <div className="rounded-xl border border-neutral-200 divide-y divide-neutral-100">
                  {[
                    { key: "allowItemDrop", label: "아이템 버리기 허용", desc: "끄면 Q로 버리기 차단", on: allowItemDrop },
                    { key: "allowRedstone", label: "레드스톤 작동 허용", desc: "끄면 회로 신호 비활성", on: allowRedstone },
                    { key: "allowPhysics", label: "블록 물리·중력 작동", desc: "끄면 공중에 디버그 블록 설치·모래와 같은 블록 유지(빌드 자유)", on: allowPhysics },
                    { key: "trampleProtect", label: "밟기 파괴 방지", desc: "거북알·경작지 밟아도 안 부서짐", on: trampleProtect },
                    { key: "blockFriendlyMobs", label: "동물·골렘 차단", desc: "소·닭·철골렘 등이 어떤 경로로도 안 생김 (켜면 이미 있던 개체도 정리 — 주민·길들인 펫은 유지)", on: blockFriendlyMobs },
                  ].map((row) => (
                    <div key={row.key} className="flex items-center justify-between gap-3 px-3 py-2.5">
                      <div>
                        <div className="text-[13px] font-bold text-neutral-700">{row.label}</div>
                        <div className="text-[11px] text-neutral-400">{row.desc}</div>
                      </div>
                      <Toggle label={row.label} on={row.on} busy={ruleBusy === row.key} disabled={settingBusy} onClick={() => {
                        if (row.key === "blockFriendlyMobs" && !row.on) { onClearMessage(); setConfirmMobRemoval(true); }
                        else void onSetting(row.key, !row.on);
                      }} />
                    </div>
                  ))}
                </div>
              </div>
            </WorkspaceDialog>
          )}
          {editable && workspaceActive && detailTab === "settings" && confirmMobRemoval && <WorldActionDialog title="동물·골렘 차단 및 기존 개체 정리" busy={settingBusy} onClose={() => setConfirmMobRemoval(false)}>
            <div className={worldDetailStyles.entityConfirmation}>
              <h3>기존 동물과 골렘도 정리할까요?</h3>
              <p><strong>{world.name}</strong>에서 동물·골렘 생성을 차단하고, 이미 있는 개체도 제거합니다. 주민과 길들인 펫은 유지됩니다.</p>
              <p>차단을 다시 꺼도 제거된 개체는 돌아오지 않습니다. 필요한 개체가 있다면 취소해 주세요.</p>
              {actionMessage?.type === "error" && <p role="alert" className={worldDetailStyles.modalFeedback} data-error="true">{actionMessage.text}</p>}
              <div><button type="button" data-dialog-autofocus disabled={settingBusy} onClick={() => setConfirmMobRemoval(false)}>취소</button><button type="button" disabled={settingBusy} data-danger onClick={async () => {
                if (settingBusy || !editable) return;
                if (await submitInput(() => onSetting("blockFriendlyMobs", true))) setConfirmMobRemoval(false);
              }}>{settingBusy ? "적용 중…" : "기존 개체 정리하고 차단"}</button></div>
            </div>
          </WorldActionDialog>}
        </section>

      {world.status === "provisioning" && (
        <div className="text-[11px] text-amber-600 flex items-center gap-1.5">
          <Clock size={12} /> 서버 프로비저닝 대기 중 — 플러그인 연동 후 자동 활성화됩니다.
        </div>
      )}

      {/* 월드 지도 */}
      <section id={`${tabPrefix}-panel-map`} role="tabpanel" aria-labelledby={`${tabPrefix}-tab-map`} hidden={detailTab !== "map"} className={`${worldDetailStyles.panel} ${worldDetailStyles.mapPanel}`}>
        <div className={worldDetailStyles.mapHeading}>
          <SectionLabel>월드 지도</SectionLabel>
          {world.mvWorld && (
            <span className="flex flex-wrap items-center gap-2">
              {canShareMap && (
                <button type="button" className={`${worldDetailStyles.mapLink} cursor-pointer`} disabled={!workspaceActive} onClick={() => setMapShareOpen(true)}>
                  <Link2 size={12} aria-hidden="true" /> 링크 공유
                </button>
              )}
              <Link
                href={`/map?${new URLSearchParams({ world: world.mvWorld, map: "surface", x: String(world.borderCenterX), y: "64", z: String(world.borderCenterZ), zoom: "3" })}`}
                target="_blank"
                rel="noopener noreferrer"
                className={worldDetailStyles.mapLink}
              >
                전체 지도 <ArrowUpRight size={12} aria-hidden="true" />
              </Link>
            </span>
          )}
        </div>
        <div className={worldDetailStyles.mapViewport}>
        {world.mvWorld && active && (detailTab === "map" || visitedMapWorld === world.mvWorld) ? (
          mapTiles ? (
            <TileWorldMap
              active={workspaceActive && detailTab === "map"}
              world={world.mvWorld}
              x={world.borderCenterX}
              z={world.borderCenterZ}
              title={`월드 ${world.name}`}
              className={worldDetailStyles.mapFrame}
              fallback={dynmapWorldMap}
            />
          ) : dynmapWorldMap
        ) : (
          <div className="rounded-xl border border-dashed border-neutral-200 bg-neutral-50 h-72 flex flex-col items-center justify-center text-neutral-400">
            <MapIcon size={28} className="mb-2" />
            <p className="text-xs">
              {!active ? "활성 월드만 지도가 표시됩니다" : "월드 지도를 준비 중입니다"}
            </p>
          </div>
        )}
        </div>
      </section>
      {canShareMap && workspaceActive && mapShareOpen && (
        <WorldMapShareDialog worldId={world.id} worldName={world.name} suspended={!!world.exploreSuspended} onClose={() => setMapShareOpen(false)} />
      )}
      <div className={worldDetailStyles.returnLink}>
        <button type="button" aria-controls={`${tabPrefix}-menu`} onClick={() => jumpTo(detailMenuRef.current)}><ChevronDown size={14} aria-hidden="true" /> 월드 메뉴로</button>
      </div>
    </div>
  );
}

/** 스위치 토글. shrink-0 필수 — 옆 설명이 길어 줄바꿈되면 트랙이 눌려 노브(absolute)가 밖으로 삐져나온다. */
function Toggle({ label, on, busy, disabled, onClick }: { label: string; on: boolean; busy?: boolean; disabled?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-label={label}
      aria-checked={on}
      onClick={onClick}
      disabled={disabled}
      className={`relative shrink-0 w-10 h-6 rounded-full transition-colors disabled:opacity-50 ${on ? "bg-[#1E2022]" : "bg-neutral-300"}`}
    >
      {busy ? (
        <Loader2 size={12} className="absolute inset-0 m-auto animate-spin text-white" />
      ) : (
        <span className="absolute top-0.5 w-5 h-5 bg-white rounded-full shadow transition-all" style={{ left: on ? 18 : 2 }} />
      )}
    </button>
  );
}

function difficultyLabel(id: string): string {
  const d = DIFFICULTIES.find((x) => x.id === id);
  return d ? d.label.split(" ")[0] : "—";
}

function gamemodeLabel(id: string): string {
  const g = GAMEMODES.find((x) => x.id === id);
  return g ? g.label.split(" ")[0] : "—";
}

function weatherLabel(id: string): string {
  return WEATHER_PRESETS.find((x) => x.id === id)?.label ?? "—";
}

function StatusPill({ status }: { status: string }) {
  // 상태 칩 — 시맨틱 컬러 유지(활성=에메랄드/프로비저닝=앰버) + 상태 도트로 위계 강화.
  const map: Record<string, { t: string; c: string; d: string }> = {
    active: { t: "활성", c: "bg-emerald-50 text-emerald-700", d: "bg-emerald-500" },
    provisioning: { t: "프로비저닝 중", c: "bg-amber-50 text-amber-700", d: "bg-amber-500" },
    archived: { t: "비활성", c: "bg-neutral-200 text-neutral-600", d: "bg-neutral-400" },
  };
  const s = map[status] || { t: status, c: "bg-neutral-100 text-neutral-500", d: "bg-neutral-400" };
  return (
    <span className={`inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full ${s.c}`}>
      <span className={`w-1.5 h-1.5 rounded-full ${s.d}`} aria-hidden /> {s.t}
    </span>
  );
}

/** 남은 쿨다운(ms) → "N시간 M분" (1시간 미만은 분만). 백업 버튼 사전 안내용. */
function fmtCooldown(ms: number): string {
  const h = Math.floor(ms / 3_600_000);
  const m = Math.max(1, Math.ceil((ms % 3_600_000) / 60_000));
  return h > 0 ? `${h}시간 ${m}분` : `${m}분`;
}

// 헤더 액션 버튼 — primary(잉크 필)=주 액션, 기본(보더 카드)=보조 액션.
function ActionBtn({ icon, label, disabled, onClick, primary, title, danger }: { icon: ReactNode; label: string; disabled?: boolean; onClick: () => void; primary?: boolean; title?: string; danger?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={`${worldDetailStyles.actionButton} ${primary ? worldDetailStyles.primaryButton : ""} ${danger ? worldDetailStyles.dangerButton : ""}`}
    >
      {icon} {label}
    </button>
  );
}

// 월드 섹션 제목과 색상 표식.
function SectionLabel({ children }: { children: ReactNode }) {
  return (
    <div className={`flex items-center gap-1.5 text-[10px] font-mono font-bold tracking-widest uppercase text-neutral-500 mb-2 select-none ${worldDetailStyles.sectionLabel}`}>
      <span className="w-1 h-1 rounded-full" aria-hidden />
      {children}
    </div>
  );
}

function Info({ icon, label, value, pixel }: { icon: ReactNode; label: string; value: string; pixel?: boolean }) {
  return (
    <div className="bg-white px-3.5 py-3">
      <div className="flex items-center gap-1.5 text-[10px] font-mono font-bold tracking-widest uppercase text-neutral-500 mb-1">
        {icon} {label}
      </div>
      <div className={`text-sm font-semibold text-neutral-900 truncate ${pixel ? "bc-stat-num" : ""}`}>{value}</div>
    </div>
  );
}

// ── 하우스 텔레메트리 위젯 ──

/** [ LABEL // VALUE ] 형태의 모노 텔레메트리 스탯. 숫자는 children 쪽에서 .bc-stat-num 로 감싼다. */
// 상단 상태 요약 셀 — 아이콘 칩 + 한글 라벨 + 큰 값. 예전 [ LABEL // VALUE ] 모노 텔레메트리를
// 대체해 일반 사용자도 한눈에 읽을 수 있는 가독성 우선 레이아웃.
function StatCell({
  icon: Icon,
  label,
  title,
  children,
}: {
  icon: LucideIcon;
  label: string;
  title?: string;
  children: ReactNode;
}) {
  return (
    <div title={title} data-workspace-stat className="flex items-center gap-2.5 px-1">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#F1EFE8] text-neutral-500">
        <Icon size={18} />
      </span>
      <div className="flex flex-col leading-none">
        <span className="text-[11px] font-bold uppercase tracking-wide text-neutral-500">{label}</span>
        <span className="mt-1 text-xl font-extrabold tabular-nums text-neutral-900 whitespace-nowrap">{children}</span>
      </div>
    </div>
  );
}

/** 하우스 쿼터 게이지 — 얇은 바, 잉크 채움, 85% 초과분은 시그니처 레드. */
function HouseGauge({ pct, className = "" }: { pct: number; className?: string }) {
  const p = Math.min(100, Math.max(0, pct));
  return (
    <div className={`relative h-1 rounded-full bg-[#E9E6DC] overflow-hidden ${className || "w-full"}`} role="presentation">
      <div className="absolute inset-y-0 left-0 bg-[#1E2022]" style={{ width: `${Math.min(p, 85)}%` }} />
      {p > 85 && <div className="absolute inset-y-0 bg-[#FF424D]" style={{ left: "85%", width: `${p - 85}%` }} />}
      <div className="absolute inset-y-0 left-[85%] w-px bg-white/70" aria-hidden />
    </div>
  );
}
