"use client";

import { useEffect, useState } from "react";
import { Heart, ExternalLink, Crown, Link2, RefreshCw, ShieldAlert } from "lucide-react";
import { getPatreonStatus } from "@/app/actions/patreon";
import { connectionStatusError } from "@/lib/actionError";
import styles from "./DashboardOverview.module.css";

// 우리 Patreon 캠페인(후원) 페이지. 유저는 여기서 결제(구독)한다.
const PATREON_PAGE_URL = "https://www.patreon.com/cw/BlockCanvas";
const PATREON_COLOR = "#FF424D";

interface Snap {
  linked: boolean;
  patreonName: string | null;
  active: boolean;
  until: string | null;
  daysLeft: number;
}

/**
 * 대시보드 첫 화면 구독 CTA — 우리 구조(웹훅 없는 OAuth-연결)에 맞춰 순서를 강제한다:
 *   ① 미연결 → 먼저 Patreon 계정 연결(인증). 연결돼 있어야 구독 시 계정 매핑 → 역할·혜택 부여 가능.
 *   ② 연결됨·미구독 → Patreon 페이지에서 구독 → 돌아와 '반영하기'(재연결)로 후원 상태 재확인 → 혜택 적용.
 *   ③ 구독 중 → 상태(남은 일수) 표시.
 * patreonLoginUrl 은 서버에서 authHost 기준으로 만들어 주입(연결/재동기화 공용).
 */
export default function PatreonSubscribeCard({ patreonLoginUrl }: { patreonLoginUrl: string }) {
  const [snap, setSnap] = useState<Snap | null>(null);
  // 조회 실패를 '미연결'로 위장하면 ① 단계에 갇혀 구독 단계로 영영 못 넘어간다 — 이유를 그대로 띄운다.
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    // async 콜백 안에서만 setState → 마운트 시 동기 setState 회피(불필요 재렌더 없음).
    getPatreonStatus().then((r) => {
      if (r.success) {
        setSnap({
          linked: !!r.linked,
          patreonName: r.patreonName ?? null,
          active: !!r.subscriptionActive,
          until: r.subscriptionUntil ?? null,
          daysLeft: r.subscriptionDaysLeft ?? 0,
        });
      } else {
        setError(connectionStatusError(r.error));
      }
    });
  }, []);

  if (error) {
    return (
      <div className="rounded-2xl border border-amber-200 bg-amber-50 p-5 flex items-start gap-2.5">
        <ShieldAlert size={16} className="text-amber-600 mt-0.5 shrink-0" />
        <div>
          <div className="text-sm font-bold text-amber-900 mb-1">구독 상태를 확인할 수 없습니다</div>
          <p className="text-xs text-amber-800 font-medium leading-relaxed">{error}</p>
        </div>
      </div>
    );
  }

  if (!snap) {
    return (
      <div className="rounded-2xl border p-5 flex items-center gap-2" style={{ backgroundColor: "#FFF5F5", borderColor: "#FFD6D9" }}>
        <RefreshCw className="animate-spin" size={16} style={{ color: PATREON_COLOR }} />
        <span className="text-xs font-semibold text-neutral-500">구독 정보를 불러오는 중…</span>
      </div>
    );
  }

  // ③ 구독 중
  if (snap.active) {
    return (
      <div className="rounded-2xl border p-5" style={{ backgroundColor: "#FFF5F5", borderColor: "#FFD6D9" }}>
        <div className="flex items-center gap-2 mb-1.5">
          <Crown size={16} style={{ color: PATREON_COLOR }} />
          <span className="text-sm font-bold text-neutral-900">Patreon 구독 중</span>
          <span className={styles.patreonBadge}>
            활성
          </span>
        </div>
        <p className="text-xs text-neutral-500 font-medium">
          전체 구독기간{" "}
          {snap.until && (
            <>
              <strong className="text-neutral-700">{new Date(snap.until).toLocaleDateString("ko-KR", { year: "numeric", month: "long", day: "numeric" })}</strong>까지{" "}
            </>
          )}
          · 약 <strong className="text-neutral-700">{snap.daysLeft}일</strong> 남음
          <span className="text-neutral-400"> (Patreon·구독권 합산)</span>
        </p>
        <a
          href={PATREON_PAGE_URL}
          target="_blank"
          rel="noopener noreferrer"
          className={styles.cardLink}
        >
          Patreon에서 관리 <ExternalLink size={14} aria-hidden="true" />
        </a>
      </div>
    );
  }

  // ① 미연결 — 먼저 연결(인증)
  if (!snap.linked) {
    return (
      <div className="rounded-2xl border p-5" style={{ backgroundColor: "#FFF5F5", borderColor: "#FFD6D9" }}>
        <div className="flex items-center gap-2 mb-1.5">
          <Heart size={16} style={{ color: PATREON_COLOR }} />
          <span className="text-sm font-bold text-neutral-900">Patreon 후원으로 구독하기</span>
        </div>
        <p className="text-xs text-neutral-500 font-medium leading-relaxed mb-4">
          구독하려면 <strong className="text-neutral-700">먼저 Patreon 계정을 연결</strong>하세요. 연결돼 있어야 구독할 때 역할·혜택이 자동 부여됩니다.
        </p>
        <a
          href={patreonLoginUrl}
          className={styles.patreonPrimary}
        >
          <Link2 size={14} />
          Patreon 계정 연결
        </a>
        <p className="text-[10px] text-neutral-400 mt-2 text-center">1단계 — 연결 후 구독 버튼이 열립니다.</p>
      </div>
    );
  }

  // ② 연결됨·미구독 — Patreon 에서 구독 후 반영
  return (
    <div className="rounded-2xl border p-5" style={{ backgroundColor: "#FFF5F5", borderColor: "#FFD6D9" }}>
      <div className="flex items-center gap-2 mb-1.5 flex-wrap">
        <Heart size={16} style={{ color: PATREON_COLOR }} fill={PATREON_COLOR} />
        <span className="text-sm font-bold text-neutral-900">{snap.patreonName || "Patreon"} 연결됨</span>
        <span className={styles.patreonBadge}>
          연결됨
        </span>
      </div>
      <p className="text-xs text-neutral-500 font-medium leading-relaxed mb-4">
        이제 Patreon에서 구독한 뒤 <strong className="text-neutral-700">‘구독 반영’</strong>을 누르면 혜택이 적용됩니다.
      </p>
      <a
        href={PATREON_PAGE_URL}
        target="_blank"
        rel="noopener noreferrer"
        className={styles.patreonPrimary}
      >
        <ExternalLink size={14} />
        Patreon에서 구독하기
      </a>
      <a
        href={patreonLoginUrl}
        className={styles.patreonSecondary}
      >
        <RefreshCw size={13} />
        구독했어요 · 반영하기
      </a>
      <p className="text-[10px] text-neutral-400 mt-2 text-center">2단계 — 구독은 새 창에서, 결제 후 ‘반영하기’로 확인하세요.</p>
    </div>
  );
}
