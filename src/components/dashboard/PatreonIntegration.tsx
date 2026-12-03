"use client";

import { useState, useEffect, useRef } from "react";
import { Heart, RefreshCw, UserMinus, ShieldAlert, CheckCircle2, LogIn, Crown, Zap } from "lucide-react";
import { getPatreonStatus, unlinkPatreon } from "@/app/actions/patreon";
import { connectionStatusError } from "@/lib/actionError";

interface PatreonStatus {
  linked: boolean;
  patreonName: string | null;
  subscriptionActive: boolean;
  subscriptionUntil: string | null;
  subscriptionDaysLeft: number;
  // 라이트 구독 클럭(Patreon Lite 등급) — 프리미엄과 독립.
  liteActive: boolean;
  liteUntil: string | null;
  liteDaysLeft: number;
}

const EMPTY_STATUS: PatreonStatus = {
  linked: false,
  patreonName: null,
  subscriptionActive: false,
  subscriptionUntil: null,
  subscriptionDaysLeft: 0,
  liteActive: false,
  liteUntil: null,
  liteDaysLeft: 0,
};

const PATREON_COLOR = "#FF424D";

export default function PatreonIntegration({
  patreonLoginUrl = "/api/auth/patreon/start",
}: {
  patreonLoginUrl?: string;
}) {
  const [status, setStatus] = useState<PatreonStatus>(EMPTY_STATUS);
  const [loading, setLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState(false);
  const [message, setMessage] = useState<{ type: "success" | "error"; text: string } | null>(null);
  // 상태 조회 자체가 실패한 경우 — '미연결'로 위장하지 않고 이유를 그대로 드러낸다.
  const [statusError, setStatusError] = useState<string | null>(null);
  const requestInFlight = useRef(false);

  const fetchStatus = async () => {
    if (requestInFlight.current) return;
    requestInFlight.current = true;
    setLoading(true);
    try {
      const res = await getPatreonStatus();
      if (res.success) {
        setStatus({
          linked: res.linked || false,
          patreonName: res.patreonName || null,
          subscriptionActive: res.subscriptionActive || false,
          subscriptionUntil: res.subscriptionUntil || null,
          subscriptionDaysLeft: res.subscriptionDaysLeft || 0,
          liteActive: res.liteActive || false,
          liteUntil: res.liteUntil || null,
          liteDaysLeft: res.liteDaysLeft || 0,
        });
        setStatusError(null);
      } else {
        setStatusError(connectionStatusError(res.error));
      }
    } catch {
      setStatusError("연동 상태를 불러오지 못했습니다. 연결을 확인하고 다시 시도해주세요.");
    } finally {
      requestInFlight.current = false;
      setLoading(false);
    }
  };

  useEffect(() => {
    // Cancel the first scheduled initialization when StrictMode replays this effect.
    const initialization = setTimeout(() => {
      void fetchStatus();
      // Patreon OAuth 콜백 결과 메시지 처리(/auth 에서 ?connected=patreon 으로 복귀 시)
      const params = new URLSearchParams(window.location.search);
      if (params.get("connected") === "patreon") {
        const err = params.get("error"); // 콜백이 대시보드로 되돌린 오류(예: 이미 다른 계정에 연결됨). URLSearchParams 가 이미 디코드함.
        const sub = params.get("sub");
        if (err) {
          setMessage({ type: "error", text: err });
        } else if (sub === "pending") {
          setMessage({
            type: "error",
            text: "Patreon 계정은 연결됐지만 구독 적용에 일시적으로 실패했습니다. 잠시 후 '다시 연결'을 눌러주세요.",
          });
        } else {
          // tier=lite 는 Patreon Lite 등급(후원 금액이 프리미엄 기준 미만) → 라이트 구독 혜택만 부여됨.
          const tier = params.get("tier");
          setMessage({
            type: "success",
            text:
              sub === "1"
                ? tier === "lite"
                  ? "Patreon 후원자 인증 완료! 라이트 구독 혜택(클라우드 용량·전송 속도)이 적용되었습니다."
                  : "Patreon 후원자 인증 완료! 구독 혜택이 적용되었습니다."
                : "Patreon 계정이 연결되었습니다. (아직 활성 후원자가 아니라 구독 혜택은 없습니다. 후원 후 다시 연결하면 자동 적용됩니다.)",
          });
        }
        window.history.replaceState({}, "", window.location.pathname);
      }
    }, 0);
    return () => clearTimeout(initialization);
  }, []);

  const handleUnlink = async () => {
    if (requestInFlight.current || statusError) return;
    if (!confirm("정말로 Patreon 연동을 해제하시겠습니까? (이미 적용된 구독 기간은 유지됩니다)")) return;
    requestInFlight.current = true;
    setActionLoading(true);
    setMessage(null);
    try {
      const res = await unlinkPatreon();
      if (res.success) {
        setStatus(EMPTY_STATUS);
        setStatusError(null);
        setMessage({ type: "success", text: "Patreon 연동이 성공적으로 해제되었습니다." });
      } else {
        setMessage({ type: "error", text: res.error || "연동 해제 중 오류가 발생했습니다." });
      }
    } catch {
      setStatusError("연동 해제 결과를 확인하지 못했습니다. 현재 연동 상태를 다시 확인해주세요.");
    } finally {
      requestInFlight.current = false;
      setActionLoading(false);
    }
  };

  if (loading) {
    return (
      <div role="status" aria-busy="true" className="flex items-center justify-center p-8 bg-neutral-50 border border-neutral-100 rounded-xl">
        <RefreshCw className="animate-spin text-neutral-400 mr-2" size={20} />
        <span className="text-neutral-500 font-medium text-sm">연동 정보를 불러오는 중...</span>
      </div>
    );
  }

  return (
    <section className="border-t border-neutral-100 pt-8">
      <div className="flex flex-wrap items-start justify-between gap-4 mb-6">
        <div>
          <h2 className="text-lg font-bold flex items-center gap-2 text-neutral-900">
            <Heart size={20} style={{ color: PATREON_COLOR }} />
            Patreon 후원 연동
          </h2>
          <p className="text-xs text-neutral-500 mt-1 font-medium">
            Patreon 후원자로 인증하면 <span className="font-semibold" style={{ color: PATREON_COLOR }}>구독 혜택</span>(포트폴리오 사이트·클라우드 용량 등)이 자동으로 적용됩니다.
          </p>
        </div>
        {status.linked && (
          <button
            type="button"
            onClick={handleUnlink}
            disabled={actionLoading || !!statusError}
            className="flex min-h-[44px] shrink-0 items-center gap-1.5 px-3.5 py-2 border border-rose-200 text-rose-600 enabled:hover:bg-[#fbe4df] enabled:hover:border-[#c47b70] enabled:hover:text-[#982f2d] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#982f2d] text-xs font-semibold rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {actionLoading ? <RefreshCw size={14} className="animate-spin" /> : <UserMinus size={14} />}
            {actionLoading ? "해제 중…" : "연동 해제"}
          </button>
        )}
      </div>

      {message && (
        <div
          role={message.type === "error" ? "alert" : "status"}
          className={`p-4 rounded-xl text-sm font-medium mb-6 flex items-start gap-2.5 animate-in fade-in slide-in-from-top-1 duration-200 ${
            message.type === "success"
              ? "bg-emerald-50 text-emerald-700 border border-emerald-100"
              : "bg-rose-50 text-rose-700 border border-rose-100"
          }`}
        >
          {message.type === "success" ? <CheckCircle2 size={16} className="mt-0.5" /> : <ShieldAlert size={16} className="mt-0.5" />}
          <span>{message.text}</span>
        </div>
      )}

      {statusError ? (
        <div className="bg-amber-50 border border-amber-200 rounded-2xl p-6 flex items-start gap-3">
          <ShieldAlert size={18} className="text-amber-600 mt-0.5 shrink-0" />
          <div>
            <div className="font-bold text-amber-900 text-sm mb-1">연동 상태를 확인할 수 없습니다</div>
            <p role="alert" className="text-xs text-amber-800 font-medium leading-relaxed">{statusError}</p>
            <button type="button" onClick={() => void fetchStatus()} disabled={actionLoading} className="mt-3 inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-neutral-300 bg-white px-3 py-2 text-xs font-semibold text-neutral-700 transition-colors enabled:hover:bg-[#e8e9df] enabled:hover:border-[#858d78] enabled:hover:text-[#242622] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#46563b] disabled:opacity-50"><RefreshCw size={14} /> 상태 다시 확인</button>
          </div>
        </div>
      ) : status.linked ? (
        <div className="border rounded-2xl p-6 flex flex-col md:flex-row items-start md:items-center justify-between gap-4" style={{ backgroundColor: "#FFF5F5", borderColor: "#FFD6D9" }}>
          <div className="flex items-center gap-4">
            <div className="w-12 h-12 rounded-full flex items-center justify-center text-white" style={{ backgroundColor: PATREON_COLOR }}>
              <Heart size={22} fill="white" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <span className="font-bold text-neutral-900 text-base">{status.patreonName || "Patreon 후원자"}</span>
                <span className="px-2 py-0.5 text-white text-[10px] font-bold rounded uppercase tracking-wide" style={{ backgroundColor: PATREON_COLOR }}>
                  연동됨
                </span>
                {status.subscriptionActive && (
                  <span className="px-2 py-0.5 bg-amber-100 text-amber-800 text-[10px] font-bold rounded uppercase tracking-wide flex items-center gap-1">
                    <Crown size={11} />
                    구독 중
                  </span>
                )}
                {status.liteActive && (
                  <span className="px-2 py-0.5 bg-sky-100 text-sky-800 text-[10px] font-bold rounded uppercase tracking-wide flex items-center gap-1">
                    <Zap size={11} />
                    라이트
                  </span>
                )}
              </div>
              <p className="text-xs text-neutral-500 font-medium mt-1">
                {status.subscriptionActive
                  ? `전체 구독기간 ${status.subscriptionUntil ? `${new Date(status.subscriptionUntil).toLocaleDateString("ko-KR", { year: "numeric", month: "long", day: "numeric" })}까지` : ""} · 약 ${status.subscriptionDaysLeft}일 남음 (Patreon·구독권 합산)`
                  : status.liteActive
                    ? `라이트 구독 ${status.liteUntil ? `${new Date(status.liteUntil).toLocaleDateString("ko-KR", { year: "numeric", month: "long", day: "numeric" })}까지` : ""} · 약 ${status.liteDaysLeft}일 남음 (클라우드 용량·전송 속도)`
                    : "활성 후원자가 아니라 구독 혜택은 적용되지 않았습니다."}
              </p>
              {status.subscriptionActive && status.liteActive && (
                <p className="text-[11px] text-neutral-400 font-medium mt-0.5">
                  라이트 잔여 약 {status.liteDaysLeft}일 — 구독 만료 후 이어서 적용돼요.
                </p>
              )}
            </div>
          </div>
          <div className="text-xs text-neutral-500 font-medium md:text-right">
            후원 상태는 다시 연결할 때 갱신됩니다.
          </div>
        </div>
      ) : (
        <div className="bg-neutral-50 border border-neutral-100 rounded-2xl p-6 flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
          <div className="space-y-1">
            <span className="font-bold text-neutral-800 text-sm">Patreon 계정으로 후원 인증</span>
            <p className="text-xs text-neutral-500 font-medium">
              Patreon 로그인 한 번으로 후원자 인증이 완료되고, 활성 후원자면 구독이 자동 적용됩니다.
            </p>
          </div>
          <a
            href={patreonLoginUrl}
            className="flex min-h-[44px] items-center gap-1.5 px-4 py-2.5 border border-[#FF424D] bg-[#FF424D] text-white text-xs font-bold rounded-lg transition-colors shadow-sm whitespace-nowrap hover:bg-[#e8e9df] hover:border-[#858d78] hover:text-[#242622] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#46563b]"
          >
            <LogIn size={15} />
            Patreon으로 연결
          </a>
        </div>
      )}
    </section>
  );
}
