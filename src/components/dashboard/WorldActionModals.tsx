"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import { Archive, PowerOff, Trash2, Download, Loader2, CheckCircle2, ShieldAlert, ShieldCheck, AlertTriangle, Compass, Copy, X } from "lucide-react";
import { formatBytes } from "@/lib/worldQuota";
import { etaRangeText, DOWNLOAD_ETA_BPS } from "@/lib/transferEta";
import {WORLD_DOWNLOAD_VERSIONS, type WorldDownloadVersion} from "@/lib/worldDownloadVersions";
import {expandedWorldHeight,formatWorldHeight,parseWorldHeight,type WorldHeight} from "@/lib/worldHeight";
import WorldActionDialog from "./WorldActionDialog";
import { acknowledgeWorldDownloadResume, createWorldDownloadRequestId, readWorldDownloadResume, worldDownloadResumeQuery, worldDownloadResumeStorageKey, writeWorldDownloadResume, type WorldDownloadResume } from "@/lib/worldDownloadResume";

export type ConfirmType = "backup" | "deactivate" | "delete";

export function DuplicateWorldModal({
  open, worldName, busy, error, onConfirm, onClose,
}: {
  open: boolean;
  worldName: string;
  busy: boolean;
  error?: string | null;
  onConfirm: (name: string) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(() => `${worldName.slice(0, 29)} 복제`);
  if (!open) return null;
  const valid = name.trim().length >= 2 && name.trim().length <= 32 && /^[\w가-힣 -]+$/.test(name.trim()) && name.trim() !== worldName;
  return (
    <WorldActionDialog title="월드 복제" onClose={onClose} busy={busy}>
      <div data-world-panel className="w-full rounded-2xl bg-white">
        <div className="p-5">
          <div className="flex items-center gap-3">
            <span data-world-accent="soft" className="flex h-10 w-10 items-center justify-center rounded-lg"><Copy size={18} /></span>
            <div>
              <h2 id="duplicate-world-title" className="text-base font-bold text-neutral-900">월드 복제</h2>
              <p className="text-xs text-neutral-400">{worldName}</p>
            </div>
          </div>
          <p className="mt-3 text-sm leading-relaxed text-neutral-600">선택한 월드의 독립 사본을 만듭니다. 보관된 월드는 마지막 백업을 사용합니다. 새 월드의 용량과 보유 개수가 한도에 포함되며, 초대 멤버와 탐방 공유 설정은 복사되지 않습니다.</p>
          <label htmlFor="duplicate-world-name" className="mt-4 block text-xs font-bold text-neutral-600">새 월드 이름</label>
          <input id="duplicate-world-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={32} disabled={busy} data-dialog-autofocus data-world-input
            onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229) { e.preventDefault(); if (valid && !busy) onConfirm(name.trim()); } }}
            className="mt-1 w-full rounded-lg border border-neutral-200 px-3 py-2 text-sm focus:border-neutral-600 focus:outline-none disabled:bg-neutral-50" />
          <p className="mt-1 text-[11px] text-neutral-400">2~32자. 같은 이름의 월드가 있으면 다른 이름을 입력해 주세요.</p>
          {error && <p role="alert" className="mt-2 text-xs text-red-600">{error}</p>}
        </div>
        <div className="flex justify-end gap-2 border-t border-neutral-100 px-5 py-4">
          <button type="button" onClick={onClose} disabled={busy} className="rounded-lg px-3 py-2 text-sm font-bold text-neutral-500 hover:bg-neutral-100 disabled:opacity-40">취소</button>
          <button type="button" onClick={() => { if (!busy && valid) onConfirm(name.trim()); }} disabled={busy || !valid} data-world-action="primary" className="flex items-center gap-1.5 rounded-lg px-4 py-2 text-sm font-bold disabled:opacity-50">
            {busy ? <Loader2 size={15} className="animate-spin" /> : <Copy size={15} />} {busy ? "복제 중..." : "복제하기"}
          </button>
        </div>
      </div>
    </WorldActionDialog>
  );
}
export type DownloadBackup = {
  ts: number;
  bytes: number;
  kind?: "current" | "converted" | "legacy-original" | "conversion-recovery";
  format?: string;
  sha256?: string;
  targetVersion?: string;
  sourceDataVersion?: number;
  warnings?: string[];
};

const CONFIRM_CONTENT: Record<ConfirmType, { title: string; body: string; confirm: string; danger: boolean }> = {
  backup: {
    title: "월드 백업",
    body: "이 월드를 지금 백업하시겠습니까? 현재 상태의 백업본(.zip)이 새로 생성됩니다.",
    confirm: "백업",
    danger: false,
  },
  deactivate: {
    title: "월드 비활성화",
    body: "비활성화하면 월드가 서버에서 내려가(unload) 아카이브로 이동합니다. 아카이브 보관 90일이 지나면 자동으로 영구 삭제되며, 그 전에는 언제든 다시 활성화할 수 있습니다. (비활성화 시 백업본이 함께 생성됩니다.)",
    confirm: "비활성화",
    danger: false,
  },
  delete: {
    title: "월드 삭제",
    body: "서버의 월드와 백업본(.zip)이 모두 즉시 영구 삭제되며, 되돌릴 수 없습니다. 삭제 전에 '다운로드'로 사본을 남겨두는 것을 권장합니다. 당장 쓰지 않을 뿐이라면 삭제 대신 비활성화(90일 보관, 언제든 복구)를 사용하세요.",
    confirm: "영구 삭제",
    danger: true,
  },
};

/** 백업/비활성화/삭제 공용 확인 모달. 실제 동작은 부모(onConfirm)가 수행하고 busy 로 진행 표시. */
export function ConfirmModal({
  type,
  worldName,
  busy,
  error,
  onConfirm,
  onClose,
}: {
  type: ConfirmType | null;
  worldName: string;
  busy: boolean;
  error?: string | null;
  onConfirm: () => void;
  onClose: () => void;
}) {
  // 삭제 안전장치 — 월드 이름을 똑같이 입력해야 확인 버튼이 열린다(원클릭 영구 삭제 방지).
  const [nameCheck, setNameCheck] = useState("");
  useEffect(() => {
    // 모달 종류가 바뀔 때 입력 초기화(렌더 직후 한 틱 뒤 — 연쇄 동기 렌더 방지)
    const t = setTimeout(() => setNameCheck(""), 0);
    return () => clearTimeout(t);
  }, [type, worldName]);

  if (!type) return null;
  const c = CONFIRM_CONTENT[type];
  const deleteLocked = type === "delete" && nameCheck.trim() !== worldName;
  return (
    <WorldActionDialog title={c.title} onClose={onClose} busy={busy}>
      <div data-world-panel className="w-full bg-white rounded-2xl overflow-hidden">
        <div className="px-5 pt-5 pb-4">
          <div className="flex items-start gap-3">
            <div data-world-accent={c.danger ? undefined : "soft"} className={`w-10 h-10 rounded-lg flex items-center justify-center shrink-0 ${c.danger ? "bg-rose-50 text-rose-600" : ""}`}>
              {type === "backup" ? <Archive size={18} /> : type === "deactivate" ? <PowerOff size={18} /> : <Trash2 size={18} />}
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-bold text-neutral-900">{c.title}</h2>
              <p className="text-xs text-neutral-400 mt-0.5 truncate">{worldName}</p>
            </div>
          </div>
          <p className="text-sm text-neutral-600 mt-3 leading-relaxed">{c.body}</p>
          {type === "delete" && (
            <div className="mt-3">
              <label className="block text-[11px] font-bold text-neutral-500 mb-1">
                확인을 위해 월드 이름을 똑같이 입력하세요: <b className="text-neutral-900 select-all">{worldName}</b>
              </label>
              <input
                value={nameCheck}
                onChange={(e) => setNameCheck(e.target.value)}
                disabled={busy}
                placeholder={worldName}
                data-dialog-autofocus
                aria-label="삭제할 월드 이름 확인"
                className="w-full px-3 py-2 rounded-lg border border-neutral-200 text-sm focus:outline-none focus:border-rose-400 disabled:bg-neutral-50"
              />
            </div>
          )}
          {error && <p role="alert" className="mt-3 text-sm text-red-700">{error}</p>}
        </div>
        <div className="px-5 py-4 border-t border-neutral-100 flex justify-end gap-2">
          <button onClick={() => !busy && onClose()} disabled={busy} className="px-3 py-2 rounded-lg text-sm font-bold text-neutral-500 hover:bg-neutral-100 disabled:opacity-40">
            취소
          </button>
          <button
            onClick={() => { if (!busy && !deleteLocked) onConfirm(); }}
            disabled={busy || deleteLocked}
            title={deleteLocked ? "월드 이름을 정확히 입력해야 삭제할 수 있습니다." : undefined}
            data-world-action={c.danger ? undefined : "primary"}
            className={`flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-bold text-white disabled:opacity-50 ${c.danger ? "bg-rose-600 hover:bg-rose-700" : "bg-black hover:bg-neutral-800"}`}
          >
            {busy && <Loader2 size={15} className="animate-spin" />}
            {c.confirm}
          </button>
        </div>
      </div>
    </WorldActionDialog>
  );
}

export type DownloadPhase = "list" | "checking-height" | "height" | "review" | "preparing" | "ready" | "done" | "error";
export type DownloadModalState = { worldId: string; worldName: string; phase: DownloadPhase; error: string | null; resume?: WorldDownloadResume | null; persistenceError?: string | null; resumeRetryable?: boolean };
class DownloadCheckError extends Error {
  constructor(message: string, readonly retryable: boolean) { super(message); }
}

/** Keep this component mounted with a stable worldId/key while open=false to continue preparing. */
export function DownloadModal({
  open,
  worldId,
  worldName,
  active,
  backups,
  worldSizeBytes,
  speedMultiplier = 1,
  onClose,
  onRefresh,
  onStateChange,
  resumeScope,
  initialResume,
}: {
  open: boolean;
  worldId: string;
  worldName: string;
  active: boolean;
  backups: DownloadBackup[];
  worldSizeBytes?: number;
  speedMultiplier?: number; // 등급 배수(creator 이상 2) — ETA 표시에 반영
  onClose: () => void;
  onRefresh?: () => void;
  onStateChange?: (state: DownloadModalState) => void;
  resumeScope?: string;
  initialResume?: WorldDownloadResume | null;
}) {
  const [restored] = useState(() => {
    const record = resumeScope && initialResume ? readWorldDownloadResume(writeWorldDownloadResume(initialResume), resumeScope) : null;
    return record?.worldId === worldId ? record : null;
  });
  const [phase, setPhase] = useState<DownloadPhase>(restored ? "preparing" : "list");
  const [resumeRecord, setResumeRecord] = useState<WorldDownloadResume | null>(restored);
  const resumeRef = useRef<WorldDownloadResume | null>(restored);
  const [persistenceError, setPersistenceError] = useState<string | null>(null);
  const [resumeRetryable, setResumeRetryable] = useState(false);
  const [reviewTs,setReviewTs]=useState<number|null>(null);
  const [heightCheck,setHeightCheck]=useState<{height:WorldHeight;label:string;convertBackup:boolean}|null>(null);
  const confirmedDownload=useRef<(()=>void)|null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preparingVersion, setPreparingVersion] = useState<string | null>(restored?.targetVersion ?? null);
  const [downloadVersion, setDownloadVersion] = useState<WorldDownloadVersion>(() => WORLD_DOWNLOAD_VERSIONS.find(version => version !== "26.3") ?? "26.3");
  const operation = useRef(0);
  const requestInFlight = useRef(false);
  const visible = useRef(open);
  const callbacks = useRef({ onClose, onRefresh, onStateChange });
  useEffect(() => () => {operation.current++;}, []);
  const [recoveringConversion, setRecoveringConversion] = useState(false);
  const [conversionWarnings, setConversionWarnings] = useState<string[]>([]);
  const persistResume = useCallback((record: WorldDownloadResume | null) => {
    resumeRef.current = record;
    setResumeRecord(record);
    if (!resumeScope) return;
    try {
      const key = worldDownloadResumeStorageKey(resumeScope);
      if (record) sessionStorage.setItem(key, writeWorldDownloadResume(record));
      else sessionStorage.removeItem(key);
      setPersistenceError(null);
    } catch {
      setPersistenceError("이 브라우저에 작업 정보를 보관하지 못했습니다. 이 페이지를 유지하면 작업을 계속 확인할 수 있습니다.");
    }
  }, [resumeScope]);

  useEffect(() => {
    visible.current = open;
  }, [open]);
  useEffect(() => { callbacks.current = { onClose, onRefresh, onStateChange }; }, [onClose, onRefresh, onStateChange]);
  useEffect(() => { callbacks.current.onStateChange?.({ worldId, worldName, phase, error, resume: resumeRecord, persistenceError, resumeRetryable }); }, [worldId, worldName, phase, error, resumeRecord, persistenceError, resumeRetryable]);

  useEffect(() => {
    if (open && phase === "done" && conversionWarnings.length === 0) {
      const t = setTimeout(() => callbacks.current.onClose(), 2200);
      return () => clearTimeout(t);
    }
  }, [open, phase, conversionWarnings.length]);
  const dismiss = () => { visible.current = false; callbacks.current.onClose(); };

  // 브라우저 네이티브 다운로드 — 라우트가 Content-Length 와 함께 스트리밍하므로
  // 메모리 blob 버퍼링(최대 2GB) 없이 브라우저 다운로드 표시줄에서 진행률이 보인다.
  const nativeDownload = useCallback((ts: number) => {
    const a = document.createElement("a");
    a.href = `/api/world/${worldId}/download?ts=${ts}`;
    a.download = "";
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
    persistResume(null);
  }, [worldId, persistResume]);

  const start = (ts: number) => {
    setError(null);
    setConversionWarnings([]);
    setReviewTs(ts);
    nativeDownload(ts);
    setPhase("done");
  };

  const pollConversion = useCallback(async (record: WorldDownloadResume, currentOperation: number, recovering: boolean) => {
    const deadline = (record.jobCreatedAt ?? record.startedAt) + 66 * 60_000;
    let failures = 0;
    let currentRecord = record;
    for (;;) {
      if (operation.current !== currentOperation) return;
      let response: Response | null = null;
      let payload: { error?: string; code?: string; job?: Record<string, unknown> } | null = null;
      try {
        response = await fetch("/api/world/" + worldId + "/export?" + worldDownloadResumeQuery(currentRecord),
          { cache: "no-store", signal: AbortSignal.timeout(15000) });
        payload = await response.json().catch(() => null);
      } catch { /* A lost connection does not mean the server job stopped. */ }
      if (operation.current !== currentOperation) return;
      if (!response || response.status >= 500 || response.status === 429 || response.status === 404 && payload?.code === "request_unconfirmed") {
        setRecoveringConversion(true);
        if (++failures >= 10) throw new DownloadCheckError("기존 다운로드 요청을 확인하지 못했습니다. 서버 작업은 계속될 수 있습니다. '기존 작업 다시 확인'으로 같은 요청을 조회해 주세요.", true);
        await new Promise(resolve => setTimeout(resolve, 3000));
        continue;
      }
      failures = 0;
      if (!response.ok) {
        const message = response.status === 401 ? "로그인이 만료되었습니다. 같은 계정으로 다시 로그인한 뒤 기존 작업을 확인해 주세요."
          : response.status === 403 ? "이 월드를 다운로드할 권한이 없습니다. 권한을 다시 받은 뒤 월드 목록에서 확인해 주세요."
          : payload?.error || "다운로드 작업 확인 실패 (HTTP " + response.status + ")";
        throw new DownloadCheckError(message, response.status === 401);
      }
      const acknowledged = acknowledgeWorldDownloadResume(currentRecord, payload?.job);
      if (!acknowledged) throw new DownloadCheckError("저장된 요청과 서버 작업의 대상 또는 설정이 다릅니다. 새 변환을 시작하지 않았습니다.", false);
      if (!currentRecord.jobId) {
        currentRecord = acknowledged;
        persistResume({ ...currentRecord, phase: "preparing" });
      }
      const job = payload!.job!;
      if (job.status === "error") throw new DownloadCheckError(typeof job.error === "string" ? job.error : "월드 변환에 실패했습니다. 백업 목록에서 보관된 파일을 확인해 주세요.", false);
      if (job.status === "done") {
        const result = job.result as { backup?: DownloadBackup; warnings?: unknown[] } | undefined;
        const backup = result?.backup;
        if (!backup || !Number.isSafeInteger(backup.ts) || backup.ts <= 0 || !Number.isFinite(backup.bytes) || backup.bytes < 0
          || backup.targetVersion !== undefined && backup.targetVersion !== currentRecord.targetVersion) {
          throw new DownloadCheckError("완료된 파일 정보를 확인하지 못했습니다. 기존 작업을 다시 확인해 주세요.", true);
        }
        const warnings = (result?.warnings ?? backup.warnings ?? []).filter((warning): warning is string => typeof warning === "string");
        const visibleWarnings = warnings.filter(warning => warning.includes("변환 경고:") || warning.startsWith("minecraft:"));
        callbacks.current.onRefresh?.();
        setConversionWarnings(visibleWarnings);
        setReviewTs(backup.ts);
        setRecoveringConversion(false);
        setResumeRetryable(false);
        if (visibleWarnings.length) {
          persistResume({ ...currentRecord, phase: "review" });
          setPhase("review");
        } else if (!recovering && visible.current) {
          nativeDownload(backup.ts);
          setPhase("done");
        } else {
          persistResume({ ...currentRecord, phase: "ready" });
          setPhase("ready");
        }
        return;
      }
      if (job.status !== "queued" && job.status !== "running") throw new DownloadCheckError("서버가 알 수 없는 작업 상태를 반환했습니다. 기존 작업을 다시 확인해 주세요.", true);
      setRecoveringConversion(false);
      if (Date.now() >= deadline) throw new DownloadCheckError("준비 시간이 길어지고 있습니다. 새 변환을 만들지 않고 기존 작업 상태를 다시 확인할 수 있습니다.", true);
      await new Promise(resolve => setTimeout(resolve, 3000));
    }
  }, [worldId, persistResume, nativeDownload]);

  const reportConversionError = useCallback((caught: unknown, currentOperation: number) => {
    if (operation.current !== currentOperation) return;
    setRecoveringConversion(false);
    setError(caught instanceof Error ? caught.message : "기존 다운로드 작업을 확인하지 못했습니다.");
    setResumeRetryable(!!resumeRef.current && (caught instanceof DownloadCheckError ? caught.retryable : true));
    if (resumeRef.current) persistResume({ ...resumeRef.current, phase: "error" });
    setPhase("error");
  }, [persistResume]);

  const resumeConversion = useCallback(async (record: WorldDownloadResume) => {
    if (requestInFlight.current) return;
    requestInFlight.current = true;
    const currentOperation = ++operation.current;
    setError(null);
    setResumeRetryable(false);
    setPreparingVersion(record.targetVersion);
    setRecoveringConversion(true);
    setPhase("preparing");
    persistResume({ ...record, phase: "preparing" });
    try { await pollConversion(record, currentOperation, true); }
    catch (caught) { reportConversionError(caught, currentOperation); }
    finally { if (operation.current === currentOperation) requestInFlight.current = false; }
  }, [persistResume, pollConversion, reportConversionError]);

  useEffect(() => {
    if (!restored) return;
    const timer = setTimeout(() => { void resumeConversion(restored); }, 0);
    return () => clearTimeout(timer);
  }, [restored, resumeConversion]);

  const startConverted = async (targetVersion: WorldDownloadVersion, expectedHeight: WorldHeight, sourceTs?: number) => {
    if (requestInFlight.current) return;
    requestInFlight.current = true;
    const currentOperation = ++operation.current;
    setError(null);
    setConversionWarnings([]);
    setResumeRetryable(false);
    setRecoveringConversion(false);
    setPreparingVersion(targetVersion);
    setPhase("preparing");
    let record: WorldDownloadResume;
    try {
      record = {
        schema: 1, scope: resumeScope ?? "volatile", requestId: createWorldDownloadRequestId(), jobId: null, worldId, worldName,
        startedAt: Date.now(), targetVersion, expectedHeight, ...(sourceTs !== undefined ? { sourceTs } : {}), phase: "preparing",
      };
      // Persist before POST: a lost acknowledgement is recovered by GET(actor + requestId), never another POST.
      persistResume(record);
      let response: Response | null = null;
      let payload: { error?: string; job?: unknown } | null = null;
      try {
        response = await fetch("/api/world/" + worldId + "/export", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ targetVersion, expectedHeight, ...(sourceTs !== undefined ? { sourceTs } : {}), requestId: record.requestId, requestedAt: record.startedAt }),
          signal: AbortSignal.timeout(20000) });
        payload = await response.json().catch(() => null);
      } catch { /* The request may already be running. Reconcile using its original identifier. */ }
      if (operation.current !== currentOperation) return;
      if (response && response.status >= 400 && response.status < 500) {
        persistResume(null);
        throw new DownloadCheckError(payload?.error || "변환 요청 실패 (HTTP " + response.status + ")", false);
      }
      if (response?.ok && payload?.job) {
        const acknowledged = acknowledgeWorldDownloadResume(record, payload.job);
        if (!acknowledged) throw new DownloadCheckError("서버가 반환한 다운로드 작업 정보를 확인하지 못했습니다. 기존 요청만 다시 확인할 수 있습니다.", true);
        record = acknowledged;
        persistResume(record);
      } else setRecoveringConversion(true);
      await pollConversion(record, currentOperation, false);
    } catch (caught) { reportConversionError(caught, currentOperation); }
    finally { if (operation.current === currentOperation) requestInFlight.current = false; }
  };
  const checkHeight=async(request:{targetVersion?:WorldDownloadVersion;ts?:number})=>{
    if (requestInFlight.current) return;
    requestInFlight.current = true;
    setError(null);setPhase("checking-height");const current=++operation.current;
    try {
      const response=await fetch(`/api/world/${worldId}/height${request.ts?`?backupTs=${request.ts}`:""}`,{cache:"no-store",signal:AbortSignal.timeout(90000)});
      const result=await response.json();if(operation.current!==current)return;
      const height=parseWorldHeight(result.height);if(!response.ok||!result.success||!height)throw new Error(result.error||"월드 높이를 확인하지 못했습니다.");
      const convertBackup=!!request.ts&&(!!request.targetVersion || (expandedWorldHeight(height)&&!result.standaloneReady));
      const target=request.targetVersion??"26.3";
      setHeightCheck({height,label:request.ts&&!convertBackup?"선택한 백업 원본":`Java ${target}`,convertBackup});
      confirmedDownload.current=()=>{if(request.ts&&!convertBackup)void start(request.ts);else void startConverted(target,height,request.ts);};
      setPhase("height");
    }catch(e){if(operation.current!==current)return;setError(e instanceof Error?e.message:"높이 확인 실패");setPhase("error");}
    finally { if (operation.current === current) requestInFlight.current = false; }
  };

  const fmtTs = (ts: number) =>
    new Date(ts).toLocaleString("ko-KR", { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

  if (!open) return null;
  return (
    <WorldActionDialog title="월드 다운로드" onClose={dismiss}>
      <style>{`@keyframes bcdlbar{0%{transform:translateX(-120%)}100%{transform:translateX(320%)}}@keyframes bcdlpop{0%{transform:scale(.4);opacity:0}60%{transform:scale(1.15)}100%{transform:scale(1);opacity:1}}`}</style>
      <div data-world-panel className="w-full max-w-sm bg-white rounded-2xl overflow-hidden" onClick={(e) => e.stopPropagation()}>
        {persistenceError && <p role="alert" className="m-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">{persistenceError}</p>}
        {phase === "list" && (
          <>
            <div className="flex items-center justify-between px-5 py-4 border-b border-neutral-100">
              <div className="flex items-center gap-2.5 min-w-0">
                <div data-world-accent="soft" className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0">
                  <Download size={17} />
                </div>
                <div className="min-w-0">
                  <h2 className="text-sm font-bold text-neutral-900">월드 다운로드</h2>
                  <p className="text-[11px] text-neutral-400 truncate">{worldName}</p>
                </div>
              </div>
              <button type="button" onClick={dismiss} className="text-neutral-400 hover:text-neutral-700" aria-label="월드 다운로드 창 닫기">
                <X size={18} />
              </button>
            </div>
            <div className="p-4 space-y-3">
              {(active || backups.length > 0) && (
                <div className="space-y-2">
                  <button
                    onClick={() => checkHeight(active ? {targetVersion:"26.3"} : {ts:backups[0].ts})}
                    data-world-action="primary"
                    className="w-full flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-lg text-sm font-bold"
                  >
                    <Download size={15} /> {active ? "현재 월드 다운로드" : "최근 백업 다운로드"}
                  </button>
                  <p className="text-xs text-neutral-500">{active ? "현재 월드의 건축물을 Java 26.3 파일로 준비합니다." : "가장 최근 백업에 저장된 건축물을 다운로드합니다."}</p>
                  {resumeScope && !persistenceError && <p className="text-xs leading-relaxed text-neutral-500">이 탭에서 새로고침하거나 다른 페이지에 다녀와도 진행 상태를 다시 확인할 수 있습니다.</p>}
                  <details className="rounded-lg border border-neutral-200 p-3">
                    <summary className="cursor-pointer text-sm font-semibold text-neutral-600">다른 Minecraft 버전으로 받기</summary>
                    <div className="mt-3 space-y-2">
                  <label className="block text-xs font-semibold text-neutral-600" htmlFor="world-download-version">받을 버전</label>
                  <select id="world-download-version" value={downloadVersion}
                    onChange={event=>setDownloadVersion(event.target.value as WorldDownloadVersion)}
                    data-world-input className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm">
                    {WORLD_DOWNLOAD_VERSIONS.filter(version => version !== "26.3").map(version=><option key={version} value={version}>Java {version} 호환본</option>)}
                  </select>
                  <button
                    onClick={() => checkHeight({targetVersion:downloadVersion,...(!active && backups[0] ? { ts:backups[0].ts } : {})})}
                    className="w-full flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 text-sm font-bold"
                  >
                    <Download size={15} /> {downloadVersion} 버전으로 다운로드
                  </button>
                  <p className="text-[10px] leading-relaxed text-amber-700 px-1">
                    변환은 원본을 건드리지 않습니다. 새 블록·아이템·바이옴은 대체되거나 빠질 수 있고, 엔티티와 구조물 데이터는 일부 손실될 수 있습니다.
                  </p>
                    </div>
                  </details>
                  {(() => {
                    const est = worldSizeBytes ?? backups[0]?.bytes ?? 0;
                    return est > 0 ? (
                      <p className="text-[11px] text-neutral-400 text-center mt-1.5">
                        예상 다운로드 시간 {etaRangeText(est, DOWNLOAD_ETA_BPS, speedMultiplier)}
                        {speedMultiplier > 1 ? " (혼잡 시 크리에이터 2배 지분)" : ""}
                      </p>
                    ) : null;
                  })()}
                </div>
              )}
              <div>
                {/* 하우스 모노 텔레메트리 라벨 */}
                <div className="flex items-center gap-1.5 text-[10px] font-mono font-bold tracking-widest uppercase text-neutral-400 mb-1.5 select-none">
                  <span data-world-accent="fill" className="w-1 h-1 rounded-full" aria-hidden /> 백업 목록
                  <span className="text-neutral-300 normal-case tracking-normal">(일반·변환·복구·삽입 원본 합계 최대 <span className="bc-stat-num">5</span>개)</span>
                </div>
                {backups.length === 0 ? (
                  <p className="text-xs text-neutral-400 py-3 text-center">
                    {active ? "아직 백업이 없습니다. 위 버튼으로 새로 만드세요." : "다운로드할 백업이 없습니다."}
                  </p>
                ) : (
                  <div className="space-y-1">
                    {backups.map((b, i) => (
                      <button
                        key={b.ts}
                        onClick={() => checkHeight({ts:b.ts})}
                        data-world-backup
                        className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg border border-neutral-200 text-left transition-colors"
                      >
                        <span className="min-w-0">
                          <span className="block text-xs font-semibold text-neutral-800 truncate">
                            {fmtTs(b.ts)} {i === 0 && <span className="text-[10px] text-emerald-600 font-bold">최신</span>}
                          </span>
                          <span className="block text-[11px] text-neutral-400">
                            {b.kind === "converted"
                              ? `Java ${b.targetVersion ?? "구버전"} 변환본`
                              : b.kind === "legacy-original"
                                ? "삽입 당시 구버전본(개인 데이터 제외)"
                                : b.kind === "conversion-recovery"
                                  ? "변환 실패 안전 복구본"
                                  : "현재 서버 버전"}
                            {" · "}<span className="bc-stat-num">{formatBytes(b.bytes)}</span> · 예상 {etaRangeText(b.bytes, DOWNLOAD_ETA_BPS, speedMultiplier)}
                          </span>
                        </span>
                        <Download size={14} className="text-neutral-400 shrink-0" />
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </>
        )}

        {phase === "checking-height" && <div className="px-6 py-8 text-center space-y-3">
          <Loader2 size={28} className="mx-auto animate-spin text-neutral-600"/>
          <p className="text-sm font-bold">월드의 실제 높이 설정을 확인하고 있습니다.</p>
          <button type="button" onClick={dismiss} className="text-xs text-neutral-500">닫고 다른 작업하기</button>
        </div>}
        {phase === "height" && heightCheck && <div className="px-6 py-6 space-y-4">
          <h2 className="text-sm font-bold">다운로드 전 높이 확인</h2>
          <div className="rounded-xl border border-neutral-200 p-3 text-sm space-y-1">
            <p>확장 높이: <strong>{expandedWorldHeight(heightCheck.height)?"On":"Off"}</strong></p>
            <p>{formatWorldHeight(heightCheck.height)}</p><p className="text-xs text-neutral-500">다운로드: {heightCheck.label}</p>
          </div>
          {expandedWorldHeight(heightCheck.height)&&<p className="text-xs leading-relaxed text-amber-800">높이를 유지하는 데이터팩이 포함됩니다. 압축을 풀 때 datapacks 폴더를 유지해야 하며, 데이터팩을 끄면 범위 밖 건축물이 손실될 수 있습니다.</p>}
          {heightCheck.convertBackup&&<p className="text-xs text-amber-800">선택한 백업 시점의 높이·건축물을 기준으로 표시된 버전의 파일을 준비합니다. 현재 월드로 대체하지 않습니다.</p>}
          <p className="text-xs leading-relaxed text-neutral-500">변환 시 블록 보존과 엔티티 UUID·좌표를 검사합니다. 대상 버전에 없는 블록·엔티티는 해당 버전에서 지원되지 않으므로 변환 경고를 확인해 주세요.</p>
          <div className="flex justify-end gap-3 text-sm"><button type="button" onClick={()=>setPhase("list")} className="text-neutral-500">돌아가기</button>
            <button type="button" onClick={()=>{const confirmed=confirmedDownload.current;confirmedDownload.current=null;confirmed?.();}} data-world-action="primary" className="rounded-lg px-4 py-2 font-bold">높이 확인 후 다운로드</button></div>
        </div>}

        {phase === "preparing" && (
          <div className="px-6 py-8 flex flex-col items-center text-center">
            <div data-world-accent="soft" className="w-14 h-14 rounded-lg flex items-center justify-center mb-4">
              <Archive size={26} className="animate-bounce" />
            </div>
            <p className="text-sm font-bold text-neutral-900">
              {recoveringConversion ? "서버에서 완료된 변환본 확인 중..." : preparingVersion ? `${preparingVersion} 호환본 변환 중...` : "백업 생성 중..."}
            </p>
            <p className="text-xs text-neutral-500 mt-1">
              {recoveringConversion
                ? "기존 다운로드 작업의 진행 상태를 확인하고 있습니다."
                : "월드 크기에 따라 수 분이 걸립니다. 이 창을 닫아도 준비 작업은 계속됩니다."}
            </p>
            <div className="mt-4 w-full h-1.5 rounded-full bg-neutral-200 overflow-hidden">
              <div data-world-accent="fill" className="h-full w-1/3 rounded-full" style={{ animation: "bcdlbar 1.1s ease-in-out infinite" }} />
            </div>
            <button type="button" onClick={dismiss} className="mt-5 rounded-lg border border-neutral-300 px-4 py-2 text-sm font-semibold hover:bg-neutral-50">닫고 다른 작업하기</button>
            <p className="mt-2 text-xs text-neutral-500">대시보드의 다운로드 작업 표시에서 다시 열 수 있습니다.</p>
            {resumeScope && !persistenceError && <p className="mt-2 text-xs leading-relaxed text-neutral-500">이 탭에서 새로고침하거나 다른 페이지에 다녀와도 진행 상태를 다시 확인할 수 있습니다.</p>}
          </div>
        )}

        {phase === "ready" && <div className="px-6 py-7 space-y-4">
          <CheckCircle2 size={32} className="text-emerald-600" aria-hidden="true" />
          <h2 className="text-base font-bold">다운로드 준비가 끝났습니다.</h2>
          <p className="text-sm text-neutral-600">{worldName} · 준비된 파일을 아래 버튼으로 받으세요.</p>
          <div className="flex justify-end gap-2"><button type="button" onClick={dismiss} className="rounded-lg px-3 py-2 text-sm">나중에 받기</button>
            <button type="button" onClick={() => { if (reviewTs !== null) start(reviewTs); }} data-world-action="primary" className="rounded-lg px-4 py-2 text-sm font-bold">파일 다운로드</button></div>
        </div>}

        {phase === "review" && <div className="px-6 py-6 space-y-4">
          <h2 className="text-sm font-bold">변환 검증 완료 · 경고 확인</h2>
          <p className="text-xs text-neutral-600">파일은 아직 다운로드하지 않았습니다. 대상 버전에서 지원하지 않는 데이터와 높이 데이터팩 안내를 확인해 주세요.</p>
          <div className="max-h-64 overflow-y-auto rounded-xl bg-amber-50 border border-amber-200 p-3 text-[11px] leading-relaxed text-amber-900 space-y-2">
            {conversionWarnings.map((warning,index)=><p key={index}>{warning}</p>)}
          </div>
          <div className="flex justify-end gap-3 text-xs"><button type="button" onClick={dismiss} className="text-neutral-500">나중에 받기</button>
            <button type="button" onClick={()=>{if(reviewTs!==null){nativeDownload(reviewTs);setPhase("done");}}} data-world-action="primary" className="rounded-lg px-3 py-2 font-bold">경고 확인 후 다운로드</button></div>
        </div>}

        {phase === "done" && (
          <div className="px-6 py-8 flex flex-col items-center text-center">
            <div className="text-emerald-500 mb-3" style={{ animation: "bcdlpop .35s ease-out" }}>
              <CheckCircle2 size={48} />
            </div>
            <p className="text-sm font-bold text-neutral-900">다운로드를 시작했습니다!</p>
            <p className="text-xs text-neutral-500 mt-1">{worldName}.zip — 진행 상황은 브라우저 다운로드 표시줄에서 확인하세요.</p>
            {conversionWarnings.length > 0 && (
              <div className="mt-4 w-full rounded-xl border border-amber-200 bg-amber-50 p-3 text-left">
                <p className="flex items-center gap-1.5 text-xs font-bold text-amber-900">
                  <AlertTriangle size={14} /> 변환 경고 로그
                </p>
                <div className="mt-2 max-h-40 space-y-1 overflow-y-auto font-mono text-[10px] leading-relaxed text-amber-800">
                  {conversionWarnings.map((warning, index) => <p key={`${index}-${warning}`}>{warning}</p>)}
                </div>
                <p className="mt-2 text-[10px] text-amber-700">전체 내용은 서버에 저장된 변환 .log에도 기록되었습니다.</p>
              </div>
            )}
            {conversionWarnings.length > 0 && (
              <button onClick={dismiss} data-world-action="primary" className="mt-4 px-4 py-2 rounded-lg text-sm font-bold">
                확인
              </button>
            )}
          </div>
        )}

        {phase === "error" && (
          <div className="px-6 py-7 flex flex-col items-center text-center">
            <ShieldAlert size={36} className="text-rose-500 mb-2" />
            <p className="text-sm font-bold text-neutral-900">{resumeRecord && resumeRetryable ? "진행 상태를 확인해 주세요" : "다운로드 확인이 필요합니다"}</p>
            <p role="alert" className="text-xs text-rose-600 mt-1">{error}</p>
            {resumeRecord && resumeRetryable && <button type="button" onClick={() => void resumeConversion(resumeRecord)} data-world-action="primary" className="mt-4 rounded-lg px-4 py-2 text-sm font-bold">기존 작업 다시 확인</button>}
            <div className="flex gap-2 mt-4">
              <button onClick={dismiss} className="px-3 py-2 rounded-lg text-sm font-bold text-neutral-500 hover:bg-neutral-100">
                닫기
              </button>
              {!(resumeRecord && resumeRetryable) && <button onClick={() => { persistResume(null); setResumeRetryable(false); setPhase("list"); }} data-world-action="primary" className="px-4 py-2 rounded-lg text-sm font-bold">
                목록으로
              </button>}
            </div>
          </div>
        )}
      </div>
    </WorldActionDialog>
  );
}

/**
 * 탐방 공유를 "켤 때"만 뜨는 사전 안내/경고 모달.
 * 무엇이 보호되고(서버 측 수정·편집·복사 차단) 무엇을 막을 수 없는지(클라이언트 측 월드 다운로더·리트매티카)를
 * 정직하게 고지한다. 실제 공유 토글은 onConfirm 이 수행하고 busy 로 진행을 표시한다. 끄기는 이 모달을 거치지 않는다.
 */
export function ExploreShareWarningModal({
  open,
  worldName,
  busy,
  error,
  onConfirm,
  onClose,
}: {
  open: boolean;
  worldName: string;
  busy: boolean;
  error?: string | null;
  onConfirm: () => void;
  onClose: () => void;
}) {
  if (!open) return null;
  return (
    <WorldActionDialog title="탐방 공유를 켜기 전에" onClose={onClose} busy={busy} wide>
      <div
        data-world-panel className="w-full max-w-md bg-white rounded-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 pt-5 pb-4">
          <div className="flex items-start gap-3">
            <div data-world-accent="soft" className="w-10 h-10 rounded-lg flex items-center justify-center shrink-0">
              <Compass size={18} />
            </div>
            <div className="min-w-0">
              <h2 id="explore-share-warning-title" className="text-base font-bold text-neutral-900">탐방 공유를 켜기 전에</h2>
              <p className="text-xs text-neutral-400 mt-0.5 truncate">{worldName}</p>
            </div>
          </div>

          <p className="text-sm text-neutral-600 mt-3 leading-relaxed">
            탐방 공유를 켜면 초대하지 않은 다른 유저도 인게임 <b>/탐방</b> 에서 이 월드를 둘러볼 수 있어요.
          </p>

          {/* 보호되는 것 — 서버가 강제로 막아 주는 범위(일반 방문자 기준, OP 제외) */}
          <div data-world-accent="soft" className="mt-3 rounded-lg border px-3.5 py-3">
            <div className="flex items-center gap-1.5 text-[13px] font-bold">
              <ShieldCheck size={15} /> 이건 안전해요
            </div>
            <p className="text-[12px] leading-relaxed mt-1">
              초대하지 않은 방문자는 이 월드의 블록을 <b>수정하거나 편집할 수 없어요.</b> 서버 안에서 지형을 복사하는 도구(WorldEdit <b>{"//copy"}</b>·Axiom 복사)도 차단됩니다. 방문자는 오직 <b>둘러보기</b>만 할 수 있어요.
            </p>
          </div>

          {/* 막을 수 없는 것 — 클라이언트에서 동작해 서버가 통제할 수 없는 범위. 리트매티카가 대표 예시(WDL은 AntiWorldDownloader로 차단됨). */}
          <div className="mt-2.5 rounded-xl bg-amber-50 border border-amber-100 px-3.5 py-3">
            <div className="flex items-center gap-1.5 text-[13px] font-bold text-amber-700">
              <AlertTriangle size={15} /> 이건 막을 수 없어요
            </div>
            <p className="text-[12px] leading-relaxed text-amber-900/80 mt-1">
              다만 <b>리트매티카(Litematica)</b>처럼 화면에 이미 보이는 지형을 클라이언트에서 그대로 저장하는 도구나 스크린샷·미니맵 캡처는 서버에서 <b>기술적으로 막을 수 없습니다.</b> (구형 월드 다운로더(WDL) 모드는 서버가 감지해 차단하지만, 우회 변종까지 전부 막지는 못해요.) 원치 않는 복제 위험이 있으니 공개 여부를 신중히 결정해 주세요.
            </p>
          </div>

          <p className="text-[11px] text-neutral-400 mt-2.5 leading-snug">※ 서버 관리자(OP)는 위 제한에서 예외입니다.</p>
          {error && <p role="alert" className="mt-3 text-sm text-red-700">{error}</p>}
        </div>
        <div className="px-5 py-4 border-t border-neutral-100 flex justify-end gap-2">
          <button data-dialog-autofocus onClick={() => !busy && onClose()} disabled={busy} className="px-3 py-2 rounded-lg text-sm font-bold text-neutral-500 hover:bg-neutral-100 disabled:opacity-40">
            취소
          </button>
          <button
            onClick={() => { if (!busy) onConfirm(); }}
            disabled={busy}
            data-world-action="primary"
            className="flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-bold disabled:opacity-50"
          >
            {busy && <Loader2 size={15} className="animate-spin" />}
            이해했어요, 공유하기
          </button>
        </div>
      </div>
    </WorldActionDialog>
  );
}
