"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Loader2 } from "lucide-react";
import { getPlayerPublicInfo } from "@/app/actions/minecraft";
import type { MapPlayerSelection } from "@/lib/map-explorer";
import McAvatar from "./McAvatar";

export interface MapPlayerAction {
  label: string;
  run: (player: string) => void;
  danger?: boolean;
}

/** 사이트 역할 → 한글 배지 라벨. */
const ROLE_LABELS: Record<string, string> = {
  user: "유저",
  lite: "라이트",
  creator: "크리에이터",
  official: "공식 빌더",
  manager: "스태프",
  admin: "관리자",
};

interface PlayerInfo {
  registered: boolean;
  uuid?: string | null;
  role?: string;
  creatorName?: string;
}

/** 지도에서 선택한 플레이어의 계정으로 초대·추방을 실행한다. */
export default function MapPlayerContextMenu({
  selection,
  onDismiss,
  actions,
  title,
}: {
  selection: MapPlayerSelection;
  onDismiss: () => void;
  actions: MapPlayerAction[];
  title?: string;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [info, setInfo] = useState<PlayerInfo | null>(null); // null=로딩 중
  const player = selection.player.account;

  useEffect(() => {
    let canceled = false;
    getPlayerPublicInfo(player).then((res) => {
      if (!canceled) setInfo(res.success && res.registered ? (res as PlayerInfo) : { registered: false });
    }).catch(() => { if (!canceled) setInfo({ registered: false }); });
    return () => { canceled = true; };
  }, [player]);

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
      if (!menuRef.current?.contains(event.target as Node)) onDismiss();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); onDismiss(); }
    };
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [onDismiss]);

  return createPortal(
    <div
      ref={menuRef}
      role="dialog"
      aria-label={`${selection.player.name} 플레이어 메뉴`}
      tabIndex={-1}
      className="fixed z-[10000] w-[240px] max-w-[calc(100vw-16px)] max-h-[calc(100dvh-16px)] bg-white border border-neutral-200 rounded-xl shadow-2xl overflow-auto outline-none"
      style={{ left: selection.clientX, top: selection.clientY }}
    >
      <div className="px-3 py-2 border-b border-neutral-100 bg-neutral-50">
        <div className="flex items-center gap-2">
          <McAvatar id={info?.registered ? info.uuid : undefined} name={player} size={26} />
          <div className="min-w-0 flex-1">
            <div className="font-bold text-sm text-neutral-900 truncate flex items-center gap-1.5">
              {selection.player.name}
              {info === null ? (
                <Loader2 size={10} className="animate-spin text-neutral-300 shrink-0" />
              ) : info.registered ? (
                <span className="text-[9px] font-bold px-1 py-px rounded bg-emerald-50 text-emerald-700 shrink-0">
                  {ROLE_LABELS[(info.role || "").toLowerCase()] || "연동됨"}
                </span>
              ) : null}
            </div>
            {title && <div className="text-[10px] text-neutral-400 truncate mt-0.5">{title}</div>}
          </div>
        </div>
      </div>
      <div className="py-1">
        {actions.map((a) => (
          <button
            key={a.label}
            onClick={() => {
              onDismiss();
              a.run(player);
            }}
            className={`w-full text-left px-3 py-2 hover:bg-neutral-50 transition-colors text-xs font-semibold ${
              a.danger ? "text-rose-600" : "text-neutral-800"
            }`}
          >
            {a.label}
          </button>
        ))}
      </div>
    </div>, document.body
  );
}
