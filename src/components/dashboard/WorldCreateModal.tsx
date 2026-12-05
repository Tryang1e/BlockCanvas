"use client";

import { useState, useEffect, useRef } from "react";
import { X, Plus, Upload, Loader2, Boxes, FileArchive, Castle, Sliders } from "lucide-react";
import { createWorld } from "@/app/actions/worlds";
import { WORLD_ICONS, worldIconSrc } from "@/lib/worldIcons";
import { FlatPresetPicker, FlatLayerEditor, flatSpecError } from "@/components/dashboard/FlatLayerEditor";
import { CLASSIC_FLAT_SPEC, flatPreset, type FlatSpec } from "@/lib/flatPreset";
import { formatBytes } from "@/lib/worldQuota";
import { useFileDrop } from "@/lib/useFileDrop";
import { UPLOAD_CHUNK_SIZE, clientUploadBytesPerSec } from "@/lib/uploadChunk";
import { etaRangeText, UPLOAD_ETA_BPS } from "@/lib/transferEta";
import type { WorldImportInspection } from "@/lib/worldImportInspection";
import { friendlyImportError } from "@/lib/worldImportErrors";
import WorldActionDialog from "./WorldActionDialog";

type ImportConfirmation = { uploadId: string; sourceId: string; archiveSha256: string; name: string; icon?: string };
type PendingImport = { request: ImportConfirmation; label: string; path: string };
type ImportReply = {
  success?: boolean; error?: string; rateBps?: number; worldId?: string; uploadId?: string;
  inspection?: WorldImportInspection; lockedSelection?: Omit<ImportConfirmation, "uploadId">;
};

function inspectionWarning(warning: string): string {
  switch (warning) {
    case "only_selected_world_will_be_imported": return "선택한 월드 하나만 등록합니다. 나머지 월드는 포함되지 않습니다.";
    case "nether_and_end_not_supported": return "네더·엔드 차원과 해당 차원으로의 연결은 가져오지 않습니다.";
    case "no_world_candidates": return "월드 데이터를 찾지 못했습니다. level.dat과 지형 데이터가 포함된 원본 폴더를 압축해 주세요.";
    default: return "일부 항목은 등록되지 않을 수 있습니다. 각 항목의 검사 결과를 확인해 주세요.";
  }
}

function pendingImportKey(file: File) { return `${uploadIdStorageKey(file)}:confirmation`; }
function storedPendingImport(file: File): PendingImport | null {
  try {
    const pending = JSON.parse(sessionStorage.getItem(pendingImportKey(file)) || "null") as PendingImport | null;
    if (pending && pending.request.uploadId === storedUploadId(file)
      && typeof pending.request.sourceId === "string" && pending.request.sourceId
      && /^[a-f0-9]{64}$/i.test(pending.request.archiveSha256)
      && typeof pending.request.name === "string" && typeof pending.label === "string" && typeof pending.path === "string") return pending;
  } catch { /* 저장 상태를 읽을 수 없으면 현재 창의 상태만 사용 */ }
  return null;
}
function savePendingImport(file: File, pending: PendingImport | null) {
  try {
    if (pending) sessionStorage.setItem(pendingImportKey(file), JSON.stringify(pending));
    else sessionStorage.removeItem(pendingImportKey(file));
  } catch { /* 서버도 같은 uploadId의 선택 변경과 중복 등록을 차단 */ }
}

// 청크 케이던스 페이서 — 각 청크 전송 "시작 시각"을 rate 로 띄워 평균 송신속도를 rate 이하로 제한한다.
// 요청 스트리밍(Chrome 전용) 대신 이 방식이라 Firefox/Safari·HTTP/1.1·비보안(plain-http LAN) 포함 전 브라우저에서 동작.
// 청크가 작아(UPLOAD_CHUNK_SIZE=8MB) 각 버스트가 짧고, 사이 간격으로 회선이 비어 같은 회선의 MC 가 안 끊긴다.
// Math.max(nextAt, now): 전송이 rate 보다 느린(회선 느림) 경우엔 추가 대기 없이 자연히 회선 속도를 따른다.
// rate 는 가변 — 서버 QoS 동적 할당(청크 응답 rateBps)이 setRate 로 갱신한다(혼자면 총 대역, 혼잡 시 가중 1/n).
function makeCadence(initialBps: number): { wait: (bytes: number) => Promise<void>; setRate: (bps: number) => void } {
  let rate = initialBps;
  let nextAt = performance.now();
  return {
    wait: async (bytes: number) => {
      if (rate <= 0) return; // 0 = 무제한
      const now = performance.now();
      if (now < nextAt) await new Promise((r) => setTimeout(r, nextAt - now));
      nextAt = Math.max(nextAt, now) + (bytes / rate) * 1000;
    },
    // 서버가 준 몫으로 갱신 — 쓰레기값(NaN/0/음수)은 무시하고 직전 속도 유지(fail-safe).
    setRate: (bps: number) => {
      if (Number.isFinite(bps) && bps > 0) rate = bps;
    },
  };
}

const GENERATORS = [
  { id: "flat", label: "평지 (Flat)" },
  { id: "wild", label: "야생 (Wild)" },
];

// uploadId 를 파일 지문(name|size|lastModified) 키로 sessionStorage 에 보존 — 성공 응답 유실 후
// 모달 재오픈·페이지 리로드·파일 재선택에도 같은 uploadId 를 재사용해 서버 멱등(import_key)이 중복
// 월드 삽입을 막는다. **확인된 성공 시 삭제** — 그 뒤 같은 파일 재업로드는 의도적 복제본으로 정상 동작.
// sessionStorage 접근 실패(프라이버시 모드 등)는 조용히 in-memory(ref)만으로 동작.
function uploadIdStorageKey(f: File): string {
  return `world-upload-id:${f.name}|${f.size}|${f.lastModified}`;
}
function storedUploadId(f: File): string | null {
  try {
    const prev = sessionStorage.getItem(uploadIdStorageKey(f));
    if (prev && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(prev)) return prev;
  } catch { /* 접근 불가 → in-memory ref만 사용 */ }
  return null;
}
function loadOrCreateUploadId(f: File): string {
  const prev = storedUploadId(f);
  if (prev) return prev;
  const id = genUploadId();
  try { sessionStorage.setItem(uploadIdStorageKey(f), id); } catch { /* 저장 실패해도 이번 세션 ref 로 동작 */ }
  return id;
}
function clearStoredUploadId(f: File): void {
  try { sessionStorage.removeItem(uploadIdStorageKey(f)); } catch { /* 무해 */ }
}

// 업로드 세션 식별자(v4 uuid). crypto.randomUUID 는 보안 컨텍스트(HTTPS/localhost)에서만 보장되므로,
// 비보안 컨텍스트(plain-http LAN 접속)에서도 동작하도록 폴백을 둔다. 서버 UUID_RE 와 형식이 일치해야 한다.
function genUploadId(): string {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  const bytes = new Uint8Array(16);
  if (c?.getRandomValues) c.getRandomValues(bytes);
  else for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40; // version 4
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // variant 10
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function IconPicker({ value, onChange }: { value: string | null; onChange: (k: string | null) => void }) {
  return (
    <div>
      <div className="text-[11px] text-neutral-500 font-bold mb-1.5">아이콘 선택</div>
      <div className="grid grid-cols-8 gap-1.5">
        {WORLD_ICONS.map((ic) => {
          const src = worldIconSrc(ic.key);
          return (
            <button
              key={ic.key}
              type="button"
              onClick={() => onChange(value === ic.key ? null : ic.key)}
              title={ic.label}
              data-world-icon
              data-selected={value === ic.key}
              className="aspect-square rounded-lg border border-neutral-200 flex items-center justify-center overflow-hidden"
            >
              {src ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={src} alt={ic.label} style={{ imageRendering: "pixelated" }} className="w-6 h-6 object-cover rounded" />
              ) : (
                <Boxes size={16} className="text-neutral-400" />
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}

type WorldCreateModalProps = {
  open: boolean;
  onClose: () => void;
  onDone: (worldId: string) => void;
  onRefresh?: () => void;
  quota: { usedBytes: number; totalBytes: number | null } | null;
  speedMultiplier?: number;
};

export default function WorldCreateModal(props: WorldCreateModalProps) {
  return props.open ? <WorldCreateForm {...props} /> : null;
}

function WorldCreateForm({
  onClose,
  onDone,
  onRefresh,
  quota,
  speedMultiplier = 1,
}: Omit<WorldCreateModalProps, "open">) {
  const [tab, setTab] = useState<"basic" | "import">("basic");
  const [name, setName] = useState("");
  const [gen, setGen] = useState("flat");
  const [structures, setStructures] = useState(false);
  // 평지 층 구성(웹 전용) — 0단 프리셋이 기본, "직접 꾸미기"를 열면 customSpec 이 진실원본이 된다.
  const [presetId, setPresetId] = useState("classic");
  const [customFlat, setCustomFlat] = useState(false);
  const [customSpec, setCustomSpec] = useState<FlatSpec>(CLASSIC_FLAT_SPEC);
  const [icon, setIcon] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<number | null>(null); // 청크 업로드 진행률(0~100), null=미진행
  const [liveBps, setLiveBps] = useState<number | null>(null); // 서버 QoS 가 할당한 현재 송신 속도(표시용)
  const [error, setError] = useState<string | null>(null);
  const [creationUncertain, setCreationUncertain] = useState(false);
  const [inspection, setInspection] = useState<WorldImportInspection | null>(null);
  const [selectedSourceId, setSelectedSourceId] = useState<string | null>(null);
  const [pendingImport, setPendingImport] = useState<PendingImport | null>(null);
  const [importPhase, setImportPhase] = useState<"uploading" | "inspecting" | "registering" | null>(null);
  const requestRef = useRef(false);
  const fileRef = useRef<HTMLInputElement>(null);
  // 선택한 파일별 업로드 uploadId 를 유지 — 오탐 실패 후 같은 파일로 재클릭하면 같은 uploadId 를 재사용해
  // 서버 멱등(import_key)이 기존 월드를 반환하게 한다(중복 월드 방지). 파일이 바뀌면 새 uploadId 를 발급한다.
  const uploadIdRef = useRef<{ file: File; id: string } | null>(null);
  // 사용자 취소 — 진행 중 fetch 를 끊고 청크 루프를 탈출한다. 전송된 조각은 서버 스윕(30분)이 정리.
  const cancelRef = useRef(false);
  const inflightAc = useRef<AbortController | null>(null);

  const selectFile = (next: File | null) => {
    if (requestRef.current || creationUncertain || pendingImport) return;
    if (next && !next.name.toLowerCase().endsWith(".zip")) {
      setError("올바른 .zip 월드 파일을 올려주세요.");
      return;
    }
    const pending = next ? storedPendingImport(next) : null;
    setFile(next);
    setInspection(null);
    setSelectedSourceId(pending?.request.sourceId ?? null);
    setPendingImport(pending);
    setProgress(null);
    setError(pending ? "이 파일의 등록 결과를 아직 확인하지 못했습니다. 이전에 선택한 월드로 등록 결과를 다시 확인해 주세요." : null);
    if (pending) {
      setName(pending.request.name);
      setIcon(pending.request.icon ?? null);
    }
    uploadIdRef.current = null;
  };

  // .zip 월드 파일 드래그앤드롭.
  const { dragging, dropProps } = useFileDrop((files) => {
    if (requestRef.current || creationUncertain || pendingImport) return;
    const f = files[0];
    if (!f) return;
    selectFile(f);
  });

  useEffect(() => () => { cancelRef.current = true; inflightAc.current?.abort(); }, []);

  const remaining = quota && quota.totalBytes !== null ? Math.max(0, quota.totalBytes - quota.usedBytes) : null;

  // 실제로 서버에 보낼 층 구성. 기본 프리셋(classic)은 null → 지금까지와 완전히 같은 생성 경로를 탄다.
  const flatSpec: FlatSpec | null =
    gen !== "flat" ? null : customFlat ? customSpec : flatPreset(presetId)?.spec ?? null;
  const flatError = gen === "flat" && customFlat ? flatSpecError(customSpec) : null;

  const handleBasic = async () => {
    if (requestRef.current || busy || creationUncertain) return;
    if (flatError) {
      setError(flatError);
      return;
    }
    requestRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const res = await createWorld(name, gen, icon ?? undefined, structures, flatSpec);
      if (res.success) {
        if (typeof res.worldId !== "string" || !res.worldId) throw new Error("Missing created world id");
        onDone(res.worldId);
        onClose();
      } else {
        setError(res.error || "월드 생성에 실패했습니다.");
      }
    } catch {
      setCreationUncertain(true);
      setError("생성 결과를 확인하지 못했습니다. 서버에서는 월드가 만들어졌을 수 있습니다. 창을 닫고 목록을 확인한 뒤, 월드가 없을 때만 다시 생성해 주세요.");
      onRefresh?.();
    } finally {
      requestRef.current = false;
      setBusy(false);
    }
  };

  const acceptInspection = (reply: ImportReply, uploadId: string, sourceFile: File): boolean => {
    if (!reply.success) return false;
    if (typeof reply.worldId === "string" && reply.worldId) {
      savePendingImport(sourceFile, null);
      clearStoredUploadId(sourceFile);
      uploadIdRef.current = null;
      onDone(reply.worldId);
      onClose();
      return true;
    }
    if (!reply.inspection || reply.uploadId !== uploadId) return false;
    setInspection(reply.inspection);
    setProgress(null);
    const locked = reply.lockedSelection;
    if (locked) {
      const candidate = reply.inspection.candidates.find((item) => item.id === locked.sourceId);
      const pending = { request: { ...locked, uploadId }, label: candidate?.label ?? "이전에 선택한 월드", path: candidate?.path ?? "" };
      savePendingImport(sourceFile, pending);
      setPendingImport(pending);
      setSelectedSourceId(locked.sourceId);
      setName(locked.name);
      setIcon(locked.icon ?? null);
      setError("이전에 선택한 월드의 등록 결과를 확인해 주세요. 결과가 확인될 때까지 선택을 유지합니다.");
    } else {
      setSelectedSourceId(null); // 후보가 하나여도 사용자가 직접 선택해야 등록할 수 있다.
    }
    return true;
  };

  const handleImport = async () => {
    if (requestRef.current || busy || creationUncertain || pendingImport) return;
    if (!file) {
      setError(".zip 월드 파일을 선택하세요.");
      return;
    }
    // pending 예약 크기가 이미 사용량에 포함될 수 있다. 같은 업로드 재개는 서버가 예약을 먼저 확인한다.
    const resuming = uploadIdRef.current?.file === file || storedUploadId(file) !== null;
    if (!resuming && remaining !== null && file.size > remaining) {
      setError(`클라우드 용량을 초과합니다. (남은 용량 ${formatBytes(remaining)})`);
      return;
    }
    requestRef.current = true;
    setBusy(true);
    // ZIP 매직바이트(PK) 확인 — 월드맵이 아닌 파일(이미지·문서 등) 즉시 거부.
    try {
      const head = new Uint8Array(await file.slice(0, 2).arrayBuffer());
      if (head[0] !== 0x50 || head[1] !== 0x4b) {
        setError("올바른 .zip 파일이 아닙니다. 월드 폴더를 압축한 .zip 을 선택해 주세요.");
        requestRef.current = false;
        setBusy(false);
        return;
      }
    } catch { /* 읽기 실패 시 서버 검증에 위임 */ }
    setBusy(true);
    setError(null);
    setProgress(null);
    setLiveBps(null);
    setImportPhase("uploading");
    cancelRef.current = false;
    try {
      // 모든 파일을 청크 경로로 통일 — CF 100MB 요청본문 한도 우회 + 완료 마커 멱등 보호를
      // 소용량에도 일관 적용(재클릭·응답유실 시 중복 월드 방지). 소용량은 단일 조각(chunkCount=1)으로 처리된다.
      // uploadId 는 파일 지문 키의 sessionStorage 가 진실원본 — 리로드/모달 재오픈/파일 재선택을 넘어
      // 같은 파일이면 같은 uploadId(서버 멱등), 확인된 성공 후에만 새 id(의도적 복제본 허용).
      if (!uploadIdRef.current || uploadIdRef.current.file !== file) {
        uploadIdRef.current = { file, id: loadOrCreateUploadId(file) };
      }
      let uploadId = uploadIdRef.current.id;
      if (resuming) {
        const ac = new AbortController();
        inflightAc.current = ac;
        const timeout = setTimeout(() => ac.abort(), 20_000);
        setImportPhase("inspecting");
        try {
          const response = await fetch(`/api/world/import/inspect?uploadId=${encodeURIComponent(uploadId)}`, { signal: ac.signal });
          if (response.ok && acceptInspection(await response.json(), uploadId, file)) return;
          if (response.status === 410) {
            // 미확정 등록은 위의 pendingImport 경로로만 재시도한다. 검사 만료는 새 업로드로 시작한다.
            clearStoredUploadId(file);
            uploadIdRef.current = null;
            setInspection(null);
            setSelectedSourceId(null);
            uploadId = loadOrCreateUploadId(file);
            uploadIdRef.current = { file, id: uploadId };
          }
        } catch { /* 아직 검사 결과가 없거나 연결이 끊겼으면 같은 uploadId로 전송 재개 */ }
        finally { clearTimeout(timeout); inflightAc.current = null; }
        setImportPhase("uploading");
      }
      const chunkCount = Math.ceil(file.size / UPLOAD_CHUNK_SIZE);
      // 브라우저 송신 속도 제한(전 브라우저) — 업로드는 소스(브라우저)에서 페이싱해야 cloudflared 인바운드가
      // 회선을 포화시키지 않는다. 작은 청크를 케이던스로 띄워 평균속도를 제한(짧은 버스트+간격 → MC 보호).
      // 시작은 역할 기본레벨(user 1 / creator+ 2 MB/s — 보수적), 첫 청크 응답부터 서버 QoS 몫(rateBps)을 따른다.
      const uploadRate = clientUploadBytesPerSec() * (speedMultiplier > 0 ? speedMultiplier : 1);
      const cadence = makeCadence(uploadRate);
      setProgress(0);
      for (let i = 0; i < chunkCount; i++) {
        const start = i * UPLOAD_CHUNK_SIZE;
        const blob = file.slice(start, Math.min(start + UPLOAD_CHUNK_SIZE, file.size));
        const qs = new URLSearchParams({
          name,
          uploadId,
          chunkIndex: String(i),
          chunkCount: String(chunkCount),
          chunkStart: String(start),
          totalSize: String(file.size),
        });
        if (icon) qs.set("icon", icon);

        await cadence.wait(blob.size); // 이 청크 전송 전 케이던스 대기(평균 송신속도 제한). 재시도엔 추가 대기 없음.

        if (cancelRef.current) {
          // 사용자 취소 — uploadId 는 유지(같은 파일 재시도 시 서버 멱등으로 이어짐), 조각은 서버 스윕이 정리.
          setError("업로드를 취소했습니다. 같은 파일을 다시 선택하면 이어서 새로 전송합니다.");
          setProgress(null);
          return;
        }

        // 조각 전송 — 최대 3회 재시도. 4xx(용량/검증)는 즉시 중단, 5xx·네트워크오류·본문유실은 재전송한다
        // (멱등: 서버가 같은 오프셋에 덮어씀. 마지막 조각은 완료 마커로 재삽입 없이 원래 결과를 돌려준다).
        let json: ImportReply | null = null;
        for (let attempt = 0; attempt < 3; attempt++) {
          let r: Response;
          // 멈춘 연결이 무한 대기하지 않도록 AbortController 로 상한(작은 청크라 정상 전송은 그 안에 완료).
          const ac = new AbortController();
          inflightAc.current = ac; // 사용자 취소가 진행 중 전송을 즉시 끊을 수 있게 노출
          const to = setTimeout(() => ac.abort(), 120_000);
          try {
            if (i === chunkCount - 1) setImportPhase("inspecting");
            r = await fetch(`/api/world/import?${qs.toString()}`, { method: "POST", body: blob, signal: ac.signal });
          } catch {
            if (cancelRef.current) {
              setError("업로드를 취소했습니다. 같은 파일을 다시 선택하면 이어서 새로 전송합니다.");
              setProgress(null);
              return;
            }
            continue; // 네트워크 오류/타임아웃 → 재시도
          } finally {
            clearTimeout(to);
            inflightAc.current = null;
          }
          if (r.status >= 400 && r.status < 500) {
            json = await r.json().catch(() => ({ success: false, error: "월드 파일 검사에 실패했습니다." }));
            break; // 재시도 무의미한 클라이언트 오류 — 메시지 표시 후 중단
          }
          if (!r.ok) {
            // 마지막 재시도까지 미확정이면 서버가 보관한 진행 상태 안내를 그대로 보여준다.
            const failure = await r.json().catch(() => null);
            if (attempt === 2 && failure && typeof failure.error === "string") json = failure;
            continue;
          }
          try {
            json = await r.json(); // 200 — 본문 파싱 성공하면 확정
            break;
          } catch {
            continue; // 200 인데 본문 유실/잘림 → 재전송(마지막 조각은 마커로 성공 복구)
          }
        }
        if (!json) {
          setError("업로드 중 연결이 끊겼습니다. 잠시 후 다시 시도해 주세요.");
          return;
        }
        if (!json.success) {
          setError(json.error || "월드 파일 검사에 실패했습니다.");
          return;
        }
        // 서버 QoS 동적 할당 반영 — 다음 청크부터 이 몫으로 송신(혼자면 총 대역 전체, 혼잡 시 가중 1/n).
        if (typeof json.rateBps === "number") {
          cadence.setRate(json.rateBps);
          setLiveBps(json.rateBps);
        }
        setProgress(Math.round(((i + 1) / chunkCount) * 100));

        if (i === chunkCount - 1) {
          if (!acceptInspection(json, uploadId, file)) {
            setError("검사 결과를 확인하지 못했습니다. 같은 파일로 업로드 후 검사를 다시 시도해 주세요.");
          }
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "업로드 중 오류가 발생했습니다.");
    } finally {
      requestRef.current = false;
      setBusy(false);
      setImportPhase(null);
    }
  };

  const handleConfirmImport = async () => {
    if (requestRef.current || busy || !file) return;
    const candidate = inspection?.candidates.find((item) => item.id === selectedSourceId && item.selectable);
    const uploadId = uploadIdRef.current?.id;
    if (!pendingImport && (!candidate || !inspection || !uploadId)) {
      setError("검사 목록에서 등록할 월드 하나를 선택해 주세요.");
      return;
    }
    const pending = pendingImport ?? {
      request: { uploadId: uploadId!, sourceId: candidate!.id, archiveSha256: inspection!.archiveSha256, name, ...(icon ? { icon } : {}) },
      label: candidate!.label, path: candidate!.path,
    };
    // 응답 유실·리로드에도 같은 선택을 다시 확인한다. 확인된 실패/성공 전에는 선택을 바꾸지 않는다.
    savePendingImport(file, pending);
    setPendingImport(pending);
    requestRef.current = true;
    setBusy(true);
    setError(null);
    setProgress(null);
    setImportPhase("registering");
    const ac = new AbortController();
    inflightAc.current = ac;
    const timeout = setTimeout(() => ac.abort(), 120_000);
    try {
      const response = await fetch("/api/world/import/confirm", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(pending.request), signal: ac.signal,
      });
      const result = await response.json();
      if (response.ok && result.success && typeof result.worldId === "string" && result.worldId) {
        savePendingImport(file, null);
        clearStoredUploadId(file);
        uploadIdRef.current = null;
        onDone(result.worldId);
        onClose();
      } else {
        if (result.success === false && result.pending === false && result.retryable === false) {
          // 서버가 부수효과 없는 확정 실패를 명시한 경우에만 다른 선택을 허용한다.
          savePendingImport(file, null);
          setPendingImport(null);
        }
        setError(result.error || "등록 결과를 확인하지 못했습니다. 같은 선택으로 등록 결과를 다시 확인해 주세요.");
        onRefresh?.();
      }
    } catch {
      setError("등록 결과를 확인하지 못했습니다. 서버에서는 처리 중일 수 있으므로 같은 선택으로 등록 결과를 다시 확인해 주세요.");
      onRefresh?.();
    } finally {
      clearTimeout(timeout);
      inflightAc.current = null;
      requestRef.current = false;
      setBusy(false);
      setImportPhase(null);
    }
  };

  return (
    <WorldActionDialog title="새 월드 만들기" busy={busy} onClose={() => { if (!requestRef.current) onClose(); }} wide={tab === "basic" && gen === "flat" && customFlat ? "editor" : true}>
      {/* 층 편집기를 열면 단면 미리보기를 옆에 세울 폭이 필요하다 — 그때만 넓힌다. */}
      <div
        data-world-panel
        className={`w-full bg-white rounded-2xl overflow-hidden max-h-[92vh] overflow-y-auto transition-[max-width] duration-200 ${
          tab === "basic" && gen === "flat" && customFlat ? "max-w-xl" : "max-w-md"
        }`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-neutral-100">
          <div>
            <h2 className="text-base font-bold text-neutral-900">새 월드</h2>
          </div>
          <button type="button" disabled={busy} onClick={() => !requestRef.current && onClose()} className="text-neutral-400 hover:text-neutral-700 disabled:opacity-40" aria-label="새 월드 창 닫기">
            <X size={18} />
          </button>
        </div>

        {/* 생성 방법의 선택 색은 월드 탭과 공유한다. */}
        <div className="flex gap-1 px-5 pt-4" role="group" aria-label="월드 만드는 방법">
          <button
            onClick={() => setTab("basic")}
            disabled={busy || creationUncertain || !!pendingImport}
            aria-pressed={tab === "basic"}
            data-world-option
            className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-bold transition-colors"
          >
            <Boxes size={15} /> 기본 생성
          </button>
          <button
            onClick={() => setTab("import")}
            disabled={busy || creationUncertain || !!pendingImport}
            aria-pressed={tab === "import"}
            data-world-option
            className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-bold transition-colors"
          >
            <FileArchive size={15} /> 월드 삽입
          </button>
        </div>

        <div className="px-5 py-4 space-y-4">
          <fieldset disabled={busy || creationUncertain || !!pendingImport} className="min-w-0 space-y-4">
          <div>
            <label htmlFor="create-world-name" className="block text-[11px] text-neutral-500 font-bold mb-1.5">월드 이름</label>
            <input
              id="create-world-name"
              data-dialog-autofocus
              data-world-input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="월드 이름 (2~32자)"
              maxLength={32}
              className="w-full bg-white border border-neutral-200 px-3 py-2 rounded-lg text-sm focus:outline-none focus:border-black"
            />
          </div>

          {tab === "basic" ? (
            <div className="space-y-4">
              <div>
                <label htmlFor="create-world-generator" className="block text-[11px] text-neutral-500 font-bold mb-1.5">맵 종류</label>
                <select
                  id="create-world-generator"
                  data-world-input
                  value={gen}
                  onChange={(e) => setGen(e.target.value)}
                  className="w-full bg-white border border-neutral-200 px-3 py-2 rounded-lg text-sm focus:outline-none focus:border-black"
                >
                  {GENERATORS.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.label}
                    </option>
                  ))}
                </select>
              </div>

              {/* 평지 층 구성(웹 전용). 인게임 /월드 생성은 항상 기본 평지다. */}
              {gen === "flat" && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <div className="text-[11px] text-neutral-500 font-bold">지면 구성</div>
                    <button
                      type="button"
                      onClick={() => {
                        // 직접 꾸미기를 열 때는 지금 고른 프리셋을 시작값으로 넘겨준다(빈 화면에서 시작 X).
                        if (!customFlat) setCustomSpec(flatPreset(presetId)?.spec ?? CLASSIC_FLAT_SPEC);
                        setCustomFlat((v) => !v);
                      }}
                      data-world-option
                      data-selected={customFlat}
                      className="flex items-center gap-1 text-[10px] font-bold px-1.5 py-1 rounded-lg transition-colors"
                    >
                      <Sliders size={11} /> 직접 꾸미기
                    </button>
                  </div>

                  {customFlat ? (
                    <FlatLayerEditor spec={customSpec} onChange={setCustomSpec} />
                  ) : (
                    <>
                      <FlatPresetPicker value={presetId} onChange={setPresetId} />
                      <div className="text-[10px] text-neutral-400 leading-snug">
                        {flatPreset(presetId)?.desc}
                      </div>
                    </>
                  )}

                  {flatError && <div className="text-[10px] text-red-600 font-bold">{flatError}</div>}
                  {/* 생성 후엔 못 바꾼다 — 서버가 level.dat 의 저장된 지형 설정을 쓰기 때문. 미리 알려준다. */}
                  <div className="text-[10px] text-neutral-400">
                    지면 구성은 <span className="font-bold text-neutral-500">생성할 때 한 번만</span> 정할 수 있어요.
                  </div>
                </div>
              )}

              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-[11px] text-neutral-500 font-bold">
                    <Castle size={13} /> 구조물 생성
                  </div>
                  <div className="text-[11px] text-neutral-400 mt-0.5 leading-snug">
                    {structures
                      ? "마을·전초기지·사원 등 자연 구조물이 생성됩니다."
                      : "마을 등 구조물 없이 깨끗한 맵으로 생성됩니다."}
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={structures}
                  onClick={() => setStructures((v) => !v)}
                  title="구조물 생성 토글"
                  data-world-toggle={structures}
                  className="relative shrink-0 inline-flex h-5 w-9 items-center rounded-full bg-neutral-300 transition-colors"
                >
                  <span
                    className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                      structures ? "translate-x-[18px]" : "translate-x-[3px]"
                    }`}
                  />
                </button>
              </div>

              {/* 서버가 생성 시 걸어두는 건축용 기본값 — 나중에 바꿀 수 있다는 점까지 알려 혼란 방지. */}
              <div className="text-[11px] text-neutral-400 leading-snug rounded-lg bg-neutral-50 border border-neutral-200 px-2.5 py-2">
                건축용 기본값으로 <span className="font-bold text-neutral-500">평화 난이도 · 몹 스폰 끔 · 동물/골렘 차단</span>이 적용됩니다. 생성 후 월드 설정에서 켤 수 있어요.
              </div>
            </div>
          ) : (
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <div className="text-[11px] text-neutral-500 font-bold">월드 파일 (.zip)</div>
                {remaining !== null && (
                  <div className="text-[11px] text-neutral-400">남은 용량 <span className="bc-stat-num text-neutral-600">{formatBytes(remaining)}</span></div>
                )}
              </div>
              <input
                ref={fileRef}
                type="file"
                accept=".zip"
                onChange={(e) => selectFile(e.target.files?.[0] ?? null)}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                {...dropProps}
                data-world-drop={dragging || file ? "active" : "idle"}
                className="w-full flex items-center gap-2 px-3 py-3 rounded-lg border border-dashed border-neutral-300 text-neutral-600 text-sm transition-colors"
              >
                <Upload size={15} />
                {dragging ? (
                  "여기에 놓아 업로드"
                ) : file ? (
                  <span className="truncate">
                    {file.name} <span className="text-neutral-400">({formatBytes(file.size)})</span>
                  </span>
                ) : (
                  "월드 폴더를 압축한 .zip 선택 또는 드래그"
                )}
              </button>
              {file ? (
                <p className="text-[11px] text-neutral-500 mt-1.5">
                  예상 업로드 시간 <span className="font-semibold">{etaRangeText(file.size, UPLOAD_ETA_BPS, speedMultiplier)}</span>
                  <span className="text-neutral-400"> · 서버 보호를 위해 속도가 자동 조절됩니다{speedMultiplier > 1 ? " (혼잡 시 크리에이터 2배 지분)" : ""}</span>
                </p>
              ) : (
                <p className="text-[11px] text-neutral-400 mt-1.5">level.dat 이 포함된 월드 폴더를 zip 으로 압축해 이 영역에 끌어다 놓거나 클릭해 업로드하세요.</p>
              )}
              <p className="text-[11px] text-neutral-500 mt-1.5">
                Java 1.21.11·26.1~26.3 및 지원 형식으로 저장한 WorldPainter 맵을 검사합니다. level.dat, data, dimensions, datapacks를 포함한 월드 폴더 전체를 압축해 주세요.
              </p>
              {inspection && (
                <fieldset className="mt-4 space-y-2">
                  <legend className="text-xs font-bold text-neutral-800 mb-2">등록할 월드 하나를 선택하세요</legend>
                  <p className="text-[11px] text-neutral-500">아직 등록되지 않았습니다. 선택한 항목만 등록하며 다른 월드와 차원은 제외됩니다.</p>
                  {inspection.candidates.map((candidate) => (
                    <label key={candidate.id} className={`flex items-start gap-2 rounded-lg border p-3 ${candidate.selectable ? "border-neutral-200" : "border-neutral-100 bg-neutral-50 text-neutral-400"}`}>
                      <input
                        type="radio"
                        name="world-import-source"
                        value={candidate.id}
                        checked={selectedSourceId === candidate.id}
                        disabled={!candidate.selectable || !!pendingImport}
                        onChange={() => { if (!pendingImport && !requestRef.current) setSelectedSourceId(candidate.id); }}
                        className="mt-0.5 shrink-0"
                      />
                      <span className="min-w-0 text-xs space-y-1">
                        <span className="block font-bold break-words">{candidate.label}</span>
                        <span className="block break-all text-[11px] text-neutral-500">경로: {candidate.path || "/"}</span>
                        <span className="block break-all text-[11px] text-neutral-500">차원: {candidate.dimension}</span>
                        <span className="block text-[11px] text-neutral-500">버전: {candidate.version || "확인 불가"} · {formatBytes(candidate.sizeBytes)}</span>
                        <span className="block text-[11px] text-neutral-500">높이: {candidate.height ? `Y ${candidate.height.min_y}~${candidate.height.max_y_exclusive - 1}` : "확인 불가"}</span>
                        {!candidate.selectable && <span className="block text-[11px] text-rose-600">{candidate.error ? friendlyImportError(candidate.error) : "이 항목은 현재 등록할 수 없습니다."}</span>}
                      </span>
                    </label>
                  ))}
                  {inspection.candidates.length === 0 && <p className="text-xs text-rose-600">등록할 월드가 없습니다. level.dat과 월드 데이터가 포함된 ZIP을 선택해 주세요.</p>}
                  {inspection.warnings?.map((warning, index) => <p key={index} className="text-[11px] text-amber-700">{inspectionWarning(warning)}</p>)}
                </fieldset>
              )}
            </div>
          )}

          <IconPicker value={icon} onChange={setIcon} />
          </fieldset>

          {tab === "import" && pendingImport && (
            <div role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
              <p className="font-bold break-words">등록 확인 대상: {pendingImport.label}</p>
              <p className="break-all mt-1">{pendingImport.path || "/"}</p>
              <p className="mt-1">결과가 확인될 때까지 파일과 선택을 유지합니다. 다시 확인해도 같은 월드를 중복 등록하지 않습니다.</p>
            </div>
          )}

          {importPhase === "registering" && <p role="status" className="text-xs text-neutral-600">선택한 월드를 등록하는 중입니다. 큰 월드는 준비에 시간이 걸립니다.</p>}

          {progress !== null && (
            /* 업로드 진행 — 하우스 게이지(잉크 채움) + 픽셀 뉴메럴 속도/퍼센트 + 취소 */
            <div>
              <div className="flex items-center justify-between text-[11px] text-neutral-500 font-bold mb-1">
                <span>{importPhase === "inspecting" ? "마지막 파일 전송 및 ZIP 검사 중…" : busy ? "업로드 중…" : "전송 진행률"}</span>
                <span>
                  {liveBps !== null && (
                    <span className="text-neutral-400 font-medium">
                      <span className="bc-stat-num">{(liveBps / 1048576).toFixed(1)}</span> MB/s ·{" "}
                    </span>
                  )}
                  <span className="bc-stat-num">{progress}</span>%
                </span>
              </div>
              <div className="h-2 w-full bg-[#E9E6DC] rounded-full overflow-hidden">
                <div data-world-accent="fill" className="h-full transition-all duration-300" style={{ width: `${progress}%` }} />
              </div>
              {busy && importPhase !== "registering" && (
                <button
                  type="button"
                  onClick={() => {
                    cancelRef.current = true;
                    inflightAc.current?.abort(); // 진행 중 전송 즉시 중단
                  }}
                  className="mt-2 w-full py-1.5 rounded-lg border border-neutral-200 text-[11px] font-bold text-neutral-500 hover:text-rose-600 hover:border-rose-200 hover:bg-rose-50 transition-colors"
                >
                  업로드 취소
                </button>
              )}
            </div>
          )}

          {error && <div role="alert" className="text-xs text-rose-600 bg-rose-50 border border-rose-100 rounded-lg px-3 py-2">{error}</div>}
        </div>

        <div className="px-5 py-4 border-t border-neutral-100 flex justify-end gap-2">
          <button type="button" disabled={busy} onClick={() => !requestRef.current && onClose()} className="px-3 py-2 rounded-lg text-sm font-bold text-neutral-500 hover:bg-neutral-100 disabled:opacity-40">
            {creationUncertain || pendingImport ? "닫고 목록 확인" : "취소"}
          </button>
          <button
            onClick={tab === "basic" ? handleBasic : inspection || pendingImport ? handleConfirmImport : handleImport}
            disabled={busy || creationUncertain || name.trim().length < 2 || (tab === "import" && (!file || (!!inspection && !pendingImport && !selectedSourceId)))}
            data-world-action="primary"
            className="flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-bold disabled:opacity-40"
          >
            {busy ? <Loader2 size={15} className="animate-spin" /> : tab === "basic" ? <Plus size={15} /> : <Upload size={15} />}
            {tab === "basic" ? "생성" : importPhase === "registering" ? "등록 중…" : pendingImport ? "등록 결과 다시 확인" : inspection ? "선택한 월드 등록" : "업로드 후 검사"}
          </button>
        </div>
      </div>
    </WorldActionDialog>
  );
}
