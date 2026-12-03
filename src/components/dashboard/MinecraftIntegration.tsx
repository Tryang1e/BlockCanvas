"use client";

import { useState, useEffect, useRef } from "react";
import { Gamepad2, RefreshCw, UserCheck, UserMinus, ShieldAlert, CheckCircle2, LogIn } from "lucide-react";
import {
  getMinecraftStatus,
  unlinkMinecraftAccount,
} from "@/app/actions/minecraft";
import { connectionStatusError } from "@/lib/actionError";

interface MinecraftStatus {
  linked: boolean;
  minecraftUuid: string | null;
  minecraftUsername: string | null;
}

function mcErrorText(code: string): string {
  switch (code) {
    case "already_linked":
      return "이 마인크래프트 계정은 이미 다른 웹 계정에 연동되어 있습니다.";
    case "oauth_not_configured":
      return "Microsoft 로그인이 아직 설정되지 않았습니다. (관리자 설정 필요)";
    case "invalid_state":
      return "보안 검증에 실패했습니다. 다시 시도해주세요.";
    case "oauth_failed":
      return "Microsoft 인증에 실패했습니다. 정품 Java 계정인지 확인 후 다시 시도해주세요.";
    case "blocked":
      return "이 마인크래프트 계정은 이용이 제한되어 연동할 수 없습니다. 문의: 운영진.";
    default:
      return "연동 중 오류가 발생했습니다.";
  }
}

export default function MinecraftIntegration({ msLoginUrl = "/api/auth/minecraft/start" }: { msLoginUrl?: string }) {
  const [status, setStatus] = useState<MinecraftStatus>({
    linked: false,
    minecraftUuid: null,
    minecraftUsername: null,
  });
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
      const res = await getMinecraftStatus();
      if (res.success) {
        setStatus({
          linked: res.linked || false,
          minecraftUuid: res.minecraftUuid || null,
          minecraftUsername: res.minecraftUsername || null,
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
      // Microsoft OAuth 콜백 결과 메시지 처리
      const params = new URLSearchParams(window.location.search);
      if (params.get("mc_linked") === "1") {
        setMessage({ type: "success", text: "마인크래프트 계정이 연동되었습니다!" });
        window.history.replaceState({}, "", window.location.pathname);
      } else if (params.get("mc_error")) {
        setMessage({ type: "error", text: mcErrorText(params.get("mc_error") as string) });
        window.history.replaceState({}, "", window.location.pathname);
      }
    }, 0);
    return () => clearTimeout(initialization);
  }, []);

  const handleUnlink = async () => {
    if (requestInFlight.current || statusError) return;
    if (!confirm("정말로 마인크래프트 계정 연동을 해제하시겠습니까?\n연동 해제 시 웹을 통한 플롯 관리 기능이 모두 비활성화됩니다.")) {
      return;
    }
    requestInFlight.current = true;
    setActionLoading(true);
    setMessage(null);
    try {
      const res = await unlinkMinecraftAccount();
      if (res.success) {
        setStatus({
          linked: false,
          minecraftUuid: null,
          minecraftUsername: null,
        });
        setStatusError(null);
        setMessage({ type: "success", text: "마인크래프트 계정이 성공적으로 연동 해제되었습니다." });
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
            <Gamepad2 size={20} className="text-neutral-700" />
            마인크래프트 인게임 계정 연동
          </h2>
          <p className="text-xs text-neutral-500 mt-1 font-medium">
            마인크래프트 서버와 계정을 연결하여 웹 대시보드에서 플롯 권한과 소유권을 원격 제어할 수 있습니다.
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
        // Linked State
        <div className="bg-emerald-50/40 border border-emerald-100/70 rounded-2xl p-6 flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <div className="w-12 h-12 rounded-full bg-emerald-500 flex items-center justify-center text-white">
              <UserCheck size={24} />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="font-bold text-neutral-900 text-base">{status.minecraftUsername}</span>
                <span className="px-2 py-0.5 bg-emerald-100 text-emerald-800 text-[10px] font-bold rounded uppercase tracking-wide">
                  연동됨
                </span>
              </div>
              <p className="text-xs text-neutral-500 font-mono mt-1 select-all">{status.minecraftUuid}</p>
            </div>
          </div>
          <div className="text-xs text-neutral-500 font-medium md:text-right">
            마인크래프트 계정이 성공적으로 연결되어 있습니다.<br />
            이제 웹 대시보드나 디스코드를 통해 플롯을 관리하실 수 있습니다.
          </div>
        </div>
      ) : (
        // Unlinked State
        <div className="space-y-4">
          {/* 1순위: Microsoft 정품 로그인 */}
          <div className="bg-neutral-50 border border-neutral-100 rounded-2xl p-6 flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
            <div className="space-y-1">
              <span className="font-bold text-neutral-800 text-sm">Microsoft 계정으로 즉시 연동 (권장)</span>
              <p className="text-xs text-neutral-500 font-medium">
                Microsoft(정품 Java) 계정으로 로그인하면 인게임 접속 없이 바로 연동됩니다.
              </p>
            </div>
            <a
              href={msLoginUrl}
              className="flex min-h-[44px] items-center gap-1.5 px-4 py-2.5 border border-black bg-black text-white text-xs font-bold rounded-lg transition-colors shadow-sm whitespace-nowrap hover:bg-[#e8e9df] hover:border-[#858d78] hover:text-[#242622] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#46563b]"
            >
              <LogIn size={15} />
              Microsoft로 로그인
            </a>
          </div>

          <p className="text-[11px] text-neutral-400 font-medium px-1">
            정품 Java(마이크로소프트) 계정으로 로그인하면 즉시 연동됩니다.
          </p>
        </div>
      )}
    </section>
  );
}
