"use client";

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { ShoppingCart, Loader2, Tag, Users, Settings2 } from "lucide-react";
import { getPlotPublicInfo } from "@/app/actions/minecraft";
import type { MapPlotSelection } from "@/lib/map-explorer";
import { plotWorldTitle } from "@/lib/plotWorlds";
import McAvatar from "./McAvatar";

interface PlotInfo {
  found: boolean;
  alias?: string | null;
  ownerName?: string | null;
  ownerUuid?: string | null;
  mine?: boolean;
  trusted?: { uuid?: string; name: string }[];
  memberCount?: number;
  auctionPrice?: number | null;
}

/** 서버의 플롯 정보를 표시하고 기존 구매 확인·관리 액션을 연결한다. */
export default function MapPlotContextMenu({
  selection,
  onDismiss,
  onBusyChange,
  onClaim,
  onBuyAuction,
  onManage,
  readOnly = false,
  balance = null,
  container = null,
}: {
  selection: MapPlotSelection;
  onDismiss: () => void;
  onBusyChange?: (busy: boolean) => void;
  onClaim: (plotId: string, world: string) => Promise<{ success: boolean; message?: string; error?: string }>;
  onBuyAuction: (plotId: string, world: string) => Promise<{ success: boolean; message?: string; error?: string }>;
  /** 내 소유 플롯이면 "관리 열기" — 목록에서 해당 플롯을 선택(정보 패널로 스크롤)한다. */
  onManage?: (plotId: string, world: string) => void;
  readOnly?: boolean;
  /** 코인 잔액(null=미연동/미확인) — 구매 확인 단계에 표시. 최종 검증은 서버가 한다. */
  balance?: number | null;
  /** 메뉴를 붙일 요소(기본 document.body). 전체 화면인 지도는 그 요소 밖이 보이지 않아 지도 요소를 넘긴다. */
  container?: Element | null;
}) {
  const menu = { ...selection.plot, plotId: selection.plot.id };
  const menuRef = useRef<HTMLDivElement>(null);
  const purchaseButtonRef = useRef<HTMLButtonElement>(null);
  const cancelButtonRef = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState<null | "claim" | "auction">(null); // 코인 차감 전 확인 단계(원클릭 오구매 방지)
  const previousConfirming = useRef(confirming);
  const busyRef = useRef(false);
  const [failure, setFailure] = useState("");
  const [info, setInfo] = useState<PlotInfo | null>(null); // 지연 보강 정보(null=로딩/미확인)

  useLayoutEffect(() => {
    if (confirming) cancelButtonRef.current?.focus({ preventScroll: true });
    else if (previousConfirming.current) purchaseButtonRef.current?.focus({ preventScroll: true });
    previousConfirming.current = confirming;
  }, [confirming]);

  useEffect(() => {
    let canceled = false;
    if (menu.status !== "empty") {
      getPlotPublicInfo(menu.plotId, menu.world).then((res) => {
        if (!canceled) setInfo(res.success && res.found ? (res as PlotInfo) : { found: false });
      }).catch(() => { if (!canceled) setInfo({ found: false }); });
    }
    return () => { canceled = true; };
  }, [menu.plotId, menu.world, menu.status]);

  useLayoutEffect(() => {
    const position = () => {
      const element = menuRef.current;
      if (!element) return;
      const { width, height } = element.getBoundingClientRect();
      element.style.left = `${Math.max(8, Math.min(selection.clientX, window.innerWidth - width - 8))}px`;
      element.style.top = `${Math.max(8, Math.min(selection.clientY, window.innerHeight - height - 8))}px`;
    };
    position();
    window.addEventListener("resize", position);
    return () => window.removeEventListener("resize", position);
  });

  useEffect(() => {
    menuRef.current?.focus();
    const close = (event: PointerEvent) => {
      if (!busyRef.current && !menuRef.current?.contains(event.target as Node)) onDismiss();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busyRef.current) { e.preventDefault(); onDismiss(); }
    };
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [onDismiss]);

  const run = async (fn: (id: string, world: string) => Promise<{ success: boolean }>) => {
    if (busyRef.current) return;
    setBusy(true);
    busyRef.current = true;
    onBusyChange?.(true);
    setFailure("");
    try {
      await fn(menu.plotId, menu.world); // 결과 배너는 호출부(PlotsView)가 표시
      onDismiss();
    } catch {
      setFailure("요청 결과를 확인하지 못했습니다. 플롯과 잔액을 확인한 뒤 다시 시도해 주세요.");
      setConfirming(null);
    } finally {
      // 액션이 throw 해도 busy 를 반드시 해제 — 아니면 메뉴가 닫히지 않는 잠금 상태가 된다.
      setBusy(false);
      busyRef.current = false;
      onBusyChange?.(false);
    }
  };

  const headerCls =
    menu.status === "auction" ? "bg-amber-50/70" : menu.status === "owned" ? "bg-sky-50/70" : "bg-emerald-50/70";
  const labelCls =
    menu.status === "auction" ? "text-amber-600" : menu.status === "owned" ? "text-sky-600" : "text-emerald-600";
  const title =
    menu.status === "auction" ? "경매 매물" : menu.status === "owned" ? "점유된 플롯" : "구매 가능한 플롯";
  // 보강 정보가 오면 별칭·정확한 소유자명 우선, 아니면 지도 API 정보.
  const ownerName = (info?.found && info.ownerName) || menu.owner || "?";
  const alias = info?.found ? info.alias : null;
  const trusted = (info?.found && info.trusted) || [];
  const memberCount = info?.found ? info.memberCount ?? trusted.length : null;

  return createPortal(
    <div
      ref={menuRef}
      role="dialog"
      aria-label={`플롯 ${menu.plotId} 메뉴`}
      tabIndex={-1}
      className="fixed z-[10000] w-[264px] max-w-[calc(100vw-16px)] max-h-[calc(100dvh-16px)] bg-white border border-neutral-200 rounded-xl shadow-2xl overflow-auto outline-none"
      style={{ left: selection.clientX, top: selection.clientY }}
    >
      <div className={`px-3 py-2 border-b border-neutral-100 ${headerCls}`}>
        <div className={`text-[9px] uppercase tracking-wider font-bold ${labelCls}`}>{title}</div>
        <div className="flex items-baseline gap-1.5 min-w-0">
          <span className="font-bold text-sm text-neutral-900 truncate">{alias || `플롯 ${menu.plotId}`}</span>
          <span className="font-mono text-[10px] text-neutral-400 shrink-0">{menu.plotId}</span>
        </div>
        <div className="text-[10px] text-neutral-400 mt-0.5">{plotWorldTitle(menu.world)}</div>
      </div>
      <div className="p-2">
        {failure && <p role="alert" className="mb-2 text-xs text-rose-600">{failure}</p>}
        {menu.status === "empty" ? (
          <>
            {menu.price > 0 && confirming !== "claim" && (
              <div className="flex items-center justify-center gap-1 text-xs font-bold text-emerald-700 mb-1.5">
                <Tag size={12} /> 분양가 {menu.price.toLocaleString()} 코인
              </div>
            )}
            {!readOnly &&
              (confirming === "claim" ? (
                <PurchaseConfirm cancelButtonRef={cancelButtonRef} price={menu.price} balance={balance} busy={busy} accent="emerald" onCancel={() => setConfirming(null)} onConfirm={() => run(onClaim)} />
              ) : (
                <>
                  <button
                    ref={purchaseButtonRef}
                    type="button"
                    onClick={() => setConfirming("claim")}
                    disabled={busy}
                    className="w-full min-h-12 flex items-center justify-center gap-1.5 px-3 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold rounded-lg transition-colors disabled:opacity-50"
                  >
                    <ShoppingCart size={18} />
                    {menu.price > 0 ? `구매 ${menu.price.toLocaleString()}코인` : "구매 (claim)"}
                  </button>
                  <p className="text-[10px] text-neutral-400 text-center mt-1.5 leading-tight">
                    {menu.price > 0 ? "코인이 차감되고 소유권을 받습니다." : "연동된 마인크래프트 계정으로 소유권을 받습니다."}
                  </p>
                </>
              ))}
          </>
        ) : (
          <>
            {/* 소유자 — 아바타 + 닉네임 (보강 전엔 마커 라벨 값) */}
            <div className="flex items-center gap-2 px-1 py-1">
              <McAvatar id={info?.found ? info.ownerUuid : undefined} name={ownerName} size={24} />
              <div className="min-w-0 flex-1">
                <div className="text-[9px] uppercase tracking-wider font-bold text-neutral-400">소유자</div>
                <div className="text-xs font-bold text-neutral-800 truncate">{ownerName}</div>
              </div>
              {info === null && menu.status === "owned" && <Loader2 size={12} className="animate-spin text-neutral-300 shrink-0" />}
            </div>

            {/* 멤버 — 웹 캐시가 있을 때만(소유자가 sync 한 플롯) */}
            {info?.found && (
              <div className="px-1 py-1 border-t border-neutral-100 mt-1">
                <div className="flex items-center gap-1 text-[9px] uppercase tracking-wider font-bold text-neutral-400 mb-1">
                  <Users size={10} /> 멤버 <span className="bc-stat-num text-neutral-600">{memberCount ?? 0}</span>
                </div>
                {trusted.length > 0 ? (
                  <div className="flex flex-wrap gap-1">
                    {trusted.slice(0, 6).map((m) => (
                      <span key={m.uuid || m.name} className="inline-flex items-center gap-1 pl-0.5 pr-1.5 py-0.5 bg-neutral-100 rounded-full text-[10px] font-medium text-neutral-600">
                        <McAvatar id={m.uuid} name={m.name} size={14} />
                        <span className="truncate max-w-[72px]">{m.name || "?"}</span>
                      </span>
                    ))}
                    {trusted.length > 6 && <span className="text-[10px] text-neutral-400 self-center">+{trusted.length - 6}</span>}
                  </div>
                ) : (
                  <p className="text-[10px] text-neutral-400">초대된 멤버 없음</p>
                )}
              </div>
            )}

            {/* 경매: 가격 + 구매(확인 단계 — 코인 이체 + 소유권 이전) */}
            {menu.status === "auction" && (
              <div className="pt-1.5 mt-1 border-t border-neutral-100">
                {confirming !== "auction" && (
                  <div className="flex items-center justify-center gap-1 text-xs font-bold text-amber-700 mb-1.5">
                    <Tag size={12} /> {menu.price.toLocaleString()} 코인
                  </div>
                )}
                {!readOnly &&
                  (confirming === "auction" ? (
                    <PurchaseConfirm cancelButtonRef={cancelButtonRef} price={menu.price} balance={balance} busy={busy} accent="amber" onCancel={() => setConfirming(null)} onConfirm={() => run(onBuyAuction)} />
                  ) : (
                    <button
                      ref={purchaseButtonRef}
                      type="button"
                      onClick={() => setConfirming("auction")}
                      disabled={busy}
                      className="w-full min-h-12 flex items-center justify-center gap-1.5 px-3 py-2 bg-amber-500 hover:bg-amber-600 text-white text-sm font-bold rounded-lg transition-colors disabled:opacity-50"
                    >
                      <ShoppingCart size={18} />
                      {`구매 ${menu.price.toLocaleString()}코인`}
                    </button>
                  ))}
              </div>
            )}

            {/* 내 플롯이면 관리 바로가기 — 목록에서 선택 + 정보 패널로 이동 */}
            {info?.found && info.mine && onManage && !readOnly && (
              <button
                onClick={() => {
                  const m = menu;
                  onDismiss();
                  onManage(m.plotId, m.world);
                }}
                className="mt-1.5 w-full flex items-center justify-center gap-1.5 px-3 py-2 bg-[#1E2022] hover:bg-neutral-700 text-white text-xs font-bold rounded-lg transition-colors"
              >
                <Settings2 size={13} /> 내 플롯 — 관리 열기
              </button>
            )}
          </>
        )}
      </div>
    </div>, container ?? document.body
  );
}

/** 코인 차감 구매의 확인 단계 — 가격·내 잔액을 보여주고 부족하면 확정을 잠근다(최종 검증은 서버). */
function PurchaseConfirm({
  cancelButtonRef,
  price,
  balance,
  busy,
  accent,
  onCancel,
  onConfirm,
}: {
  cancelButtonRef: RefObject<HTMLButtonElement | null>;
  price: number;
  balance: number | null | undefined;
  busy: boolean;
  accent: "emerald" | "amber";
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const insufficient = typeof balance === "number" && price > balance;
  const btnCls = accent === "emerald" ? "bg-emerald-600 hover:bg-emerald-700" : "bg-amber-500 hover:bg-amber-600";
  return (
    <div>
      <div className="rounded-lg bg-neutral-50 border border-neutral-200 px-2.5 py-2 mb-1.5 text-[11px] text-neutral-600 space-y-1">
        <div className="flex items-center justify-between">
          <span>가격</span>
          <b className="text-neutral-900">{price > 0 ? `${price.toLocaleString()} 코인` : "무료"}</b>
        </div>
        {typeof balance === "number" && (
          <div className="flex items-center justify-between">
            <span>내 잔액</span>
            <b className={insufficient ? "text-rose-600" : "text-neutral-900"}>{balance.toLocaleString()} 코인</b>
          </div>
        )}
        {insufficient && <div className="text-rose-600 font-bold">잔액이 부족합니다.</div>}
      </div>
      <div className="flex gap-1.5">
        <button
          ref={cancelButtonRef}
          type="button"
          onClick={onCancel}
          disabled={busy}
          className="flex-1 min-h-12 px-3 py-2 rounded-lg border border-neutral-200 text-neutral-600 hover:bg-neutral-50 text-sm font-bold transition-colors disabled:opacity-50"
        >
          취소
        </button>
        <button
          type="button"
          onClick={onConfirm}
          disabled={busy || insufficient}
          className={`flex-1 min-h-12 flex items-center justify-center gap-1.5 px-3 py-2 text-white text-sm font-bold rounded-lg transition-colors disabled:opacity-50 ${btnCls}`}
        >
          {busy ? <Loader2 size={18} className="animate-spin" /> : <ShoppingCart size={18} />} {busy ? "구매 중..." : "구매 확정"}
        </button>
      </div>
    </div>
  );
}
