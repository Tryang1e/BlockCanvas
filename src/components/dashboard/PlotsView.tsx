"use client";

import { useState, useEffect, useCallback, useMemo, useRef, useId, type ReactNode } from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import gsap from "gsap";
import {
  RefreshCw,
  Loader2,
  Users,
  UserPlus,
  Globe,
  Clock,
  Layers,
  ArrowUpRight,
  ArrowDownLeft,
  Check,
  ChevronDown,
  X,
  ShoppingCart,
  Trash2,
  Tag,
  LogOut,
  Search,
} from "lucide-react";
import {
  getMyPlots,
  getInvitedPlots,
  syncMyPlots,
  trustPlotMemberAction,
  untrustPlotMemberAction,
  transferPlotOwnerAction,
  getMyPendingTransfers,
  getIncomingTransfers,
  acceptIncomingTransferAction,
  rejectIncomingTransferAction,
  claimPlotAction,
  deletePlotAction,
  leavePlotAction,
  listAuctionAction,
  cancelAuctionAction,
  buyAuctionAction,
} from "@/app/actions/minecraft";
import { McMemberChip } from "./McAvatar";
import EmbeddedWorldMap from "./EmbeddedWorldMap";
import PlotTile from "./PlotTile";
import type { MapPlayerAction } from "./MapPlayerContextMenu";
import { plotWorldTitle, plotWorldOrder } from "@/lib/plotWorlds";
import Toast from "./Toast";
import { useRevalidateOnFocus } from "./useRevalidateOnFocus";
import { useWorkspaceJump } from "./useWorkspaceJump";
import { recoverFromDeploySkew } from "@/lib/deploySkew";
import styles from "./PlotsView.module.css";

// 새 타일 지도(BLOCKCANVAS_MAP_TILES=1)일 때만 내려받는다 — 꺼져 있으면 렌더러·작업자 코드가 이 화면 번들에 들어오지 않는다.
const TilePlotMap = dynamic(() => import("./TilePlotMap"), {
  ssr: false,
  loading: () => <div className="overflow-hidden rounded-2xl border border-neutral-200 bg-white"><div className={`flex items-center justify-center bg-neutral-100 text-sm text-neutral-500 ${styles.mapCanvas}`}>지도를 불러오는 중…</div></div>,
});

const PLOT_WORLD = "plotworld";
interface PlotMember {
  uuid?: string;
  name: string;
}
interface Plot {
  id: string;
  world: string;
  uid: string; // "<world>:<id>" — 같은 plotId 가 여러 플롯월드에 있어 선택/키는 이 복합값으로 식별
  alias: string | null;
  centerX: number | null;
  centerZ: number | null;
  members: PlotMember[];
  trusted: PlotMember[];
  owned: boolean;
  ownerName?: string;
  auctionPrice?: number | null; // 경매중이면 가격(코인), 아니면 null
}
interface PendingTransfer {
  id: string;
  plot_id: string;
  world: string;
  target_name: string;
  status: string;
}
interface IncomingTransfer {
  id: string;
  plot_id: string;
  world: string;
  from_name: string;
}
type PlotActionResult = { success: boolean; error?: string; message?: string; count?: number };

/** 플롯 식별 복합키 — 같은 plotId 가 여러 플롯월드(plotworld/plot_1000…)에 있어도 충돌하지 않게 world 로 네임스페이스. */
function plotUid(world: string, id: string): string {
  return `${world}:${id}`;
}

/** 그룹 안 정렬 — 소유 먼저, 그다음 플롯 좌표(x;z) 숫자 순. */
function comparePlots(a: Plot, b: Plot): number {
  if (a.owned !== b.owned) return a.owned ? -1 : 1;
  const pa = a.id.split(";").map(Number);
  const pb = b.id.split(";").map(Number);
  return (pa[0] || 0) - (pb[0] || 0) || (pa[1] || 0) - (pb[1] || 0);
}

function matchesPlotSearch(plot: Plot, search: string): boolean {
  const query = search.normalize("NFKC").trim().toLocaleLowerCase();
  return !query || `${plot.alias ?? ""} ${plot.id} ${plot.ownerName ?? ""} ${plotWorldTitle(plot.world)} ${plot.world}`.normalize("NFKC").toLocaleLowerCase().includes(query);
}

type PlotFilter = "all" | "owned" | "invited" | "auction";
// 한 그룹에서 처음 보여줄 항목 수 — 초과분은 "+N개 더 보기"로 펼친다.
const PER_GROUP_CAP = 12;

function normalize(arr: unknown): PlotMember[] {
  if (!Array.isArray(arr)) return [];
  return arr.map((m) => {
    if (typeof m === "string") return { uuid: m, name: m };
    const o = (m ?? {}) as { uuid?: string; name?: string };
    return { uuid: o.uuid, name: o.name ?? o.uuid ?? "" };
  });
}

function PlotDialog({ open, title, description, onClose, children }: {
  open: boolean;
  title: string;
  description: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const pointerOutside = useRef(false);
  const closingFromEffect = useRef(false);
  const id = useId();
  useEffect(() => {
    const element = dialog.current;
    if (!open || !element) return;
    closingFromEffect.current = false;
    returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    element.showModal();
    closeButton.current?.focus({ preventScroll: true });
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? null : gsap.context(() => {
      gsap.fromTo(body.current, { opacity: 0, y: 8 }, { opacity: 1, y: 0, duration: 0.18, ease: "power2.out", clearProps: "opacity,transform" });
    }, element);
    return () => {
      closingFromEffect.current = true;
      motion?.revert();
      if (element.open) element.close();
      document.body.style.overflow = previousOverflow;
      if (returnFocus.current?.isConnected) returnFocus.current.focus({ preventScroll: true });
    };
  }, [open]);
  const outside = (element: HTMLDialogElement, x: number, y: number) => {
    const rect = element.getBoundingClientRect();
    return x < rect.left || x > rect.right || y < rect.top || y > rect.bottom;
  };
  return <dialog ref={dialog} className={styles.dialog} aria-labelledby={`${id}-title`} aria-describedby={`${id}-description`} onClose={() => { if (!closingFromEffect.current && !dialog.current?.open) onClose(); }}
    onKeyDown={(event) => {
      event.stopPropagation();
      if (event.key === "Escape" && !event.nativeEvent.isComposing) { event.preventDefault(); onClose(); }
    }}
    onPointerDown={(event) => { pointerOutside.current = event.target === event.currentTarget && outside(event.currentTarget, event.clientX, event.clientY); }}
    onPointerCancel={() => { pointerOutside.current = false; }}
    onClick={(event) => {
      const dismiss = pointerOutside.current && event.target === event.currentTarget && outside(event.currentTarget, event.clientX, event.clientY);
      pointerOutside.current = false;
      if (dismiss) onClose();
    }}>
    <header className={styles.dialogHeader}><div><h2 id={`${id}-title`}>{title}</h2><p id={`${id}-description`}>{description}</p></div><button ref={closeButton} type="button" onClick={onClose} className={styles.closeButton} aria-label={`${title} 닫기`}><X size={20} aria-hidden="true" /></button></header>
    <div ref={body} className={styles.dialogBody}>{children}</div>
  </dialog>;
}

export default function PlotsView({
  focusPlotId,
  focusSeq = 0,
  onSelectionChange,
  onClaimed,
  viewAs,
  readOnly = false,
  balance = null,
  active = true,
  mapTiles = false,
}: {
  focusPlotId?: string | null;
  /** 같은 플롯을 외부에서 다시 명시적으로 선택할 때만 증가시키는 트리거 */
  focusSeq?: number;
  /** 내부 선택·해제 및 목록 갱신 후의 선택 변경. uid 는 world:id 복합키. */
  onSelectionChange?: (uid: string | null) => void;
  onClaimed?: () => void;
  viewAs?: string;
  readOnly?: boolean;
  /** 코인 잔액(부모 ServerDashboard 소유) — 구매 확인 단계 표시용 */
  balance?: number | null;
  active?: boolean;
  /** 새 타일 지도 사용(서버 BLOCKCANVAS_MAP_TILES=1). 끄면 기존 Dynmap 지도 그대로. */
  mapTiles?: boolean;
}) {
  const [plots, setPlots] = useState<Plot[]>([]);
  const [pending, setPending] = useState<PendingTransfer[]>([]);
  const [incoming, setIncoming] = useState<IncomingTransfer[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [listRefreshing, setListRefreshing] = useState(false);
  const [selectedUid, setSelectedUid] = useState<string | null>(focusPlotId ?? null);
  const [busy, setBusy] = useState<string | null>(null);
  const syncing = busy === "동기화";
  const [mapFocusSeq, setMapFocusSeq] = useState(0);
  const [trustInput, setTrustInput] = useState("");
  const [transferInput, setTransferInput] = useState("");
  const [auctionInput, setAuctionInput] = useState("");
  const [message, setMessage] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [marketCount, setMarketCount] = useState<number | null>(null); // 지도에 표시된 구매 가능한 빈 플롯 수
  const [filter, setFilter] = useState<PlotFilter>("all"); // 목록 필터 칩(전체/소유/초대/경매중)
  // 모든 월드 그룹은 기본 펼침. 사용자가 접은 상태만 기록한다.
  const [collapsedOverrides, setCollapsedOverrides] = useState<Record<string, boolean>>({});
  const [search, setSearch] = useState(""); // 이름/번호 실시간 검색(플롯 多 보유 시 찾기)
  const [purchaseGuideOpen, setPurchaseGuideOpen] = useState(false);
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set()); // "더 보기"로 상한 넘겨 전체 펼친 월드
  const [memberPlotUid, setMemberPlotUid] = useState<string | null>(null);
  const listId = useId();
  const memberInputId = useId();
  const plotSearchRef = useRef<HTMLInputElement | null>(null);
  const plotListRef = useRef<HTMLDivElement | null>(null);
  const pickerRef = useRef<HTMLDivElement | null>(null);
  const mapAreaRef = useRef<HTMLElement | null>(null);
  const purchaseGuideButtonRef = useRef<HTMLButtonElement | null>(null);
  const jumpTo = useWorkspaceJump(active);
  const infoPanelRef = useRef<HTMLDivElement | null>(null); // 지도 메뉴 "관리 열기" → 정보 패널로 스크롤
  const manageTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const selectedUidRef = useRef(selectedUid);
  const selectionChangeRef = useRef(onSelectionChange);
  const focusSeqRef = useRef(focusSeq);
  const plotsRef = useRef<Plot[]>([]);
  const loadRequestRef = useRef(0);
  const mutationLock = useRef(false);
  const draftRevision = useRef(0);
  const selectionRevision = useRef(0);
  const editableRef = useRef({ active, readOnly });

  useEffect(() => { editableRef.current = { active, readOnly }; }, [active, readOnly]);

  useEffect(() => () => { if (manageTimer.current !== null) clearTimeout(manageTimer.current); }, []);

  useEffect(() => {
    selectionChangeRef.current = onSelectionChange;
  }, [onSelectionChange]);

  // 선택을 먼저 기록해 부모가 focusPlotId 로 돌려준 값은 새 외부 선택으로 처리하지 않는다.
  const updateSelection = useCallback((uid: string | null, notify = true) => {
    if (selectedUidRef.current === uid) return;
    selectionRevision.current++;
    draftRevision.current++;
    setTransferInput("");
    setAuctionInput("");
    selectedUidRef.current = uid;
    setSelectedUid(uid);
    if (notify) selectionChangeRef.current?.(uid);
  }, []);

  const load = useCallback(async () => {
    const request = ++loadRequestRef.current;
    setListRefreshing(true);
    const responses = await Promise.allSettled([
        getMyPlots(viewAs),
        getInvitedPlots(viewAs),
        getMyPendingTransfers(viewAs),
        getIncomingTransfers(viewAs),
    ]);
    if (request !== loadRequestRef.current) return;
    if (responses.some((result) => result.status === "rejected" && recoverFromDeploySkew(result.reason))) {
      setListRefreshing(false);
      return;
    }
    const [mineResult, invitedResult, pendingResult, incomingResult] = responses;
    const mineRes = mineResult.status === "fulfilled" ? mineResult.value : { success: false, plots: [] };
    const invRes = invitedResult.status === "fulfilled" ? invitedResult.value : { success: false, plots: [] };
    const pendRes = pendingResult.status === "fulfilled" ? pendingResult.value : { success: false, transfers: [] };
    const inRes = incomingResult.status === "fulfilled" ? incomingResult.value : { success: false, transfers: [] };
    const failed = [!mineRes.success && "내 플롯", !invRes.success && "초대된 플롯", (!pendRes.success || !inRes.success) && "양도 내역"].filter(Boolean);
    setLoadError(failed.length ? `${failed.join(", ")} 목록을 확인하지 못했어요. 다시 시도해 주세요.` : null);
    const mine: Plot[] = mineRes.success
      ? (mineRes.plots as Record<string, unknown>[]).map((p) => ({
          id: String(p.id),
          world: String(p.world ?? "world"),
          uid: plotUid(String(p.world ?? "world"), String(p.id)),
          alias: (p.alias as string) ?? null,
          centerX: (p.centerX as number) ?? null,
          centerZ: (p.centerZ as number) ?? null,
          members: normalize(p.members),
          trusted: normalize(p.trusted),
          owned: true,
          auctionPrice: (p.auctionPrice as number) ?? null,
        }))
      : plotsRef.current.filter((plot) => plot.owned);
    const inv: Plot[] = invRes.success
      ? (invRes.plots as Record<string, unknown>[]).map((p) => ({
          id: String(p.id),
          world: String(p.world ?? "world"),
          uid: plotUid(String(p.world ?? "world"), String(p.id)),
          alias: (p.alias as string) ?? null,
          centerX: (p.centerX as number) ?? null,
          centerZ: (p.centerZ as number) ?? null,
          members: normalize(p.members),
          trusted: normalize(p.trusted),
          owned: false,
          ownerName: (p.ownerName as string) ?? "?",
        }))
      : plotsRef.current.filter((plot) => !plot.owned);
    const all = [...mine, ...inv];
    plotsRef.current = all;
    setPlots(all);
    if (pendRes.success) setPending((pendRes.transfers as PendingTransfer[]) || []);
    if (inRes.success) setIncoming((inRes.transfers as IncomingTransfer[]) || []);
    const currentUid = selectedUidRef.current;
    updateSelection(currentUid && all.some((p) => p.uid === currentUid) ? currentUid : all[0]?.uid ?? null);
    setLoading(false);
    setListRefreshing(false);
  }, [viewAs, updateSelection]);

  useEffect(() => {
    const timer = setTimeout(() => { void load(); }, 0);
    return () => clearTimeout(timer);
  }, [load]);

  // 마크 창 ↔ 웹 탭 알트탭 복귀 시 조용한 재검증 — 인게임 trust/양도/구매가 자동 반영(30초 스로틀).
  useRevalidateOnFocus(load);

  // 플롯 선택 + 그 그룹의 수동 접힘 해제(접힌 그룹의 플롯이 사이드바/지도에서 선택되는 경우).
  // 선택 대상이 현재 필터에 걸러져 목록에 안 보이면 필터를 '전체'로 해제 — 정보 패널과 목록의 불일치 방지.
  const selectPlot = useCallback((uid: string, notify = true) => {
    setMapFocusSeq((previous) => previous + 1);
    updateSelection(uid, notify);
    const w = uid.split(":")[0];
    setCollapsedOverrides((c) => (c[w] ? { ...c, [w]: false } : c));
    const p = plotsRef.current.find((x) => x.uid === uid);
    if (p) {
      setSearch((current) => matchesPlotSearch(p, current) ? current : "");
      setFilter((f) =>
        f === "all" || (f === "owned" ? p.owned : f === "invited" ? !p.owned : p.auctionPrice != null) ? f : "all"
      );
    }
  }, [updateSelection]);

  useEffect(() => {
    const forceFocus = focusSeq !== focusSeqRef.current;
    focusSeqRef.current = focusSeq;
    if (focusPlotId && (focusPlotId !== selectedUidRef.current || forceFocus)) {
      selectPlot(focusPlotId, false);
    }
    // 내부 선택의 부모 echo 는 무시하고, 새 외부 대상이나 명시적 재선택만 그룹·필터를 조정한다.
  }, [focusPlotId, focusSeq, selectPlot]);

  const plotLabel = (plotId: string, world: string) => {
    const plot = plotsRef.current.find((entry) => entry.uid === plotUid(world, plotId));
    return [plot?.alias, plotWorldTitle(world), plotId].filter(Boolean).join(" · ");
  };

  // The ref closes the gap before React commits disabled buttons, including map-menu callbacks.
  const runMutation = async (request: () => Promise<PlotActionResult>, options: {
    label: string;
    success: string | ((result: PlotActionResult) => string);
    error: string;
    target?: string;
    confirmation?: string;
    onSuccess?: () => void;
    afterReload?: () => void;
    reloadOnFailure?: boolean;
  }): Promise<PlotActionResult> => {
    if (editableRef.current.readOnly || !editableRef.current.active) return { success: false, error: "현재 화면에서는 변경할 수 없어요." };
    if (mutationLock.current) return { success: false, error: "진행 중인 작업이 끝난 뒤 다시 시도해 주세요." };
    if (options.confirmation && !confirm(options.confirmation)) return { success: false, error: "작업을 취소했습니다." };
    mutationLock.current = true;
    setBusy(options.label);
    setMessage(null);
    const describe = (text: string) => options.target ? options.target + " — " + text : text;
    try {
      const result = await request();
      if (result.success) {
        const fallback = typeof options.success === "function" ? options.success(result) : options.success;
        setMessage({ type: "success", text: describe(result.message || fallback) });
        options.onSuccess?.();
      } else {
        setMessage({ type: "error", text: describe(result.error || options.error) });
      }
      if (result.success || options.reloadOnFailure) await load();
      if (result.success) options.afterReload?.();
      return result;
    } catch (error) {
      const failure = { success: false, error: "응답을 확인하지 못했어요. 최신 목록을 확인한 뒤 다시 시도해 주세요." };
      if (!recoverFromDeploySkew(error)) {
        setMessage({ type: "error", text: describe(failure.error) });
        await load();
      }
      return failure;
    } finally {
      mutationLock.current = false;
      setBusy(null);
    }
  };

  const handleSync = () => runMutation(syncMyPlots, {
    label: "동기화", success: (result) => result.count === undefined ? "동기화했습니다." : "플롯 " + result.count + "개를 동기화했습니다.", error: "동기화에 실패했습니다.",
  });

  const handleTrust = (plotId: string, world: string) => {
    const name = trustInput.trim();
    if (!name) return;
    const revision = draftRevision.current;
    return runMutation(() => trustPlotMemberAction(plotId, name, world), {
      label: "멤버 초대", target: plotLabel(plotId, world), success: "초대했습니다.", error: "초대에 실패했습니다.",
      onSuccess: () => { if (revision === draftRevision.current) setTrustInput(""); },
    });
  };
  const handleUntrust = (plotId: string, member: PlotMember, world: string) => runMutation(() => untrustPlotMemberAction(plotId, member.uuid || member.name, world), {
    label: "멤버 제외", target: plotLabel(plotId, world), success: "제외했습니다.", error: "제외에 실패했습니다.",
  });
  const trustByName = (plotId: string, name: string, world: string) => runMutation(() => trustPlotMemberAction(plotId, name, world), {
    label: "멤버 초대", target: plotLabel(plotId, world), success: name + " 님을 초대했습니다.", error: "초대에 실패했습니다.",
  });
  const untrustByName = (plotId: string, name: string, world: string) => runMutation(() => untrustPlotMemberAction(plotId, name, world), {
    label: "멤버 제외", target: plotLabel(plotId, world), success: name + " 님을 제외했습니다.", error: "제외에 실패했습니다.",
  });

  const handleTransfer = (plotId: string, world: string) => {
    const name = transferInput.trim();
    if (!name) return;
    const revision = draftRevision.current;
    const target = plotLabel(plotId, world);
    return runMutation(() => transferPlotOwnerAction(plotId, name, world), {
      label: "소유권 양도", target, success: "양도 신청을 전송했습니다.", error: "양도 신청에 실패했습니다.",
      confirmation: target + "의 소유권을 " + name + " 님에게 양도 신청합니다.\n상대가 수락해야 완료됩니다. 계속할까요?",
      onSuccess: () => { if (revision === draftRevision.current) setTransferInput(""); },
    });
  };
  const handleIncoming = (transfer: IncomingTransfer, accept: boolean) => {
    if (!transfer.world) {
      setMessage({ type: "error", text: "양도 대상의 월드를 확인할 수 없어요. 목록을 새로 확인한 뒤 다시 시도해 주세요." });
      return;
    }
    const target = `${plotWorldTitle(transfer.world)} · ${transfer.plot_id}`;
    return runMutation(() => accept ? acceptIncomingTransferAction(transfer.id) : rejectIncomingTransferAction(transfer.id), {
      label: accept ? "양도 수락" : "양도 거절", target,
      success: accept ? "양도를 수락했습니다." : "양도를 거절했습니다.",
      error: accept ? "수락에 실패했습니다." : "거절에 실패했습니다.",
      reloadOnFailure: true, afterReload: accept ? onClaimed : undefined,
      confirmation: accept
        ? `${transfer.from_name} 님이 보낸 ${target} 플롯을 받으시겠습니까?\n수락하면 이 플롯의 소유권이 내 계정으로 이전됩니다.`
        : `${transfer.from_name} 님이 보낸 ${target} 플롯의 양도를 거절하시겠습니까?`,
    });
  };

  const purchasePlot = (request: () => Promise<PlotActionResult>, plotId: string, world: string) => {
    const revision = selectionRevision.current;
    return runMutation(request, {
      label: "플롯 구매", target: plotLabel(plotId, world), success: "구매했습니다.", error: "구매에 실패했습니다.",
      afterReload: () => {
        if (selectionRevision.current === revision) selectPlot(plotUid(world, plotId));
        onClaimed?.();
      },
    });
  };
  const handleClaim = (plotId: string, world: string) => purchasePlot(() => claimPlotAction(plotId, world), plotId, world);
  const handleBuyAuction = (plotId: string, world: string) => purchasePlot(() => buyAuctionAction(plotId, world), plotId, world);
  const handleDelete = (plotId: string, world: string) => {
    const target = plotLabel(plotId, world);
    return runMutation(() => deletePlotAction(plotId, world), {
      label: "플롯 삭제", target, success: "삭제했습니다.", error: "삭제에 실패했습니다.", afterReload: onClaimed,
      confirmation: target + "을(를) 삭제하시겠습니까?\n건축물이 초기화되고 소유권이 사라집니다. (되돌릴 수 없음)",
    });
  };
  const handleLeave = (plotId: string, world: string) => {
    const target = plotLabel(plotId, world);
    return runMutation(() => leavePlotAction(plotId, world), {
      label: "플롯 나가기", target, success: "플롯에서 나갔습니다.", error: "나가기에 실패했습니다.",
      confirmation: target + "에서 나가시겠습니까?\n이 플롯의 건축 권한이 사라집니다.",
    });
  };
  const handleListAuction = (plotId: string, world: string) => {
    const input = auctionInput.trim();
    const price = Number(input);
    if (!/^[0-9]+$/.test(input) || !Number.isSafeInteger(price) || price <= 0) {
      setMessage({ type: "error", text: "가격은 1 이상인 정수로 입력해 주세요. 소수, 1e3 같은 표기나 너무 큰 금액은 사용할 수 없어요." });
      return;
    }
    const revision = draftRevision.current;
    const target = plotLabel(plotId, world);
    return runMutation(() => listAuctionAction(plotId, price, world), {
      label: "경매 등록", target, success: "경매 등록했습니다.", error: "경매 등록에 실패했습니다.",
      confirmation: target + "을(를) " + price.toLocaleString() + "코인에 경매 등록합니다.\n누군가 구매하면 소유권이 즉시 넘어가고 코인을 받습니다. 계속할까요?",
      onSuccess: () => { if (revision === draftRevision.current) setAuctionInput(""); },
    });
  };
  const handleCancelAuction = (plotId: string, world: string) => runMutation(() => cancelAuctionAction(plotId, world), {
    label: "경매 취소", target: plotLabel(plotId, world), success: "경매를 취소했습니다.", error: "경매 취소에 실패했습니다.",
  });

  const selected = plots.find((p) => p.uid === selectedUid) || null;

  // 필터 칩 카운트 + 월드별 그룹(기본 플롯월드 → 크기 오름차순). 그룹 안은 소유 우선·좌표순.
  const filterCounts = useMemo(
    () => ({
      all: plots.length,
      owned: plots.filter((p) => p.owned).length,
      invited: plots.filter((p) => !p.owned).length,
      auction: plots.filter((p) => p.auctionPrice != null).length,
    }),
    [plots]
  );
  const q = search.normalize("NFKC").trim().toLocaleLowerCase();
  const groups = useMemo(() => {
    const visible = plots.filter((p) => {
      const passFilter =
        filter === "all" ? true : filter === "owned" ? p.owned : filter === "invited" ? !p.owned : p.auctionPrice != null;
      if (!passFilter) return false;
      if (!q) return true;
      return matchesPlotSearch(p, q);
    });
    const map = new Map<string, Plot[]>();
    for (const p of visible) {
      const arr = map.get(p.world);
      if (arr) arr.push(p);
      else map.set(p.world, [p]);
    }
    return [...map.entries()]
      .sort((a, b) => plotWorldOrder(a[0]) - plotWorldOrder(b[0]))
      .map(([world, list]) => ({ world, list: [...list].sort(comparePlots) }));
  }, [plots, filter, q]);

  // 목록에서 다른 월드의 플롯도 바로 보이도록 기본적으로 펼친다.
  const isGroupCollapsed = (world: string) => collapsedOverrides[world] ?? false;

  // 지도 플롯 메뉴 "관리 열기" — 해당 플롯 선택(그룹 펼침 포함) + 정보 패널로 스크롤.
  const handleManage = useCallback(
    (plotId: string, world: string) => {
      selectPlot(plotUid(world, plotId));
      if (manageTimer.current !== null) clearTimeout(manageTimer.current);
      manageTimer.current = setTimeout(() => {
        manageTimer.current = null;
        const panel = infoPanelRef.current;
        if (!panel) return;
        if (window.matchMedia("(min-width: 1000px) and (min-height: 540px)").matches) panel.scrollTop = 0;
        else panel.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "nearest" });
        panel.focus({ preventScroll: true });
      }, 60);
    },
    [selectPlot]
  );

  const fullMapHref = `/map?${new URLSearchParams({
    world: selected?.world ?? PLOT_WORLD,
    map: "surface",
    x: String(selected?.centerX ?? 0),
    y: "64",
    z: String(selected?.centerZ ?? 0),
    zoom: "3",
  })}`;

  // 지도 플레이어 메뉴 — 웹 캐시로 멤버 여부를 추정해 유력 액션을 위에 두되, 두 액션을 모두 노출한다.
  // (캐시가 최신이 아닐 수 있어 "추방"만/"초대"만 남기면 막다른 길이 생김 → 항상 반대 액션도 제공.)
  const buildPlayerActions = (player: string): MapPlayerAction[] => {
    if (!selected?.owned || readOnly) return [];
    const sel = selected;
    const label = sel.alias || `플롯 ${sel.id}`;
    const invite: MapPlayerAction = { label: `'${label}' 에 초대 (Trust)`, run: (p) => trustByName(sel.id, p, sel.world) };
    const untrust: MapPlayerAction = { label: `'${label}' 에서 추방 (Untrust)`, run: (p) => untrustByName(sel.id, p, sel.world), danger: true };
    const isMember = sel.trusted.some((m) => m.name.toLowerCase() === player.toLowerCase());
    return isMember ? [untrust, invite] : [invite, untrust];
  };


  useEffect(() => {
    if (!active) return;
    const list = plotListRef.current;
    const row = list?.querySelector<HTMLElement>('[data-plot-uid][aria-pressed="true"]');
    if (list && row) {
      const bounds = list.getBoundingClientRect();
      const item = row.getBoundingClientRect();
      if (item.top < bounds.top) list.scrollTop -= bounds.top - item.top + 6;
      else if (item.bottom > bounds.bottom) list.scrollTop += item.bottom - bounds.bottom + 6;
    }
  }, [active, selectedUid, mapFocusSeq, loading, filter, q]);

  useEffect(() => {
    if (!active) return;
    const panel = infoPanelRef.current;
    if (panel) panel.scrollTop = 0;
    if (!panel || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const tween = gsap.fromTo(panel, { opacity: .65 }, { opacity: 1, duration: .18, ease: "power1.out", clearProps: "opacity" });
    return () => { tween.revert(); };
  }, [active, selectedUid, mapFocusSeq, loading]);

  const memberPlot = plots.find((plot) => plot.uid === memberPlotUid) || null;

  if (loading) {
    return <div className={styles.root} role="status" aria-label="플롯 정보를 불러오는 중">
      <div className="bc-skeleton h-11 w-48 rounded-lg" />
      <div className={styles.workspace}><div className={`bc-skeleton ${styles.mapSkeleton}`} /><div className={`bc-skeleton ${styles.infoSkeleton}`} /></div>
    </div>;
  }

  return (
    <div className={styles.root}>
      <Toast message={message} onClose={() => setMessage(null)} active={active} />
      <div className={styles.toolbar}>
        <div className={styles.mapHeading}><h2>플롯 보관함</h2>{readOnly ? <span>{marketCount !== null ? `구매 가능한 플롯 ${marketCount}곳` : "플롯 거래 지도 확인 중"}</span> : <button ref={purchaseGuideButtonRef} type="button" className={styles.findPlotButton} aria-expanded={purchaseGuideOpen} aria-controls={`${listId}-purchase-guide`} onClick={() => { setPurchaseGuideOpen(true); jumpTo(infoPanelRef.current, { align: "start" }); }}><ShoppingCart size={18} aria-hidden="true" />구매할 플롯 찾기{marketCount !== null && <span>{marketCount}곳</span>}</button>}</div>
        <div className={styles.toolbarActions}>
          {!readOnly && <button type="button" onClick={handleSync} disabled={busy !== null} className={styles.quietButton}>
            {syncing ? <Loader2 size={18} className="animate-spin" aria-hidden="true" /> : <RefreshCw size={18} aria-hidden="true" />} 동기화
          </button>}
          <Link href={fullMapHref} target="_blank" rel="noopener noreferrer" className={styles.quietButton}>전체 지도 <ArrowUpRight size={18} aria-hidden="true" /></Link>
        </div>
      </div>

      <div className={styles.workspace}>
        <div ref={pickerRef} id={`${listId}-picker`} tabIndex={-1} className={styles.quickPicker} aria-label="내 플롯과 초대된 플롯">
          <h2 className={styles.pickerTitle}>내 플롯 목록 <span>{plots.length}개</span></h2>
        {loadError && <div className={styles.loadNotice} role="alert"><p>{loadError}</p><button type="button" onClick={() => load()} disabled={listRefreshing} className={styles.secondaryButton}>목록 다시 확인</button></div>}
        {plots.length === 0 ? !loadError && <div className={styles.emptyState}><Layers size={24} aria-hidden="true" /><p>표시할 플롯이 없습니다.</p></div> : <>
          <div className={styles.listTools}>
            <div className={styles.filters} aria-label="플롯 목록 필터">{([
              { id: "all", label: "전체", n: filterCounts.all }, { id: "owned", label: "내 플롯", n: filterCounts.owned }, { id: "invited", label: "초대", n: filterCounts.invited }, { id: "auction", label: "경매중", n: filterCounts.auction },
            ] as { id: PlotFilter; label: string; n: number }[]).filter((item) => item.id === "all" || item.n > 0 || item.id === filter).map((item) => <button type="button" key={item.id} onClick={() => setFilter(item.id)} aria-pressed={filter === item.id}>{item.label}<span>{item.n}</span></button>)}</div>
            <div className={styles.searchField}><Search size={18} aria-hidden="true" /><input ref={plotSearchRef} type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="이름·좌표 검색" title="플롯 이름, 좌표, 월드, 소유자로 검색" aria-label="플롯 검색" />{search && <button type="button" onClick={() => { setSearch(""); plotSearchRef.current?.focus({ preventScroll: true }); }} aria-label="검색 지우기"><X size={18} aria-hidden="true" /></button>}</div>
          </div>
          {groups.length === 0 ? <div className={styles.emptyState}><p>조건에 맞는 플롯이 없습니다.</p><button type="button" className={styles.secondaryButton} onClick={() => { setFilter("all"); setSearch(""); }}>필터 초기화</button></div> : <div ref={plotListRef} className={styles.plotGroups} aria-label="플롯 목록">
            {groups.map((group, index) => {
              const collapsed = q ? false : isGroupCollapsed(group.world);
              const selectedIndex = group.list.findIndex((plot) => plot.uid === selectedUid);
              const showAll = !!q || expandedGroups.has(group.world) || selectedIndex >= PER_GROUP_CAP;
              const shown = showAll ? group.list : group.list.slice(0, PER_GROUP_CAP);
              const hiddenCount = group.list.length - shown.length;
              return <section key={group.world}>
                <button type="button" className={styles.groupToggle} onClick={() => setCollapsedOverrides((previous) => ({ ...previous, [group.world]: !collapsed }))} aria-expanded={!collapsed} aria-controls={`${listId}-group-${index}`} disabled={!!q}>
                  <Globe size={18} aria-hidden="true" /><strong>{plotWorldTitle(group.world)}</strong><span>{group.list.length}개</span><ChevronDown size={18} aria-hidden="true" />
                </button>
                <div id={`${listId}-group-${index}`} hidden={collapsed}>
                  <div className={styles.plotGrid}>{shown.map((plot) => <PlotTile key={plot.uid} plot={plot} selected={selectedUid === plot.uid} active={active && !collapsed} onSelect={() => selectPlot(plot.uid)} />)}</div>
                  {hiddenCount > 0 && <button type="button" className={styles.moreButton} onClick={() => setExpandedGroups((previous) => new Set(previous).add(group.world))}>+{hiddenCount}개 더 보기</button>}
                </div>
              </section>;
            })}
          </div>}
        </>}
        </div>
        <section ref={mapAreaRef} id={`${listId}-map`} tabIndex={-1} className={styles.mapArea} aria-label="플롯 지도">
          <div className={styles.mapLabel}><h3>위치 확인</h3><span>{selected ? `${plotWorldTitle(selected.world)} · ${selected.id}` : "목록에서 플롯을 선택하세요"}</span></div>
          <div className={styles.mapSurface}>
            {mapTiles ? <TilePlotMap
              active={active}
              world={selected?.world ?? PLOT_WORLD}
              plotId={selected?.id ?? null}
              x={selected?.centerX ?? undefined}
              z={selected?.centerZ ?? undefined}
              focusKey={`${selectedUid ?? "overview"}:${focusSeq}:${mapFocusSeq}`}
              className={styles.mapCanvas}
              onMarketCount={setMarketCount}
              title={selected ? `선택된 플롯: ${selected.alias || selected.id}` : "플롯 지도"}
              onClaim={handleClaim}
              onBuyAuction={handleBuyAuction}
              onManage={handleManage}
              readOnly={readOnly}
              balance={balance}
            /> : <EmbeddedWorldMap
              active={active}
              world={selected?.world ?? PLOT_WORLD}
              x={selected?.centerX ?? 0}
              z={selected?.centerZ ?? 0}
              focusKey={`${selectedUid ?? "overview"}:${focusSeq}:${mapFocusSeq}`}
              className={styles.mapCanvas}
              plotWorldsOnly
              showPlots
              onMarketCount={setMarketCount}
              title={selected ? `선택된 플롯: ${selected.alias || selected.id}` : "플롯 지도"}
              playerActions={buildPlayerActions}
              onClaim={handleClaim}
              onBuyAuction={handleBuyAuction}
              onManage={handleManage}
              readOnly={readOnly}
              balance={balance}
            />}
          </div>
        </section>

        <aside className={styles.sidePanel} aria-label="플롯 선택 및 관리">
          <div ref={infoPanelRef} tabIndex={-1} className={styles.infoPanel} aria-label="선택한 플롯 관리">
          <div id={`${listId}-purchase-guide`} className={styles.purchaseGuide} hidden={!purchaseGuideOpen || readOnly}>
            <div><strong>지도에서 빈 플롯을 골라 보세요.</strong><p>초록색 구역을 누르면 가격을 볼 수 있어요. <b>구매 확정</b>을 누르기 전에는 코인이 차감되지 않아요.</p><p>빈 구역이 안 보이면 지도 위에서 다른 월드를 고르거나 <b>플롯 켜짐</b>을 확인해 주세요.</p><button type="button" className={styles.secondaryButton} onClick={() => { setPurchaseGuideOpen(false); jumpTo(mapAreaRef.current, { align: "start" }); }}>지도에서 찾기</button></div>
            <button type="button" className={styles.closeButton} aria-label="플롯 구매 안내 닫기" onClick={() => { setPurchaseGuideOpen(false); jumpTo(purchaseGuideButtonRef.current); }}><X size={20} aria-hidden="true" /></button>
          </div>
          <h2 className={styles.sectionTitle}>플롯 정보</h2>
          {busy && <p className={styles.operationStatus} role="status"><Loader2 size={18} className="animate-spin" aria-hidden="true" />{busy} 처리 중이에요.</p>}
          {loadError && <div className={styles.loadNotice} role="alert"><p>{loadError}</p>{plots.length > 0 && <small>이전에 확인한 목록이 포함될 수 있어요.</small>}<button type="button" onClick={() => load()} disabled={listRefreshing} className={styles.secondaryButton}><RefreshCw size={18} aria-hidden="true" />{listRefreshing ? "확인 중" : "목록 다시 확인"}</button></div>}
          {!selected ? !loadError && <div className={styles.emptyState}>
            <Globe size={26} aria-hidden="true" /><strong>{plots.length ? "플롯을 선택해 주세요." : "아직 표시할 플롯이 없어요."}</strong><p>{plots.length ? "목록에서 관리할 구역을 고르면 지도와 정보가 함께 바뀝니다." : "이미 플롯이 있다면 동기화해 주세요. 지도에서 빈 플롯을 선택하면 구매 조건을 확인할 수 있어요."}</p>
            {plots.length > 0 && <button type="button" onClick={() => jumpTo(plotSearchRef.current)} className={styles.secondaryButton}>목록에서 플롯 찾기</button>}
          </div> : <>
            <div className={styles.selectedHeading}><strong>{selected.alias || `플롯 ${selected.id}`}</strong><span className={styles.statusBadge}>{selected.owned ? "내 플롯" : "초대된 플롯"}</span></div>
            <p className={styles.plotMetadata}>{plotWorldTitle(selected.world)} · <code>{selected.id}</code>{!selected.owned && selected.ownerName && <><br />소유자 {selected.ownerName}</>}</p>
            <button type="button" className={styles.memberButton} aria-haspopup="dialog" onClick={() => { draftRevision.current++; setMemberPlotUid(selected.uid); setTrustInput(""); setMessage(null); }}>
              <Users size={20} aria-hidden="true" /><span>{selected.owned && !readOnly ? "멤버 초대 및 관리" : "초대된 멤버 보기"}<small>{selected.trusted.length}명</small></span><ArrowUpRight size={18} aria-hidden="true" />
            </button>
            {selected.owned && !readOnly && <details className={styles.management}><summary>양도·경매·삭제{selected.auctionPrice != null && <span>경매중</span>}<ChevronDown size={18} aria-hidden="true" /></summary>
              <label className={styles.fieldLabel} htmlFor={`${listId}-transfer`}>소유권 양도</label>
              <div className={styles.inputRow}><input id={`${listId}-transfer`} value={transferInput} onChange={(event) => { draftRevision.current++; setTransferInput(event.target.value); }} placeholder="양도할 닉네임" /><button type="button" onClick={() => handleTransfer(selected.id, selected.world)} disabled={busy !== null || !transferInput.trim()} className={styles.secondaryButton}><ArrowUpRight size={18} aria-hidden="true" />양도</button></div>
              <div className={styles.auctionArea}>
                {selected.auctionPrice != null ? <><p className={styles.auctionPrice}><Tag size={18} aria-hidden="true" />경매중 · {selected.auctionPrice.toLocaleString()}코인</p><button type="button" onClick={() => handleCancelAuction(selected.id, selected.world)} disabled={busy !== null} className={styles.secondaryButton}>경매 취소</button></> : <>
                  <label className={styles.fieldLabel} htmlFor={`${listId}-auction`}>경매 등록</label>
                  <div className={styles.inputRow}><input id={`${listId}-auction`} type="text" inputMode="numeric" value={auctionInput} onChange={(event) => { draftRevision.current++; setAuctionInput(event.target.value); }} placeholder="가격 (코인)" /><button type="button" onClick={() => handleListAuction(selected.id, selected.world)} disabled={busy !== null || !auctionInput.trim()} className={styles.secondaryButton}><Tag size={18} aria-hidden="true" />등록</button></div>
                </>}
              </div>
              <button type="button" onClick={() => handleDelete(selected.id, selected.world)} disabled={busy !== null} className={styles.dangerButton}><Trash2 size={18} aria-hidden="true" />플롯 삭제</button>
            </details>}
            {!selected.owned && !readOnly && <button type="button" onClick={() => handleLeave(selected.id, selected.world)} disabled={busy !== null} className={styles.dangerButton}><LogOut size={18} aria-hidden="true" />이 플롯에서 나가기</button>}
          </>}

          {pending.length > 0 && <details className={styles.transferNotice}>
            <summary><Clock size={18} aria-hidden="true" />보낸 양도 {pending.length}건<ChevronDown size={18} aria-hidden="true" /></summary>
            <ul>{pending.map((transfer) => <li key={transfer.id}><p>{transfer.world ? plotWorldTitle(transfer.world) : "월드 정보 없음"} · <code>{transfer.plot_id}</code></p><span>받는 사람 {transfer.target_name}</span><small>상대 수락 대기</small></li>)}</ul>
          </details>}
          {!readOnly && incoming.length > 0 && <details className={styles.transferNotice} open>
            <summary><ArrowDownLeft size={18} aria-hidden="true" />받은 양도 {incoming.length}건<ChevronDown size={18} aria-hidden="true" /></summary>
            <ul>{incoming.map((transfer) => <li key={transfer.id}><p><strong>{transfer.world ? plotWorldTitle(transfer.world) : "월드 정보 없음"}</strong> · <code>{transfer.plot_id}</code></p><p>보낸 사람 {transfer.from_name}</p>{!transfer.world && <small>목록을 새로 확인한 뒤 수락해 주세요.</small>}<div className={styles.transferActions}><button type="button" onClick={() => handleIncoming(transfer, true)} disabled={busy !== null || !transfer.world} className={styles.primaryButton}><Check size={18} aria-hidden="true" />수락</button><button type="button" onClick={() => handleIncoming(transfer, false)} disabled={busy !== null || !transfer.world} className={styles.secondaryButton}><X size={18} aria-hidden="true" />거절</button></div></li>)}</ul>
          </details>}
          </div>
        </aside>
      </div>



      <PlotDialog open={active && memberPlotUid !== null} title={memberPlot?.owned && !readOnly ? "멤버 초대 및 관리" : "초대된 멤버"} description={memberPlot ? `${memberPlot.alias || `플롯 ${memberPlot.id}`} · ${plotWorldTitle(memberPlot.world)}` : "플롯 정보를 다시 확인해 주세요."} onClose={() => { draftRevision.current++; setMemberPlotUid(null); }}>
        {memberPlot && <>
          {memberPlot.owned && !readOnly && <div className={styles.inviteForm}><label htmlFor={memberInputId}>초대할 마인크래프트 닉네임</label><div className={styles.inputRow}><input id={memberInputId} value={trustInput} onChange={(event) => { draftRevision.current++; setTrustInput(event.target.value); }} onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing && busy === null) handleTrust(memberPlot.id, memberPlot.world); }} placeholder="닉네임 입력" /><button type="button" className={styles.primaryButton} onClick={() => handleTrust(memberPlot.id, memberPlot.world)} disabled={busy !== null || !trustInput.trim()}>{busy !== null ? <Loader2 size={18} className="animate-spin" aria-hidden="true" /> : <UserPlus size={18} aria-hidden="true" />}초대</button></div></div>}
          {message && <p className={styles.dialogMessage} data-error={message.type === "error" || undefined} role={message.type === "error" ? "alert" : "status"}>{message.text}</p>}
          <div className={styles.memberList}><h3>초대된 멤버 <span>{memberPlot.trusted.length}명</span></h3>{memberPlot.trusted.length === 0 ? <p>아직 초대된 멤버가 없습니다.</p> : <div>{memberPlot.trusted.map((member) => <McMemberChip key={member.uuid || member.name} id={member.uuid} name={member.name} onRemove={memberPlot.owned && !readOnly ? () => handleUntrust(memberPlot.id, member, memberPlot.world) : undefined} disabled={busy !== null} />)}</div>}</div>
        </>}
      </PlotDialog>
    </div>
  );
}
