"use client";

import { useState, useEffect, useCallback, useRef, useId, type DragEvent, type PointerEvent, type CSSProperties, type ReactNode } from "react";
import { Loader2, Upload, Download, Trash2, FileBox, Clock, Share2, Users, X, Eye, Pencil, HardDrive, RefreshCw, ArrowLeftRight, ArrowDown, ArrowUp, GripVertical, Folder, FolderOpen, FolderPlus, ChevronRight, FolderInput, CheckSquare, Square, Search } from "lucide-react";
import {
  getSchemTree,
  deleteSchematicAction,
  convertSchematicAction,
  createSchematicFolderAction,
  deleteSchematicFolderAction,
  moveSchematicsAction,
  deleteSchematicsAction,
  getSchemFolderTree,
  renameSchematicAction,
  shareSchematicAction,
  unshareSchematicAction,
  setSharePermAction,
  getMyShares,
  getSharedWithMe,
} from "@/app/actions/schematics";
import { formatBytes } from "@/lib/worldQuota";
import { useFileDrop } from "@/lib/useFileDrop";
import McAvatar from "./McAvatar";
import Toast from "./Toast";
import SchematicDialog from "./SchematicDialog";
import { useWorkspaceJump } from "./useWorkspaceJump";
import styles from "./SchematicsView.module.css";
import { normalizeSchematicItems, planSchematicMove } from "@/lib/schematicMove";
import { schematicUploadTargetKey, schematicUploadNameError } from "@/lib/schematicUpload";
import { SCHEMATIC_DRAG_TYPE, schematicDragKind, selectionRect, rectanglesIntersect, mergeSchematicSelection, isSchematicGroupSelected, isSchematicItemSelected, removeSchematicSelection, toggleSchematicGroup, schematicAncestorFolders, schematicRange, schematicFiles, visibleSchematicItems, type SelectionRect } from "@/lib/schematicSelection";

interface SchemFile {
  name: string; // basename
  path: string; // 루트 기준 상대경로(폴더 포함) — 작업 식별자
  bytes: number;
  mtime: number;
}
type SelItem = { path: string; isFolder: boolean };
type UploadJob = { id: number; file: File; ownerId?: string; targetPath?: string; name?: string; saveMode?: "version" };
type UploadFailure = { job: UploadJob; error: string; retryable: boolean; resultUnknown?: boolean; conflict?: boolean };
type UploadedFile = { name: string; path: string; ownerId?: string; isVersion: boolean };
const uploadTargetKey = (job: UploadJob) => schematicUploadTargetKey(job.name || job.file.name, job.targetPath, job.ownerId);
interface ShareGrant {
  granteeId: string;
  perm: string;
  name: string;
  uuid: string | null;
}
interface SharedFolder {
  ownerId: string;
  perm: string;
  canWrite: boolean;
  ownerName: string;
  ownerUuid: string | null;
  files: SchemFile[];
}

const UP_TARGET = "up"; // 상위 폴더 드롭 타깃 식별자(폴더 경로와 충돌 불가)

// 파일 탐색기(트리) 노드 — 서버 buildSchemTree 와 동일 형태.
type SchemTreeNode =
  | { type: "folder"; name: string; path: string; children: SchemTreeNode[] }
  | { type: "file"; name: string; path: string; bytes: number; mtime: number };

function treeItems(nodes: SchemTreeNode[]): SelItem[] {
  return nodes.flatMap(node => [{ path: node.path, isFolder: node.type === "folder" }, ...(node.type === "folder" ? treeItems(node.children) : [])]);
}

const rowActionSelector = "button, a, input, select, label, [data-row-action]";

function fmtDate(ms: number): string {
  try {
    return new Date(ms).toLocaleDateString("ko-KR", { year: "numeric", month: "short", day: "numeric" });
  } catch {
    return "—";
  }
}

function dlHref(relPath: string, ownerId?: string): string {
  const q = new URLSearchParams({ name: relPath });
  if (ownerId) q.set("owner", ownerId);
  return `/api/schematic/download?${q.toString()}`;
}

/** 변환 버튼 라벨(상대 포맷). .schem/.schematic → ".bp", .bp → ".schem". 변환 불가 시 null. */
function convertTargetLabel(name: string): string | null {
  const l = name.toLowerCase();
  if (l.endsWith(".schem") || l.endsWith(".schematic")) return "→ .bp";
  if (l.endsWith(".bp")) return "→ .schem";
  return null;
}

/** 상대경로의 폴더 부분(공유 평면 목록·드롭 검사용). 루트면 "". */
function folderOf(relPath: string): string {
  const i = relPath.lastIndexOf("/");
  return i >= 0 ? relPath.slice(0, i) : "";
}

/** 파일 한 줄(내 폴더 / 공유 폴더 공용). selectable=체크박스, onDragStart=드래그 이동(내 폴더만). */
function FileRow({ file, href, pathLabel, selectable, checked, onToggle, onDragStart, onDelete, deleting, onConvert, converting, convertLabel, actionDisabled }: {
  file: SchemFile; href: string; pathLabel?: string;
  selectable?: boolean; checked?: boolean; onToggle?: () => void; onDragStart?: (e: DragEvent) => void;
  onDelete?: () => void; deleting?: boolean;
  onConvert?: () => void; converting?: boolean; convertLabel?: string | null;
  actionDisabled?: boolean;
}) {
  return (
    <div draggable={!!onDragStart} onDragStart={onDragStart} className={`${styles.sharedFile} flex items-center gap-3 px-4 py-2.5 hover:bg-neutral-50`}>
      {selectable && (
        <button onClick={onToggle} className="shrink-0" title="선택">
          {checked ? <CheckSquare size={16} className="text-neutral-900" /> : <Square size={16} className="text-neutral-300 hover:text-neutral-500" />}
        </button>
      )}
      <FileBox size={16} className="text-neutral-400 shrink-0" />
      <div className="min-w-0 flex-1">
        <div className={`${styles.sharedName} font-medium text-neutral-900 truncate`} title={file.name}>{file.name}</div>
        <div className={`${styles.sharedMeta} text-neutral-500 truncate`}>
          {pathLabel ? <span className="text-neutral-400">📁 {pathLabel} · </span> : null}
          <span className="bc-stat-num">{formatBytes(file.bytes)}</span> · {fmtDate(file.mtime)}
        </div>
      </div>
      {onConvert && convertLabel && (
        <button
          onClick={onConvert}
          disabled={actionDisabled || converting}
          title={`${convertLabel} 형식으로 변환`}
          className="flex items-center gap-1 px-2.5 py-1.5 border border-neutral-200 enabled:hover:border-[#6d91b0] enabled:hover:bg-[#eaf3fb] enabled:hover:text-[#244d71] text-neutral-700 text-[11px] font-bold rounded-lg shrink-0 disabled:opacity-50"
        >
          {converting ? <Loader2 size={12} className="animate-spin" /> : <ArrowLeftRight size={12} />} {convertLabel}
        </button>
      )}
      <a href={href} draggable={false} className="flex items-center gap-1 px-2.5 py-1.5 border border-neutral-200 hover:border-[#6d91b0] hover:bg-[#eaf3fb] hover:text-[#244d71] text-neutral-700 text-[11px] font-bold rounded-lg shrink-0">
        <Download size={12} /> 다운로드
      </a>
      {onDelete && (
        <button
          onClick={onDelete}
          disabled={actionDisabled || deleting}
          data-danger
          aria-label={`${file.name} 삭제`}
          className="flex items-center gap-1 px-2.5 py-1.5 border border-rose-200 text-rose-600 enabled:hover:bg-[#fbe4df] enabled:hover:border-[#c47b70] enabled:hover:text-[#982f2d] text-[11px] font-bold rounded-lg shrink-0 disabled:opacity-50"
        >
          {deleting ? <Loader2 size={12} className="animate-spin" /> : <Trash2 size={12} />}
        </button>
      )}
    </div>
  );
}

export default function SchematicsView({ active = true }: { active?: boolean }) {
  const jumpTo = useWorkspaceJump(active);
  const jumpId = useId();
  const uploadAreaRef = useRef<HTMLDivElement>(null);
  const fileListRef = useRef<HTMLDivElement>(null);
  const selectionBarRef = useRef<HTMLDivElement>(null);
  const [tree, setTree] = useState<SchemTreeNode[]>([]); // 전체 중첩 트리
  const [expanded, setExpanded] = useState<Set<string>>(new Set()); // 펼쳐진 폴더 경로들
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const loadRequest = useRef<Promise<void> | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadOwner, setUploadOwner] = useState<string | null>(null); // 공유 폴더 업로드 중인 ownerId
  const [busy, setBusy] = useState<string | null>(null); // 삭제 중인 키
  const [converting, setConverting] = useState<string | null>(null); // 변환 중인 키
  const [renaming, setRenaming] = useState<string | null>(null); // 이름변경 중인 파일 경로
  const [renameDraft, setRenameDraft] = useState("");
  const [search, setSearch] = useState(""); // 파일명 검색 — 200개 한도까지 쌓이는 트리를 바로 찾기
  const [message, setMessage] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [limits, setLimits] = useState({ maxFiles: 200, maxBytes: 25 * 1024 * 1024 });
  const [quota, setQuota] = useState<{ usedBytes: number; totalBytes: number | null; state: string } | null>(null); // 월드 클라우드와 공동 풀
  const [err, setErr] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const folderUploadRef = useRef<HTMLInputElement | null>(null);
  const folderUploadTarget = useRef("");
  const uploadBatch = useRef(false);
  const uploadId = useRef(0);
  const [uploadFailures, setUploadFailures] = useState<UploadFailure[]>([]);
  const [uploadSummary, setUploadSummary] = useState<string | null>(null);
  const [uploadedFiles, setUploadedFiles] = useState<UploadedFile[]>([]);
  const [uploadProgress, setUploadProgress] = useState({ completed: 0, total: 0 });
  const [uploadConflict, setUploadConflict] = useState<UploadFailure | null>(null);
  const [uploadName, setUploadName] = useState("");
  const sharedUploadRef = useRef<HTMLInputElement>(null);
  const sharedUploadOwner = useRef<string | null>(null);
  const mutationRef = useRef(false);
  const [mutating, setMutating] = useState(false);

  // 다중 선택 / 이동 / 드래그앤드롭
  const [selected, setSelected] = useState<SelItem[]>([]);
  const selectionAnchor = useRef<SelItem | null>(null);
  const suppressSelectionClick = useRef(false);
  const pendingReveal = useRef<string | null>(null);
  const [focusedRow, setFocusedRow] = useState<string | null>(null);
  const [moveOpen, setMoveOpen] = useState(false);
  const [moveFolders, setMoveFolders] = useState<string[]>([]);
  const [moveDest, setMoveDest] = useState("");
  const [moving, setMoving] = useState(false);
  const movingRef = useRef(false);
  const [moveLoading, setMoveLoading] = useState(false);
  const dragItems = useRef<SelItem[]>([]);
  const [dragOver, setDragOver] = useState<string | null>(null); // 드롭 대상 강조(폴더 경로 또는 UP_TARGET)
  const [dragCount, setDragCount] = useState(0);
  const [marquee, setMarquee] = useState<SelectionRect | null>(null);
  const marqueeSession = useRef<{ pointerId: number; x: number; y: number; base: SelItem[]; additive: boolean; moved: boolean } | null>(null);

  // 공유
  const [myShares, setMyShares] = useState<ShareGrant[]>([]);
  const [sharedWithMe, setSharedWithMe] = useState<SharedFolder[]>([]);
  const [mySharesError, setMySharesError] = useState<string | null>(null);
  const [sharedWithMeError, setSharedWithMeError] = useState<string | null>(null);
  const [mySharesLoaded, setMySharesLoaded] = useState(false);
  const [shareNick, setShareNick] = useState("");
  const [sharePerm, setSharePerm] = useState<"view" | "edit">("view");
  const [sharing, setSharing] = useState(false);
  const [shareBusy, setShareBusy] = useState<string | null>(null); // 변경/해제 중 granteeId
  const [shareOpen, setShareOpen] = useState(false);

  const operationBlocked = moving || uploading || mutating || refreshing || !!busy || !!converting || !!renaming;
  const operationInFlight = () => movingRef.current || uploadBatch.current || mutationRef.current || loadRequest.current || uploading || !!busy || !!converting;
  const runMutation = async (operation: () => Promise<void>, allowRename = false) => {
    if (operationInFlight() || (renaming && !allowRename)) return;
    mutationRef.current = true;
    setMutating(true);
    setMessage(null);
    try { await operation(); }
    catch { setMessage({ type: "error", text: "작업 결과를 확인하지 못했습니다. 목록을 새로고침한 뒤 확인해주세요." }); }
    finally {
      mutationRef.current = false;
      setMutating(false);
      setBusy(null);
      setConverting(null);
    }
  };

  const load = useCallback(() => {
    if (loadRequest.current) return loadRequest.current;
    setRefreshing(true);
    const request = (async () => {
    const results = await Promise.allSettled([getSchemTree(), getMyShares(), getSharedWithMe()]);
    const mine = results[0].status === "fulfilled" ? results[0].value : null;
    const mineShares = results[1].status === "fulfilled" ? results[1].value : null;
    const shared = results[2].status === "fulfilled" ? results[2].value : null;
    if (mine?.success) {
      const nextTree = (mine.tree as SchemTreeNode[]) || [];
      setTree(nextTree);
      const available = new Set(treeItems(nextTree).map(item => `${item.isFolder}:${item.path}`));
      setSelected(previous => previous.filter(item => available.has(`${item.isFolder}:${item.path}`)));
      setRenaming(previous => previous && !available.has(`false:${previous}`) ? null : previous);
      setLimits({ maxFiles: mine.maxFiles, maxBytes: mine.maxBytes });
      setQuota(mine.quota ?? null);
      setErr(null);
    } else {
      setErr(mine?.error || "스키매틱을 불러오지 못했습니다. 연결을 확인하고 다시 시도해주세요.");
      setRenaming(null);
    }
    if (mineShares?.success) {
      setMyShares((mineShares.shares as ShareGrant[]) || []);
      setMySharesLoaded(true);
      setMySharesError(null);
    } else setMySharesError(mineShares?.error || "공유 권한을 불러오지 못했습니다.");
    if (shared?.success) {
      setSharedWithMe((shared.shares as SharedFolder[]) || []);
      setSharedWithMeError(null);
    } else setSharedWithMeError(shared?.error || "공유받은 저장소를 불러오지 못했습니다.");
    })().finally(() => {
      setLoading(false);
      setRefreshing(false);
      loadRequest.current = null;
    });
    loadRequest.current = request;
    return request;
  }, []);

  // A post-mutation refresh must not reuse a read started before that mutation.
  const reload = useCallback(async () => {
    const previous = loadRequest.current;
    if (previous) await previous;
    return load();
  }, [load]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    const bar = selectionBarRef.current;
    const workspace = bar?.closest("[data-workspace-scroll]");
    if (!active || !bar || !workspace) return;
    const headers = Array.from(workspace.querySelectorAll<HTMLElement>("[data-workspace-sticky]")).filter(element => element !== bar && !bar.contains(element) && element.closest("[data-workspace-scroll]") === workspace);
    const updateOffset = () => {
      const height = headers.reduce((total, element) => element.getClientRects().length ? Math.max(total, element.getBoundingClientRect().height + (parseFloat(getComputedStyle(element).top) || 0)) : total, 0);
      bar.style.setProperty("--selection-sticky-top", `${height + 8}px`);
    };
    updateOffset();
    const observer = new ResizeObserver(updateOffset);
    headers.forEach(element => observer.observe(element));
    return () => observer.disconnect();
  }, [active, loading]);

  useEffect(() => {
    if (!active || uploadConflict || moveOpen || !pendingReveal.current) return;
    const row = Array.from(fileListRef.current?.querySelectorAll<HTMLElement>("[data-schematic-row]") || []).find(element => element.dataset.schematicRow === pendingReveal.current);
    if (row) { pendingReveal.current = null; jumpTo(row); }
  }, [active, tree, expanded, jumpTo, uploadConflict, moveOpen]);

  const toggleExpand = (p: string) => {
    if (expanded.has(p) && renaming?.startsWith(`${p}/`)) setRenaming(null);
    setExpanded((s) => {
      const n = new Set(s);
      if (n.has(p)) n.delete(p);
      else n.add(p);
      return n;
    });
  };

  const changeSearch = (value: string) => {
    const nextQuery = value.trim().toLowerCase();
    if (renaming && (nextQuery
      ? !renaming.split("/").pop()!.toLowerCase().includes(nextQuery)
      : !visibleSchematicItems(tree, expanded).some(item => !item.isFolder && item.path === renaming))) setRenaming(null);
    setSearch(value);
  };

  // --- 선택 ---
  const q = search.trim().toLowerCase();
  const searchHits: Extract<SchemTreeNode, { type: "file" }>[] = [];
  if (q) {
    const walk = (nodes: SchemTreeNode[]) => { for (const node of nodes) { if (node.type === "folder") walk(node.children); else if (node.name.toLowerCase().includes(q)) searchHits.push(node); } };
    walk(tree);
  }
  const visibleItems = q ? searchHits.map(node => ({ path: node.path, isFolder: false })) : visibleSchematicItems(tree, expanded);
  const selectableFiles = q ? searchHits.map(node => ({ path: node.path, isFolder: false })) : schematicFiles(tree);
  const hiddenSelectionCount = selected.filter(item => !visibleItems.some(visible => visible.path === item.path && visible.isFolder === item.isFolder)).length;
  const isSelected = (path: string, isFolder: boolean) => isSchematicItemSelected(selected, { path, isFolder });
  const selectItem = (path: string, isFolder: boolean, modifiers: { shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean } = {}) => {
    if (operationBlocked) return;
    const item = { path, isFolder };
    if (modifiers.shiftKey) {
      const range = schematicRange(visibleItems, selectionAnchor.current, item);
      setSelected(previous => modifiers.ctrlKey || modifiers.metaKey ? mergeSchematicSelection(previous, range) : range);
      if (!selectionAnchor.current || !visibleItems.some(visible => visible.path === selectionAnchor.current?.path && visible.isFolder === selectionAnchor.current?.isFolder)) selectionAnchor.current = item;
      return;
    }
    selectionAnchor.current = item;
    setSelected((prev) => (isSchematicItemSelected(prev, item)
      ? removeSchematicSelection(prev, [item], tree)
      : [...prev, { path, isFolder }]));
  };
  const clearSel = () => { setSelected([]); selectionAnchor.current = null; };
  const selectFiles = (items: SelItem[]) => { if (!operationBlocked) { setSelected(previous => toggleSchematicGroup(previous, items, tree)); selectionAnchor.current = null; } };
  const allFolderPaths = treeItems(tree).filter(item => item.isFolder).map(item => item.path);
  const isInvalidDest = (folder: string) => !!planSchematicMove(selected, folder, allFolderPaths).error;

  const startMarquee = (event: PointerEvent<HTMLDivElement>) => {
    suppressSelectionClick.current = false;
    if (event.pointerType !== "mouse" || event.button !== 0 || operationBlocked) return;
    if ((event.target as Element).closest(rowActionSelector)) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const additive = event.ctrlKey || event.metaKey || event.shiftKey;
    marqueeSession.current = { pointerId: event.pointerId, x: event.clientX - bounds.left, y: event.clientY - bounds.top, base: additive ? selected : [], additive, moved: false };
  };
  const updateMarquee = (event: PointerEvent<HTMLDivElement>) => {
    const session = marqueeSession.current;
    if (!session || session.pointerId !== event.pointerId) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const box = selectionRect(session.x, session.y, Math.max(0, Math.min(bounds.width, event.clientX - bounds.left)), Math.max(0, Math.min(bounds.height, event.clientY - bounds.top)));
    if (!session.moved && Math.hypot(box.width, box.height) < 4) return;
    if (!session.moved) event.currentTarget.setPointerCapture(event.pointerId);
    session.moved = true;
    suppressSelectionClick.current = true;
    selectionAnchor.current = null;
    event.preventDefault();
    const hits: SelItem[] = [];
    event.currentTarget.querySelectorAll<HTMLElement>("[data-schematic-row]").forEach(row => {
      const rect = row.getBoundingClientRect();
      if (rectanglesIntersect(box, { left: rect.left - bounds.left, top: rect.top - bounds.top, width: rect.width, height: rect.height })) {
        hits.push({ path: row.dataset.schematicRow!, isFolder: row.dataset.folder === "true" });
      }
    });
    setMarquee(box);
    setSelected(mergeSchematicSelection(session.base, hits));
  };
  const endMarquee = (event: PointerEvent<HTMLDivElement>, cancelled = false) => {
    const session = marqueeSession.current;
    if (!session || session.pointerId !== event.pointerId) return;
    if (!cancelled && !session.moved && !session.additive && !(event.target as Element).closest("[data-schematic-row]")) clearSel();
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    marqueeSession.current = null;
    setMarquee(null);
  };

  // Keep the File and its original destination only for failed requests in this session.
  const revealUploadedFile = (saved: UploadedFile) => {
    if (saved.ownerId) return;
    setSearch("");
    setExpanded(previous => new Set([...previous, ...schematicAncestorFolders(folderOf(saved.path))]));
    setSelected([{ path: saved.path, isFolder: false }]);
    pendingReveal.current = saved.path;
  };
  const runUploadBatch = async (jobs: UploadJob[]) => {
    if (!jobs.length || operationInFlight() || renaming || (err && jobs.some(job => !job.ownerId))) return;
    uploadBatch.current = true;
    setUploading(true);
    setMessage(null);
    setUploadSummary(null);
    setUploadedFiles([]);
    setUploadProgress({ completed: 0, total: jobs.length });
    const failuresByTarget = new Map<string, UploadFailure>();
    const savedFiles: UploadedFile[] = [];
    let succeeded = 0;
    try {
      for (const [index, job] of jobs.entries()) {
        const targetKey = uploadTargetKey(job);
        setUploadOwner(job.ownerId || null);
        if (!/\.(schem|schematic|bp)$/i.test(job.file.name)) {
          failuresByTarget.set(targetKey, { job, error: ".schem · .schematic · .bp 파일만 업로드할 수 있습니다. 파일 형식을 확인해주세요.", retryable: false });
        } else {
          try {
            const fd = new FormData();
            fd.append("file", job.file);
            if (job.name) fd.append("name", job.name);
            if (job.saveMode) fd.append("saveMode", job.saveMode);
            const params = new URLSearchParams();
            if (job.ownerId) params.set("owner", job.ownerId);
            else if (job.targetPath) params.set("path", job.targetPath);
            const qs = params.toString();
            const response = await fetch(`/api/schematic/upload${qs ? `?${qs}` : ""}`, { method: "POST", body: fd });
            const result = await response.json();
            if (response.ok && result.success) {
              succeeded++;
              const savedName = typeof result.name === "string" ? result.name : job.name || job.file.name;
              const savedPath = typeof result.path === "string" ? result.path : !job.ownerId && job.targetPath ? `${job.targetPath}/${savedName}` : savedName;
              savedFiles.push({ name: savedName, path: savedPath, ownerId: job.ownerId, isVersion: result.savedAsVersion === true || job.saveMode === "version" });
              // A later success for the same API destination supersedes its earlier failed bytes.
              failuresByTarget.delete(targetKey);
            } else if (response.status === 409 && (result.code === "FILE_EXISTS" || result.code === "REPLACEMENT_DISABLED")) {
              failuresByTarget.set(targetKey, { job, error: result.error || "같은 이름의 파일이 있습니다.", retryable: false, conflict: true });
            } else if (response.status >= 500) {
              failuresByTarget.set(targetKey, { job, error: job.saveMode === "version" ? "새 버전의 저장 여부와 파일 이름을 확인하지 못했습니다. 목록을 새로고침해 최근 추가된 파일을 확인해주세요. 일괄 재시도에는 포함하지 않습니다." : "서버 오류로 저장 여부를 확인할 수 없습니다. 목록을 새로고침해 파일을 확인해주세요. 일괄 재시도에는 포함하지 않습니다.", retryable: false, resultUnknown: true });
            } else failuresByTarget.set(targetKey, { job, error: result.error || "업로드에 실패했습니다.", retryable: true });
          } catch {
            failuresByTarget.set(targetKey, { job, error: job.saveMode === "version" ? "응답이 끊겨 새 버전의 저장 여부와 파일 이름을 확인하지 못했습니다. 목록을 새로고침해 최근 추가된 파일을 확인해주세요. 일괄 재시도에는 포함하지 않습니다." : "응답이 끊겨 파일이 저장되었는지 알 수 없습니다. 목록을 새로고침해 확인해주세요. 일괄 재시도에는 포함하지 않습니다.", retryable: false, resultUnknown: true });
          }
        }
        setUploadProgress({ completed: index + 1, total: jobs.length });
      }
      const failures = [...failuresByTarget.values()];
      const attempted = new Set(jobs.map(uploadTargetKey));
      setUploadFailures(previous => [...previous.filter(failure => !attempted.has(uploadTargetKey(failure.job))), ...failures]);
      const unknownCount = failures.filter(failure => failure.resultUnknown).length;
      const conflictCount = failures.filter(failure => failure.conflict).length;
      const failedCount = failures.length - unknownCount - conflictCount;
      const summary = `${jobs.length}개 중 ${succeeded}개 업로드 완료${failedCount ? ` · ${failedCount}개 실패` : ""}${conflictCount ? ` · ${conflictCount}개 이름 중복 확인 필요` : ""}${unknownCount ? ` · ${unknownCount}개 저장 여부 확인 필요` : ""}${attempted.size < jobs.length ? " · 같은 저장 위치는 마지막 결과로 표시합니다." : ""}`;
      setUploadSummary(summary);
      setUploadedFiles(savedFiles);
      setMessage({ type: failures.length ? "error" : "success", text: failures.length ? `${summary}. 아래 업로드 결과를 확인해주세요.` : summary });
      const lastVersion = [...savedFiles].reverse().find(saved => saved.isVersion && !saved.ownerId);
      if (lastVersion) revealUploadedFile(lastVersion);
      await reload();
    } finally {
      uploadBatch.current = false;
      setUploading(false);
      setUploadOwner(null);
    }
  };

  // Native drops and shared uploads use the same lock and retain the original destination on retry.
  const handleUploadFiles = (files: File[], targetPath?: string, ownerId?: string) => {
    return runUploadBatch(files.map(file => ({ id: ++uploadId.current, file, targetPath, ownerId })));
  };
  const openUploadConflict = (failure: UploadFailure) => {
    setUploadConflict(failure);
    setUploadName((failure.job.name || failure.job.file.name).replace(/(\.[^.]+)$/, " (복사본)$1"));
  };
  const resolveUploadConflict = async (asVersion: boolean) => {
    if (!uploadConflict || operationInFlight()) return;
    const previous = uploadConflict.job;
    if (err && !previous.ownerId) return;
    if (!asVersion && schematicUploadNameError(previous.file.name, uploadName)) return;
    setUploadFailures(failures => failures.filter(failure => uploadTargetKey(failure.job) !== uploadTargetKey(previous)));
    await runUploadBatch([{ ...previous, name: asVersion ? previous.name : uploadName.trim(), saveMode: asVersion ? "version" : undefined }]);
    setUploadConflict(null);
  };
  const { dragging: fileDragging, dropProps: fileDropProps } = useFileDrop(handleUploadFiles, operationBlocked || !!err);

  const handleDelete = async (relPath: string, ownerId?: string) => {
    if (operationInFlight() || renaming) return;
    if (!confirm(`${relPath.split("/").pop()} 을(를) 삭제하시겠습니까? (되돌릴 수 없음)`)) return;
    await runMutation(async () => {
      setBusy(`${ownerId || ""}|${relPath}`);
      const res = await deleteSchematicAction(relPath, ownerId);
      if (res.success) { setMessage({ type: "success", text: res.message || "삭제했습니다." }); await reload(); }
      else setMessage({ type: "error", text: res.error || "삭제에 실패했습니다." });
    });
  };

  // 파일 이름 변경(본인 트리 전용, 확장자 유지). Enter 확정 / Escape 취소.
  const handleRename = async (relPath: string) => {
    if (operationInFlight()) return;
    const base = renameDraft.trim();
    if (!base) { setRenaming(null); return; }
    await runMutation(async () => {
      setBusy(`|${relPath}`);
      const res = await renameSchematicAction(relPath, base);
      if (res.success) {
        setMessage({ type: "success", text: res.message || "이름을 변경했습니다." });
        setRenaming(null);
        await reload();
      } else setMessage({ type: "error", text: res.error || "이름 변경에 실패했습니다." });
    }, true);
  };

  const handleConvert = async (relPath: string, ownerId?: string) => {
    await runMutation(async () => {
      setConverting(`${ownerId || ""}|${relPath}`);
      const res = await convertSchematicAction(relPath, ownerId);
      if (res.success) { setMessage({ type: "success", text: res.message || "변환했습니다." }); await reload(); }
      else setMessage({ type: "error", text: res.error || "변환에 실패했습니다." });
    });
  };

  const handleNewFolder = async (parent = "") => {
    if (operationInFlight() || renaming) return;
    const name = prompt("새 폴더 이름");
    if (!name || !name.trim()) return;
    await runMutation(async () => {
      const res = await createSchematicFolderAction(parent, name.trim());
      if (res.success) { setMessage({ type: "success", text: res.message || "폴더를 만들었습니다." }); await reload(); }
      else setMessage({ type: "error", text: res.error || "폴더 생성에 실패했습니다." });
    });
  };

  const handleDeleteFolder = async (fullPath: string, displayName: string) => {
    if (operationInFlight() || renaming) return;
    if (!confirm(`'${displayName}' 폴더와 그 안의 모든 파일을 삭제하시겠습니까? (되돌릴 수 없음)`)) return;
    await runMutation(async () => {
      setBusy(`folder|${fullPath}`);
      const res = await deleteSchematicFolderAction(fullPath);
      if (res.success) { setMessage({ type: "success", text: res.message || "폴더를 삭제했습니다." }); await reload(); }
      else setMessage({ type: "error", text: res.error || "폴더 삭제에 실패했습니다." });
    });
  };

  // --- 이동(모달 + 드래그앤드롭) ---
  const openMoveModal = async (items?: SelItem[]) => {
    if ((items ?? selected).length === 0 || operationInFlight() || renaming) return;
    if (items) setSelected(items);
    setMoveDest("");
    setMessage(null);
    setMoveOpen(true);
    setMoveLoading(true);
    setMoveFolders([]);
    try {
      const res = await getSchemFolderTree();
      setMoveFolders(res.success ? res.folders : []);
      if (!res.success) setMessage({ type: "error", text: res.error || "대상 폴더를 불러오지 못했습니다." });
    } catch { setMessage({ type: "error", text: "대상 폴더를 불러오지 못했습니다." }); }
    finally { setMoveLoading(false); }
  };
  const doMove = async (dest: string, items?: SelItem[]) => {
    if (operationInFlight() || renaming) return;
    const plan = planSchematicMove(items ?? selected, dest, allFolderPaths);
    if (plan.error) { setMessage({ type: "error", text: plan.error }); return; }
    movingRef.current = true;
    setMoving(true);
    setMessage(null);
    try {
      const res = await moveSchematicsAction(plan.items, dest);
      if (res.success) {
        const failures = res.errors || [];
        setMessage({ type: failures.length ? "error" : "success", text: `${res.message || "이동했습니다."} 저장 위치: ${dest || "루트"}${failures.length ? ` · ${failures.join(" · ")}` : ""}` });
        if (dest) setExpanded(previous => new Set([...previous, ...schematicAncestorFolders(dest)]));
        setSearch("");
        pendingReveal.current = dest || plan.items[0]?.path.split("/").pop() || null;
        if (!failures.length) { clearSel(); setMoveOpen(false); }
      } else {
        setMessage({ type: "error", text: res.error || "이동에 실패했습니다." });
      }
      await reload();
    } catch { setMessage({ type: "error", text: "이동 결과를 확인하지 못했습니다. 목록을 새로고침한 뒤 확인해주세요." }); }
    finally {
      movingRef.current = false;
      setMoving(false);
    }
  };
  const handleBulkDelete = async () => {
    if (selected.length === 0 || operationInFlight() || renaming) return;
    const payload = normalizeSchematicItems(selected);
    if (!confirm(`${payload.length}개 항목을 삭제하시겠습니까? (선택한 폴더 안 파일도 모두 삭제 · 되돌릴 수 없음)`)) return;
    await runMutation(async () => {
      setSelected(payload);
      try {
        const res = await deleteSchematicsAction(payload);
        if (res.success) {
          const partial = typeof res.deleted === "number" && res.deleted < payload.length;
          setMessage({ type: partial ? "error" : "success", text: res.message || (partial ? "일부 항목을 삭제하지 못했습니다." : "삭제했습니다.") });
        } else setMessage({ type: "error", text: res.error || "삭제에 실패했습니다." });
      } finally {
        // Refresh prunes only paths actually removed, keeping failed items selected for retry.
        await reload();
      }
    });
  };
  const onDragStartItem = (e: DragEvent, item: SelItem) => {
    e.stopPropagation();
    if (operationInFlight() || renaming || !(e.target as Element).closest("[data-schematic-drag-handle]")) { e.preventDefault(); return; }
    const inSel = selected.some((s) => s.isFolder === item.isFolder && s.path === item.path);
    dragItems.current = inSel && selected.length > 0 ? selected : [item];
    if (!inSel) setSelected([item]);
    setDragCount(dragItems.current.length);
    suppressSelectionClick.current = true;
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData(SCHEMATIC_DRAG_TYPE, "move");
    const row = e.currentTarget.closest<HTMLElement>("[data-schematic-row]");
    if (row) e.dataTransfer.setDragImage?.(row, 24, 20);
  };
  const endInternalDrag = () => {
    dragItems.current = [];
    setDragOver(null);
    setDragCount(0);
  };
  const onDragOverFolder = (event: DragEvent, destFolder: string) => {
    const kind = schematicDragKind(Array.from(event.dataTransfer.types));
    if (!kind) return;
    event.preventDefault();
    event.stopPropagation();
    const invalid = kind === "internal"
      ? operationInFlight() || !!renaming || !dragItems.current.length || !!planSchematicMove(dragItems.current, destFolder, allFolderPaths).error
      : operationInFlight() || !!renaming || !!err;
    event.dataTransfer.dropEffect = invalid ? "none" : kind === "files" ? "copy" : "move";
    setDragOver(invalid ? null : destFolder || UP_TARGET);
  };
  const onDropTo = (event: DragEvent, destFolder: string) => {
    const kind = schematicDragKind(Array.from(event.dataTransfer.types));
    if (!kind) return;
    event.preventDefault();
    event.stopPropagation();
    setDragOver(null);
    if (kind === "files") {
      void handleUploadFiles(Array.from(event.dataTransfer.files), destFolder);
      return;
    }
    const items = dragItems.current;
    endInternalDrag();
    if (items.length === 0) return;
    void doMove(destFolder, items);
  };

  const handleShare = async () => {
    const nick = shareNick.trim();
    if (!nick || sharing || shareBusy) return;
    setSharing(true);
    setMessage(null);
    try {
      const res = await shareSchematicAction(nick, sharePerm);
      if (res.success) {
        setMessage({ type: "success", text: res.message || "공유했습니다." });
        setShareNick("");
        await reload();
      } else setMessage({ type: "error", text: res.error || "공유에 실패했습니다." });
    } catch { setMessage({ type: "error", text: "공유 결과를 확인하지 못했습니다. 잠시 후 다시 확인해주세요." }); }
    finally { setSharing(false); }
  };

  const handleSetPerm = async (granteeId: string, perm: "view" | "edit") => {
    setShareBusy(granteeId);
    setMessage(null);
    try {
      const res = await setSharePermAction(granteeId, perm);
      if (res.success) { setMessage({ type: "success", text: "공유 권한을 변경했습니다." }); await reload(); }
      else setMessage({ type: "error", text: res.error || "권한 변경에 실패했습니다." });
    } catch { setMessage({ type: "error", text: "공유 권한을 변경하지 못했습니다. 잠시 후 다시 확인해주세요." }); }
    finally { setShareBusy(null); }
  };

  const handleUnshare = async (granteeId: string, name: string) => {
    if (!confirm(`${name} 님과의 공유를 해제하시겠습니까?`)) return;
    setShareBusy(granteeId);
    setMessage(null);
    try {
      const res = await unshareSchematicAction(granteeId);
      if (res.success) {
        setMessage({ type: "success", text: res.message || "공유를 해제했습니다." });
        await reload();
      } else setMessage({ type: "error", text: res.error || "해제에 실패했습니다." });
    } catch { setMessage({ type: "error", text: "공유 해제 결과를 확인하지 못했습니다. 잠시 후 다시 확인해주세요." }); }
    finally { setShareBusy(null); }
  };

  if (loading) {
    // 블록셀 스켈레톤 — 헤더/게이지/파일 목록 자리를 그대로 잡아 로드 후 점프를 없앤다.
    return (
      <div className="p-5 md:p-8 space-y-4" role="status" aria-label="스키매틱을 불러오는 중">
        <div className="flex items-center justify-between gap-3">
          <div className="bc-skeleton h-9 w-52 rounded-xl" />
          <div className="bc-skeleton h-8 w-24 rounded-lg" />
        </div>
        <div className="bc-skeleton h-14 rounded-2xl" />
        <div className="bc-skeleton h-10 rounded-xl" />
        <div className="space-y-1.5">
          <div className="bc-skeleton h-12 rounded-xl" />
          <div className="bc-skeleton h-12 rounded-xl" />
          <div className="bc-skeleton h-12 rounded-xl" />
        </div>
      </div>
    );
  }

  // 행 선택과 폴더 펼치기는 분리한다. 드래그 중에는 행의 위치를 애니메이션하지 않는다.
  const renderNode = (node: SchemTreeNode, depth: number): ReactNode => {
    const pad = 8 + depth * 18;
    const folder = node.type === "folder";
    const sel = isSelected(node.path, folder);
    const rowProps = {
      "data-schematic-row": node.path,
      "data-folder": String(folder),
      "data-selected": String(sel),
      "data-uploaded": String(!folder && uploadedFiles.some(saved => !saved.ownerId && saved.path === node.path)),
      tabIndex: focusedRow && visibleItems.some(item => item.path === focusedRow) ? focusedRow === node.path ? 0 : -1 : visibleItems[0]?.path === node.path ? 0 : -1,
      onFocus: () => setFocusedRow(node.path),
      role: "group",
      "aria-label": `${node.name}, ${folder ? "폴더" : "파일"}${sel ? ", 선택됨" : ""}`,
      draggable: false,
      onClick: (event: React.MouseEvent<HTMLDivElement>) => {
        if (!operationBlocked && !(event.target as Element).closest(rowActionSelector)) selectItem(node.path, folder, event);
      },
      onKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => {
        if (event.target !== event.currentTarget || operationBlocked) return;
        if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
          event.preventDefault();
          const rows = Array.from(fileListRef.current?.querySelectorAll<HTMLElement>("[data-schematic-row]") || []);
          const index = rows.indexOf(event.currentTarget);
          const next = event.key === "Home" ? 0 : event.key === "End" ? rows.length - 1 : Math.max(0, Math.min(rows.length - 1, index + (event.key === "ArrowDown" ? 1 : -1)));
          rows[next]?.focus();
          return;
        }
        if (folder && (event.key === "ArrowRight" || event.key === "ArrowLeft")) {
          event.preventDefault();
          if (expanded.has(node.path) !== (event.key === "ArrowRight")) toggleExpand(node.path);
          return;
        }
        if (event.key === " " || event.key === "Enter") { event.preventDefault(); selectItem(node.path, folder, event); }
      },
      style: { paddingLeft: pad, "--row-indent": `${pad}px` } as CSSProperties,
      className: styles.row,
    };
    const selectionButton = (
      <button type="button" aria-label={`${node.name} 선택${sel ? " 해제" : ""}`} aria-pressed={sel} disabled={operationBlocked} onClick={event => selectItem(node.path, folder, event)} className={styles.selectButton}>
        {sel ? <CheckSquare size={20} /> : <Square size={20} />}
      </button>
    );
    const dragHandle = (
      <button type="button" data-schematic-drag-handle draggable={!operationBlocked} disabled={operationBlocked} className={styles.dragHandle} title="끌어서 이동 · 클릭하면 이동 폴더 선택" aria-label={`${node.name} 이동`} onDragStart={event => onDragStartItem(event, { path: node.path, isFolder: folder })} onDragEnd={endInternalDrag} onClick={() => openMoveModal(selected.some(item => item.path === node.path && item.isFolder === folder) ? selected : [{ path: node.path, isFolder: folder }])}><GripVertical size={19} /></button>
    );
    if (node.type === "folder") {
      const open = expanded.has(node.path);
      const delKey = `folder|${node.path}`;
      const count = node.children.length;
      const nestedFiles = schematicFiles(node.children);
      const filesSelected = isSchematicGroupSelected(selected, nestedFiles);
      return (
        <div key={`d:${node.path}`}>
          <div
            {...rowProps}
            data-drop={dragOver === node.path}
            onDragOver={(event) => onDragOverFolder(event, node.path)}
            onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragOver(null); }}
            onDrop={(event) => onDropTo(event, node.path)}
          >
            {dragHandle}
            <button type="button" aria-expanded={open} aria-label={`${node.name} ${open ? "접기" : "펼치기"}`} onClick={() => toggleExpand(node.path)} className={styles.folderToggle}>
              <ChevronRight size={15} className={open ? "rotate-90" : ""} />
              {open ? <FolderOpen size={20} className="text-amber-600" /> : <Folder size={20} className="text-amber-600" />}
            </button>
            <span className={styles.rowName}><span title={node.name}>{node.name}</span><span className={styles.rowMeta}>{nestedFiles.length}개 파일 · 하위 폴더 포함</span></span>
            <span className={styles.rowActions}>
              <button type="button" className={styles.folderFilesButton} aria-label={`${node.name} 안 파일 ${nestedFiles.length}개 ${filesSelected ? "선택 해제" : "추가 선택"}`} aria-pressed={filesSelected} title="하위 폴더의 파일도 포함합니다. 다른 항목의 선택은 유지합니다." disabled={operationBlocked || !nestedFiles.length} onClick={() => selectFiles(nestedFiles)}><CheckSquare size={15} /> 파일 {nestedFiles.length}개 {filesSelected ? "해제" : "선택"}</button>
              <button type="button" title="이 폴더에 업로드" aria-label={`${node.name}에 업로드`} disabled={operationBlocked} onClick={() => { folderUploadTarget.current = node.path; folderUploadRef.current?.click(); }}><Upload size={16} /></button>
              <button type="button" title="새 하위 폴더" aria-label={`${node.name} 안에 새 폴더`} disabled={operationBlocked} onClick={() => handleNewFolder(node.path)}><FolderPlus size={16} /></button>
              <button type="button" title="폴더 삭제(안의 파일까지)" aria-label={`${node.name} 폴더 삭제`} data-danger onClick={() => handleDeleteFolder(node.path, node.name)} disabled={operationBlocked}>
                {busy === delKey ? <Loader2 size={16} className="animate-spin" /> : <Trash2 size={16} />}
              </button>
            </span>
            {selectionButton}
          </div>
          {open && (count === 0 ? <div style={{ paddingLeft: pad + 22 }} className={styles.hint}>비어 있는 폴더입니다.</div> : node.children.map(child => renderNode(child, depth + 1)))}
        </div>
      );
    }
    // 파일 리프
    const cvt = convertTargetLabel(node.name);
    const delKey = `|${node.path}`;
    const ext = node.name.toLowerCase().endsWith(".bp") ? "BP" : "SCHEM";
    const isRenaming = renaming === node.path;
    const parentPath = node.path.includes("/") ? node.path.slice(0, node.path.lastIndexOf("/")) : "";
    return (
      <div
        key={`f:${node.path}`}
        {...rowProps}
      >
        {dragHandle}
        <FileBox size={20} className="shrink-0 text-neutral-500" />
        {isRenaming ? (
          <input
            autoFocus
            value={renameDraft}
            onChange={(e) => setRenameDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "Enter") { e.preventDefault(); void handleRename(node.path); }
              if (e.key === "Escape" && !operationInFlight()) setRenaming(null);
            }}
            onClick={(e) => e.stopPropagation()}
            maxLength={80}
            aria-label={`${node.name} 새 이름`}
            placeholder="새 이름 (확장자 제외)"
            className="min-w-0 min-h-[44px] flex-1 text-[15px] text-neutral-800 border border-neutral-300 rounded-md px-2 py-1 focus:outline-none focus:border-[#315f89]"
          />
        ) : (
          <span className={styles.rowName}>
            <span title={node.name}>{node.name}</span>
            <span className={styles.rowMeta}><span className={styles.fileType}>{ext}</span><span>{formatBytes(node.bytes)}</span>{search.trim() && parentPath && <span className="truncate">{parentPath}/</span>}</span>
          </span>
        )}
        <span className={styles.rowActions}>
          {isRenaming ? (
            <>
            <button type="button" title="이름 저장 (Enter)" aria-label="이름 저장" onClick={() => handleRename(node.path)} disabled={moving || uploading || mutating || !!busy || !!converting}>
              {busy === delKey ? <Loader2 size={16} className="animate-spin" /> : <CheckSquare size={16} />}
              저장
            </button>
            <button type="button" aria-label="이름 변경 취소" onClick={() => setRenaming(null)} disabled={moving || uploading || mutating || !!busy || !!converting}><X size={16} /> 취소</button>
            </>
          ) : (
            <button
              title="이름 변경"
              type="button"
              aria-label={`${node.name} 이름 변경`}
              disabled={operationBlocked}
              onClick={() => {
                setRenaming(node.path);
                setRenameDraft(node.name.replace(/\.(schem|schematic|bp)$/i, ""));
              }}
            >
              <Pencil size={16} />
            </button>
          )}
          {cvt && (
            <button type="button" title={`${cvt} 형식으로 변환`} onClick={() => handleConvert(node.path)} disabled={operationBlocked}>
              {converting === delKey ? <Loader2 size={15} className="animate-spin" /> : <ArrowLeftRight size={15} />} {cvt}
            </button>
          )}
          <a href={dlHref(node.path)} draggable={false} title="다운로드" aria-label={`${node.name} 다운로드`}><Download size={16} /></a>
          <button type="button" title="삭제" aria-label={`${node.name} 삭제`} data-danger onClick={() => handleDelete(node.path)} disabled={operationBlocked}>
            {busy === delKey ? <Loader2 size={16} className="animate-spin" /> : <Trash2 size={16} />}
          </button>
        </span>
        {selectionButton}
      </div>
    );
  };

  const hasLongList = visibleItems.length > 8;
  const fileGroupSelected = isSchematicGroupSelected(selected, selectableFiles);
  const fileGroupButton = <button type="button" onClick={() => selectFiles(selectableFiles)} disabled={operationBlocked || !selectableFiles.length} aria-pressed={fileGroupSelected} title="다른 항목의 선택은 유지합니다. 다시 누르면 이 파일들만 해제합니다." className={styles.button}>{q ? "검색 결과" : "전체 파일"} {selectableFiles.length}개 {fileGroupSelected ? "해제" : "선택"}</button>;

  const uploadResults = ((uploadSummary || uploadFailures.length > 0 || uploadedFiles.length > 0) && <section className={styles.uploadResult} aria-label="업로드 결과">
              <div className={styles.failureActions}>{uploadSummary && <p role="status">{uploadSummary}</p>}<button type="button" className={styles.button} disabled={uploading} onClick={() => { setUploadFailures([]); setUploadSummary(null); setUploadedFiles([]); }}>기록 닫기</button></div>
              {uploadedFiles.length > 0 && <ul aria-label="저장된 파일">{uploadedFiles.map(saved => <li data-upload-success key={`${saved.ownerId || "mine"}:${saved.path}`}><strong>{saved.name}{saved.isVersion && " · 새 버전"}</strong><span>저장 위치: {saved.ownerId ? `${sharedWithMe.find(folder => folder.ownerId === saved.ownerId)?.ownerName || "공유받은 저장소"} / ` : "내 저장소 / "}{saved.path}</span>{!saved.ownerId && <button type="button" className={styles.button} disabled={operationBlocked || !!err} onClick={() => revealUploadedFile(saved)}>이 파일 보기</button>}</li>)}</ul>}
              {uploadFailures.length > 0 && <>
                <div className={styles.failureActions}><strong>확인이 필요한 파일 {uploadFailures.length}개</strong>
                  <button type="button" className={styles.button} disabled={operationBlocked || !uploadFailures.some(failure => failure.retryable && (!err || failure.job.ownerId))} onClick={() => void runUploadBatch(uploadFailures.filter(failure => failure.retryable && (!err || failure.job.ownerId)).map(failure => failure.job))}>실패한 파일만 재시도</button>
                  {uploadFailures.some(failure => failure.resultUnknown) && <button type="button" className={styles.button} disabled={operationBlocked} onClick={() => void reload()}>목록 새로고침</button>}
                </div>
                <ul>{uploadFailures.map(failure => { const { job, error, resultUnknown, conflict } = failure; return <li data-upload-failure key={job.id}><strong>{job.name || job.file.name}{resultUnknown && " · 저장 여부 확인 필요"}</strong><span>저장 위치: {job.ownerId ? `${sharedWithMe.find(folder => folder.ownerId === job.ownerId)?.ownerName || "공유받은 저장소"} / 루트` : job.targetPath || "내 저장소 / 루트"}</span><p>{error}</p>{conflict && <div className={styles.failureActions}><button type="button" className={styles.button} disabled={operationBlocked || (!!err && !job.ownerId)} onClick={() => openUploadConflict(failure)}>저장 방법 선택</button><button type="button" className={styles.button} disabled={operationBlocked} onClick={() => setUploadFailures(previous => previous.filter(item => item.job.id !== job.id))}>이 파일 건너뛰기</button></div>}</li>; })}</ul>
              </>}
            </section>);

  return (
    <div className={`${styles.view} p-5 md:p-8`}>
      <div className={styles.heading}>
        <div>
          <h2 className="text-sm font-bold text-neutral-900 flex items-center gap-1.5">
            <FileBox size={16} className="text-neutral-500" /> 스키매틱 클라우드
          </h2>
          <p>.schem · .schematic · .bp 파일을 관리합니다.</p>
        </div>
        <div className={styles.headerActions}>
          <button type="button" className={styles.iconButton} aria-label="스키매틱 목록 새로고침" title="목록 새로고침" disabled={operationBlocked} onClick={() => void reload()}><RefreshCw size={16} className={refreshing ? "animate-spin" : ""} /></button>
          <button type="button" className={styles.button} onClick={() => { setMessage(null); setShareOpen(true); }}><Share2 size={16} /> 공유 관리</button>
        </div>
      </div>
      <input ref={inputRef} type="file" accept=".schem,.schematic,.bp" multiple className="hidden" disabled={operationBlocked || !!err} onChange={(event) => { const files = Array.from(event.target.files || []); if (files.length) void handleUploadFiles(files); event.target.value = ""; }} />
      <input ref={folderUploadRef} type="file" accept=".schem,.schematic,.bp" multiple className="hidden" disabled={operationBlocked || !!err} onChange={(event) => { const files = Array.from(event.target.files || []); if (files.length) void handleUploadFiles(files, folderUploadTarget.current); event.target.value = ""; }} />
      <input ref={sharedUploadRef} type="file" accept=".schem,.schematic,.bp" multiple className="hidden" disabled={operationBlocked || !!sharedWithMeError} onChange={event => { const files = Array.from(event.target.files || []); const owner = sharedUploadOwner.current; if (files.length && owner) void handleUploadFiles(files, undefined, owner); event.target.value = ""; }} />

      <details className={styles.storageDetails}>
        <summary><HardDrive size={15} /> 저장 용량·보관 안내{quota && <span>{formatBytes(quota.usedBytes)} / {quota.totalBytes === null ? "무제한" : formatBytes(quota.totalBytes)}</span>}</summary>
        <p className={styles.hint}><Clock size={13} className="inline" /> 90일 미접속 시 자동 삭제됩니다. 최대 {limits.maxFiles}개 · 파일당 {formatBytes(limits.maxBytes)}까지 저장할 수 있습니다.</p>
      {quota && (
        <div className="rounded-2xl border border-neutral-200 bg-white px-4 py-3">
          <div className="flex items-center justify-between gap-2 mb-1.5">
            <span className="flex items-center gap-1.5 text-xs font-medium text-neutral-600">
              <HardDrive size={13} /> 월드·스키매틱 공용 용량
            </span>
            <span className="text-[10px] font-bold text-neutral-400">
              <span className="bc-stat-num text-neutral-900">{formatBytes(quota.usedBytes)}</span>
              <span className="mx-0.5 text-neutral-300">/</span>
              {quota.totalBytes === null ? "무제한" : <span className="bc-stat-num">{formatBytes(quota.totalBytes)}</span>}
            </span>
          </div>
          {quota.totalBytes !== null && (() => {
            const p = Math.min(100, Math.max(0, (quota.usedBytes / quota.totalBytes) * 100));
            return (
              <div className="relative h-1 rounded-full bg-[#E9E6DC] overflow-hidden" role="presentation">
                <div className="absolute inset-y-0 left-0 bg-[#1E2022]" style={{ width: `${Math.min(p, 85)}%` }} />
                {p > 85 && <div className="absolute inset-y-0 bg-[#FF424D]" style={{ left: "85%", width: `${p - 85}%` }} />}
                <div className="absolute inset-y-0 left-[85%] w-px bg-white/70" aria-hidden />
              </div>
            );
          })()}
          <div className="mt-1 text-[10px] text-neutral-400">월드 클라우드와 공동 풀입니다.</div>
        </div>
      )}
      </details>

      {/* 액션 결과는 우하단 공용 토스트 — 트리 하단에서 작업해도 결과가 보인다 */}
      <Toast message={message} onClose={() => setMessage(null)} active={active} />

      {err ? (
        <div className="text-center p-10 bg-neutral-50 border border-dashed border-neutral-200 rounded-2xl">
          <FileBox className="mx-auto text-neutral-300 mb-2" size={28} />
          <p className="text-sm text-neutral-500" role="alert">{err}</p>
          <button type="button" className={styles.button} disabled={refreshing} onClick={() => void reload()}>{refreshing ? "다시 불러오는 중…" : "목록 다시 불러오기"}</button>
        </div>
      ) : (
        <>
          {/* 내 스키매틱 — 폴더 내비게이션 + 다중선택/이동/드래그 */}
          <div className="space-y-2">
            <div className={styles.toolbar}>
              {/* 루트 라벨 = 루트로 이동 드롭 타깃(항목을 여기에 끌어다 놓으면 최상위로) */}
              <div
                onDragOver={(event) => onDragOverFolder(event, "")}
                onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragOver(null); }}
                onDrop={(event) => onDropTo(event, "")}
                data-drop={dragOver === UP_TARGET}
                className={styles.rootDrop}
              >
                <FolderOpen size={15} className="text-amber-500 shrink-0" /> 루트
                <span className="text-xs font-normal text-neutral-500 ml-1 hidden sm:inline">최상위로 이동할 때 여기에 놓으세요</span>
              </div>
              <div className={styles.toolbarActions}>
                {/* 파일명 검색 — 폴더 펼치기 없이 바로 찾기(200개 한도 트리) */}
                <div className="relative">
                  <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-neutral-400 pointer-events-none" />
                  <input
                    value={search}
                    onChange={(e) => changeSearch(e.target.value)}
                    placeholder="파일 검색"
                    aria-label="스키매틱 검색"
                    className="w-32 sm:w-44 pl-7 pr-6 py-1.5 rounded-full border border-neutral-200 bg-white text-xs text-neutral-700 placeholder:text-neutral-400 focus:outline-none focus:border-black"
                  />
                  {search && (
                    <button type="button" onClick={() => changeSearch("")} aria-label="검색 지우기" className="absolute right-2 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-neutral-700">
                      <X size={12} />
                    </button>
                  )}
                </div>
                <button type="button" onClick={() => handleNewFolder("")} disabled={operationBlocked} className={styles.button}>
                  <FolderPlus size={16} /> 새 폴더
                </button>
              </div>
            </div>

            {/* 파일 드래그앤드롭 업로드 존 (현재 폴더로) — 드래그 중엔 잉크 보더 + 웜 칩 점등 */}
            <div
              ref={uploadAreaRef}
              id={`${jumpId}-upload`}
              tabIndex={-1}
              {...fileDropProps}
              onDragOverCapture={event => { if (schematicDragKind(Array.from(event.dataTransfer.types)) === "files") { event.preventDefault(); if (operationInFlight() || renaming || err) event.dataTransfer.dropEffect = "none"; } }}
              onDropCapture={event => { if (schematicDragKind(Array.from(event.dataTransfer.types)) === "files") event.preventDefault(); }}
              className={styles.uploadZone}
              data-active={fileDragging}
              aria-busy={uploading}
            >
              {uploading ? <Loader2 size={30} className={`${styles.uploadIcon} animate-spin`} /> : <Upload size={30} className={styles.uploadIcon} />}
              <div className={styles.uploadCopy}><strong>{uploading ? `업로드 중 ${uploadProgress.completed}/${uploadProgress.total}` : fileDragging ? "여기에 놓으면 업로드됩니다" : "스키매틱 파일 업로드"}</strong><p>.schem · .schematic · .bp 파일을 끌어 놓거나 선택하세요. 루트에 저장됩니다.</p></div>
              <button type="button" onClick={() => inputRef.current?.click()} disabled={operationBlocked || !!err} className={`${styles.button} ${styles.primary}`}>파일 선택</button>
            </div>
            {hasLongList && <div className={styles.jumpLinks}><button type="button" className={styles.jumpButton} aria-controls={`${jumpId}-files`} onClick={() => jumpTo(fileListRef.current, { align: "start" })}>파일 목록으로 <ArrowDown size={14} /></button></div>}

            {uploadResults}

              {selected.length > 0 && <div className={styles.groupSelection}>{fileGroupButton}<span>다른 선택은 유지합니다.</span></div>}
              <div ref={selectionBarRef} data-workspace-sticky={selected.length ? "schematic-selection" : undefined} data-has-selection={selected.length > 0} className={styles.selectionBar}>
                <div className={styles.selectionStatus} role="status"><strong>{normalizeSchematicItems(selected).length}개 선택</strong>{selected.some(item => item.isFolder) && <span>폴더 안 파일 {schematicFiles(tree).filter(item => isSchematicItemSelected(selected, item)).length}개 포함</span>}{hiddenSelectionCount > 0 && <span>접힌 폴더·검색 밖 {hiddenSelectionCount}개 포함</span>}</div>
                <div className={styles.selectionButtons}>
                {!selected.length && fileGroupButton}
                {selected.length > 0 && <><button type="button" onClick={() => openMoveModal()} disabled={operationBlocked} className={styles.button}>
                  {moving ? <Loader2 size={15} className="animate-spin" /> : <FolderInput size={15} />} {moving ? "이동 중" : "이동"}
                </button>
                <button type="button" onClick={handleBulkDelete} disabled={operationBlocked || !selected.length} className={styles.button} data-danger>
                  <Trash2 size={12} /> 삭제
                </button>
                <button type="button" onClick={clearSel} disabled={operationBlocked} className={styles.button}>선택 해제</button></>}
                {dragCount > 0 && <div className={styles.rootDrop} data-drop={dragOver === UP_TARGET} onDragOver={event => onDragOverFolder(event, "")} onDragLeave={() => setDragOver(null)} onDrop={event => onDropTo(event, "")}><FolderOpen size={15} /> 루트에 놓기</div>}
                </div>
                <p id={`${jumpId}-selection-help`} className={styles.selectionHelp}><span className={styles.desktopSelectionHelp}>↑↓로 행 이동 · ←→로 폴더 접기·펼치기 · Space로 선택<br />Shift 클릭으로 범위 선택 · 행을 끌면 영역 선택 · 왼쪽 손잡이는 이동</span><span className={styles.mobileSelectionHelp}>체크로 선택한 뒤 이동하세요. 폴더 체크는 그 안의 파일도 포함합니다.</span></p>
              </div>

            <div ref={fileListRef} id={`${jumpId}-files`} tabIndex={-1} className={styles.fileList} onPointerDown={startMarquee} onPointerMove={updateMarquee} onPointerUp={event => endMarquee(event)} onPointerCancel={event => endMarquee(event, true)} onLostPointerCapture={event => endMarquee(event, true)} onClickCapture={event => { if (suppressSelectionClick.current) { event.preventDefault(); event.stopPropagation(); suppressSelectionClick.current = false; } }} onKeyDownCapture={() => { suppressSelectionClick.current = false; }} onDragEnd={endInternalDrag} aria-label="내 스키매틱 목록" aria-describedby={`${jumpId}-selection-help`} aria-busy={moving}>
            {tree.length === 0 ? (
              <div className="text-center p-8">
                <FileBox className="mx-auto text-neutral-300 mb-2" size={28} />
                <p className="text-sm text-neutral-500">저장된 스키매틱이 없습니다.</p>
                <p className="text-xs text-neutral-400 mt-1">파일을 업로드하거나 새 폴더를 만드세요. 위 점선 영역에 끌어다 놓아도 됩니다.</p>
              </div>
            ) : q ? (
              /* 검색 결과 — 트리 평탄화 매칭(파일명), 각 행에 경로 캡션 */
              <div>
                {searchHits.length === 0 ? (
                  <div className="py-6 text-center text-xs text-neutral-500">‘{search.trim()}’ 에 해당하는 파일이 없습니다.</div>
                ) : (
                  searchHits.map((n) => renderNode(n, 0))
                )}
              </div>
            ) : (
              /* 파일 탐색기 트리 — 폴더 클릭=제자리 펼침/접힘(하위 폴더·파일이 들여쓰기로 보임) */
              <div>
                {tree.map((n) => renderNode(n, 0))}
              </div>
            )}
            {marquee && <div className={styles.marquee} style={marquee} aria-hidden="true" />}
            </div>
            {hasLongList && <div className={styles.jumpLinks}><button type="button" className={styles.jumpButton} aria-controls={`${jumpId}-upload`} onClick={() => jumpTo(uploadAreaRef.current, { align: "start" })}><ArrowUp size={14} /> 파일 업로드로</button></div>}
            <p className={styles.hint} role="status">{dragCount ? `${dragCount}개 항목을 이동할 폴더 또는 ‘루트’에 놓으세요.` : "폴더 체크는 폴더째 선택합니다. 그 안의 파일을 해제하면 폴더째 선택이 풀리고 나머지 파일만 선택됩니다."}</p>
            {/* 클라우드 = 인게임 개인 스키매틱 폴더 그 자체(FAWE per-player 동기화) — 별도 다운로드 없이 인게임에서 바로 쓴다 */}
            <p className="text-[11px] text-neutral-500 px-1">
              ⛏️ 이 클라우드는 <b>인게임 스키매틱 폴더와 실시간으로 같습니다.</b> 인게임에서{" "}
              <code className="px-1 py-px rounded bg-[#F1EFE8] text-neutral-700 font-mono text-[10px]">{"//schem load 파일이름"}</code> 으로 바로 불러오고,{" "}
              <code className="px-1 py-px rounded bg-[#F1EFE8] text-neutral-700 font-mono text-[10px]">{"//schem save 이름"}</code> 으로 저장하면 여기에도 나타나요.
              (폴더 안 파일은 <code className="px-1 py-px rounded bg-[#F1EFE8] text-neutral-700 font-mono text-[10px]">폴더명/파일명</code>, 확장자는 생략 가능)
            </p>
          </div>

        </>
      )}
      {err && uploadResults}

          <section className={styles.shareSummary}>
            <div><h3>내 스키매틱 공유</h3><p>{mySharesError ? "공유 상태를 확인하지 못했습니다." : myShares.length ? `${myShares.length}명과 공유 중입니다.` : "아직 공유한 사용자가 없습니다."} 공유 범위는 내 저장소 전체입니다.</p></div>
            <button type="button" className={styles.button} onClick={() => { setMessage(null); setShareOpen(true); }}><Share2 size={16} /> 공유 관리</button>
          </section>
          {active && shareOpen && (
            <SchematicDialog title="스키매틱 공유 관리" onClose={() => setShareOpen(false)} busy={sharing || !!shareBusy}>
              <p>내 스키매틱 저장소 전체를 공유합니다. 하위 폴더와 앞으로 추가할 파일도 포함됩니다.</p>
              <p className={styles.hint}>보기는 다운로드, 편집은 업로드·삭제·변환·폴더 생성을 허용합니다. 공유하면 상대방에게 바로 권한이 부여됩니다.</p>
              <form className={styles.shareForm} onSubmit={event => { event.preventDefault(); if (!sharing && !shareBusy) void handleShare(); }}>
                <label>공유할 마인크래프트 닉네임
                  <input data-dialog-autofocus value={shareNick} onChange={event => setShareNick(event.target.value)} placeholder="닉네임 입력" disabled={sharing || !!shareBusy} autoComplete="off" />
                </label>
                <label>공유 권한
                  <select value={sharePerm} disabled={sharing || !!shareBusy} onChange={event => setSharePerm(event.target.value as "view" | "edit")}><option value="view">보기 · 다운로드</option><option value="edit">편집 · 업로드와 삭제</option></select>
                </label>
                <button type="submit" disabled={sharing || !!shareBusy || !shareNick.trim()} className={`${styles.button} ${styles.primary}`}>{sharing ? <Loader2 size={16} className="animate-spin" /> : <Share2 size={16} />} 공유하기</button>
              </form>
              <div className={styles.shareList}>
                <h4 className="font-semibold">{mySharesError ? mySharesLoaded ? "마지막으로 확인한 공유 목록" : "공유 목록 확인 필요" : `공유 중인 사용자 ${myShares.length}명`}</h4>
                {mySharesError && <div className={styles.feedback} data-error="true"><p role="alert">{mySharesError} 실제 공유 권한이 해제된 것은 아닙니다.{mySharesLoaded && " 아래 목록은 마지막으로 확인한 정보입니다."}</p><button type="button" className={styles.button} disabled={refreshing || sharing || !!shareBusy} onClick={() => void reload()}>{refreshing ? "확인 중…" : "공유 목록 다시 불러오기"}</button></div>}
                {!mySharesError && myShares.length === 0 && <p className={styles.hint}>닉네임을 입력해 함께 사용할 사람을 추가하세요.</p>}
                {myShares.map(share => (
                  <div key={share.granteeId} className={styles.shareRow}>
                    <McAvatar id={share.uuid} name={share.name} size={28} />
                    <span className={styles.shareName}>{share.name}</span>
                    <div className={styles.sharePermissions} role="group" aria-label={`${share.name} 공유 권한`}>
                      <button type="button" aria-pressed={share.perm === "view"} disabled={sharing || !!shareBusy} onClick={() => { if (share.perm !== "view") void handleSetPerm(share.granteeId, "view"); }}><Eye size={14} /> 보기</button>
                      <button type="button" aria-pressed={share.perm === "edit"} disabled={sharing || !!shareBusy} onClick={() => { if (share.perm !== "edit") void handleSetPerm(share.granteeId, "edit"); }}><Pencil size={14} /> 편집</button>
                    </div>
                    <button type="button" className={styles.iconButton} disabled={sharing || !!shareBusy} aria-label={`${share.name} 공유 해제`} title="공유 해제" data-danger onClick={() => handleUnshare(share.granteeId, share.name)}>{shareBusy === share.granteeId ? <Loader2 size={16} className="animate-spin" /> : <X size={16} />}</button>
                  </div>
                ))}
              </div>
              {message && <p className={styles.feedback} data-error={message.type === "error"} role={message.type === "error" ? "alert" : "status"}>{message.text}</p>}
            </SchematicDialog>
          )}

          {/* 공유받은 스키매틱 (폴더 포함 전체 파일) */}
          {sharedWithMeError && <div className={styles.feedback} data-error="true"><p role="alert">{sharedWithMeError}{sharedWithMe.length > 0 && " 아래 목록은 마지막으로 확인한 정보입니다."}</p><button type="button" className={styles.button} disabled={refreshing} onClick={() => void reload()}>{refreshing ? "확인 중…" : "공유받은 목록 다시 불러오기"}</button></div>}
          {sharedWithMe.length > 0 && (
            <div className="space-y-3">
              <div>
                <h3 className="text-sm font-bold text-neutral-900 flex items-center gap-1.5">
                  <Users size={15} className="text-neutral-500" /> 공유받은 스키매틱
                </h3>
              </div>
              {sharedWithMe.map((folder) => (
                <div key={folder.ownerId} className="bg-white rounded-2xl border border-neutral-200 overflow-hidden">
                  <div className="flex items-center gap-2.5 px-4 py-2.5 bg-neutral-50 border-b border-neutral-100">
                    <McAvatar id={folder.ownerUuid} name={folder.ownerName} size={22} />
                    <div className="min-w-0 flex-1 text-sm font-bold text-neutral-800 truncate">{folder.ownerName}</div>
                    <span className={`flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold ${folder.canWrite ? "bg-amber-100 text-amber-700" : "bg-neutral-200 text-neutral-600"}`}>
                      {folder.canWrite ? <Pencil size={10} /> : <Eye size={10} />} {folder.canWrite ? "편집" : "보기"}
                    </span>
                    {folder.canWrite && (
                      <button type="button" aria-label={`${folder.ownerName} 공유 저장소에 업로드`} disabled={operationBlocked || !!sharedWithMeError} className={`${styles.button} ${styles.primary}`} onClick={() => { sharedUploadOwner.current = folder.ownerId; sharedUploadRef.current?.click(); }}>
                        {uploadOwner === folder.ownerId ? <Loader2 size={11} className="animate-spin" /> : <Upload size={11} />}
                        업로드
                      </button>
                    )}
                  </div>
                  {folder.files.length === 0 ? (
                    <p className="text-xs text-neutral-400 px-4 py-4 text-center">이 폴더에 저장된 스키매틱이 없습니다.</p>
                  ) : (
                    <div className="divide-y divide-neutral-100">
                      {folder.files.map((f) => (
                        <FileRow
                          key={f.path}
                          file={f}
                          href={dlHref(f.path, folder.ownerId)}
                          pathLabel={folderOf(f.path) || undefined}
                          onDelete={folder.canWrite ? () => handleDelete(f.path, folder.ownerId) : undefined}
                          deleting={busy === `${folder.ownerId}|${f.path}`}
                          onConvert={folder.canWrite ? () => handleConvert(f.path, folder.ownerId) : undefined}
                          converting={converting === `${folder.ownerId}|${f.path}`}
                          convertLabel={folder.canWrite ? convertTargetLabel(f.name) : null}
                          actionDisabled={operationBlocked || !!sharedWithMeError}
                        />
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

      {active && uploadConflict && (
        <SchematicDialog title="같은 이름의 파일이 있습니다" onClose={() => setUploadConflict(null)} busy={uploading}>
          <p><strong>{uploadConflict.job.name || uploadConflict.job.file.name}</strong></p>
          <p className={styles.hint}>저장 위치: {uploadConflict.job.ownerId ? `${sharedWithMe.find(folder => folder.ownerId === uploadConflict.job.ownerId)?.ownerName || "공유받은 저장소"} / 루트` : uploadConflict.job.targetPath || "내 저장소 / 루트"}</p>
          <p className={styles.hint}>기존 파일은 그대로 둡니다. 새 버전으로 저장하면 고유한 이름의 파일이 같은 폴더에 추가됩니다.</p>
          {err && !uploadConflict.job.ownerId && <div className={styles.feedback} data-error="true"><p role="alert">내 파일 목록을 먼저 다시 불러와주세요. 충돌 파일 정보는 유지됩니다.</p><button type="button" className={styles.button} disabled={refreshing || uploading} onClick={() => void reload()}>목록 새로고침</button></div>}
          <div className={styles.conflictVersion}>
            <button data-dialog-autofocus type="button" className={`${styles.button} ${styles.primary}`} disabled={operationBlocked || (!!err && !uploadConflict.job.ownerId)} onClick={() => void resolveUploadConflict(true)}>새 버전으로 저장</button>
            <p className={styles.hint}>원본과 새 파일을 모두 보관하며 새 파일만큼 저장 용량을 사용합니다.</p>
          </div>
          <form className={styles.conflictForm} onSubmit={event => { event.preventDefault(); void resolveUploadConflict(false); }}>
            <label>직접 이름 지정<input value={uploadName} onChange={event => setUploadName(event.target.value)} onKeyDown={event => { if (event.key === "Enter" && (event.nativeEvent.isComposing || event.keyCode === 229)) event.preventDefault(); }} maxLength={100} disabled={uploading} aria-invalid={!!schematicUploadNameError(uploadConflict.job.file.name, uploadName)} /></label>
            <p className={styles.hint}>확장자는 그대로 두세요.</p>
            {schematicUploadNameError(uploadConflict.job.file.name, uploadName) && <p className={styles.hint} role="status">{schematicUploadNameError(uploadConflict.job.file.name, uploadName)}</p>}
            <button type="submit" className={styles.button} disabled={operationBlocked || (!!err && !uploadConflict.job.ownerId) || !!schematicUploadNameError(uploadConflict.job.file.name, uploadName)}>새 이름으로 저장</button>
          </form>
          <div className={styles.dialogFooter}><button type="button" className={styles.button} disabled={uploading} onClick={() => { setUploadFailures(previous => previous.filter(item => item.job.id !== uploadConflict.job.id)); setUploadConflict(null); }}>이 파일 건너뛰기</button></div>
        </SchematicDialog>
      )}

      {active && moveOpen && (
        <SchematicDialog title={`${selected.length}개 항목 이동`} onClose={() => setMoveOpen(false)} busy={moving}>
          <p>이동할 폴더를 선택하세요. 같은 위치나 선택한 폴더 안으로는 이동할 수 없습니다.</p>
          {moveLoading ? <p className={styles.feedback} role="status">대상 폴더를 불러오는 중...</p> : (
            <div className={styles.moveFolders}>
              {["", ...moveFolders].map(folder => {
                const reason = planSchematicMove(selected, folder, allFolderPaths).error;
                return <button type="button" key={folder || "__root"} disabled={!!reason || moving} title={reason || folder || "루트"} aria-pressed={moveDest === folder} onClick={() => setMoveDest(folder)} style={{ paddingLeft: 10 + (folder ? folder.split("/").length : 0) * 14 }}><Folder size={17} /><span className="min-w-0 truncate">{folder || "루트"}</span></button>;
              })}
            </div>
          )}
          {message && <p className={styles.feedback} data-error={message.type === "error"} role={message.type === "error" ? "alert" : "status"}>{message.text}</p>}
          <div className={styles.dialogFooter}>
            <button type="button" onClick={() => setMoveOpen(false)} disabled={moving} className={styles.button}>취소</button>
            <button type="button" onClick={() => doMove(moveDest)} disabled={operationBlocked || moveLoading || isInvalidDest(moveDest)} className={`${styles.button} ${styles.primary}`}>{moving ? <Loader2 size={16} className="animate-spin" /> : <FolderInput size={16} />} {moving ? "이동 중..." : "여기로 이동"}</button>
          </div>
        </SchematicDialog>
      )}
    </div>
  );
}
