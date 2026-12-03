"use client";

import { useState, useEffect, useMemo, useRef } from "react";
import { Loader2, Upload, X, FileBox, Boxes, HardDrive, Image as ImageIcon, CheckCircle2, ShieldAlert, Cloud, RotateCcw, RotateCw, Undo2, Plus, Pencil } from "lucide-react";
import { listMyCloudBlueprints } from "@/app/actions/gallery";
import { formatBytes } from "@/lib/worldQuota";
import { useFileDrop } from "@/lib/useFileDrop";
import { BLUEPRINT_MIN_PAID_PRICE } from "@/lib/blueprintPricing";

type Tab = "upload" | "cloud";
type CloudFile = { path: string; name: string; bytes: number; ext: string };

/** 수정 모드로 열 때 넘기는 기존 게시물 값. 없으면(undefined) 새 게시물 공유 모드. */
export interface GalleryEditTarget {
  id: string;
  title: string;
  description: string | null;
  tags: string[];
  price: number;
  ext: string;
  coverUrl: string | null;
  coverRotate: number;
  images: string[];
}

const MAX_IMAGES = 6; // 서버 GALLERY_MAX_IMAGES 와 같은 값
const MAX_IMAGE_BYTES = 8 * 1024 * 1024; // 서버 GALLERY_MAX_IMAGE_BYTES 와 같은 값

function extOf(name: string): ".bp" | ".schem" | null {
  const l = name.toLowerCase();
  if (l.endsWith(".bp")) return ".bp";
  if (l.endsWith(".schem")) return ".schem";
  return null;
}

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const IEND = [0x49, 0x45, 0x4e, 0x44];
function indexOfSeq(hay: Uint8Array, needle: number[], from: number): number {
  outer: for (let i = from; i <= hay.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
}
/**
 * .bp 버퍼에서 Axiom 내장 PNG 표지를 잘라 Blob URL 로 (모달 미리보기용). 없으면 null. 서버 lib/blueprintThumb 와 동일 로직.
 * ⚠ 잘라낸 PNG 는 상하가 뒤집혀 있다(이유는 lib/blueprintThumb 헤더 주석). 서버는 sharp flip() 으로 굽고,
 *   여기선 미리보기라 CSS scaleY(-1) 로 되돌린다 — 게시 후 실제 표지와 같은 방향으로 보이게.
 *   회전을 함께 걸 때는 `rotate(각) scaleY(-1)` 순서(=뒤집고 나서 회전)로 서버 파이프라인과 맞춘다.
 */
function carveBpThumbUrl(buf: ArrayBuffer): string | null {
  const u8 = new Uint8Array(buf);
  const start = indexOfSeq(u8, PNG_SIG, 0);
  if (start < 0) return null;
  const iend = indexOfSeq(u8, IEND, start);
  if (iend < 0) return null;
  const end = iend + 8; // IEND(4) + CRC(4)
  if (end > u8.length) return null;
  return URL.createObjectURL(new Blob([u8.slice(start, end)], { type: "image/png" }));
}

/** 회전 버튼 한 쌍 — 표지 방향 교정(0/90/180/270). */
function RotateButtons({ rotate, onChange, disabled }: { rotate: number; onChange: (v: number) => void; disabled?: boolean }) {
  const turn = (delta: number) => onChange((((rotate + delta) % 360) + 360) % 360);
  return (
    <div className="flex items-center gap-1">
      <button
        type="button"
        onClick={() => turn(-90)}
        disabled={disabled}
        title="왼쪽으로 90° 회전"
        className="p-1.5 rounded-lg border border-neutral-200 bg-white text-neutral-500 hover:border-black hover:text-black disabled:opacity-40"
      >
        <RotateCcw size={13} />
      </button>
      <button
        type="button"
        onClick={() => turn(90)}
        disabled={disabled}
        title="오른쪽으로 90° 회전"
        className="p-1.5 rounded-lg border border-neutral-200 bg-white text-neutral-500 hover:border-black hover:text-black disabled:opacity-40"
      >
        <RotateCw size={13} />
      </button>
      <span className="text-[10px] font-bold text-neutral-400 tabular-nums w-8">{rotate}°</span>
    </div>
  );
}

export default function GalleryUploadModal({
  onClose,
  onPublished,
  edit,
}: {
  onClose: () => void;
  /** 게시/수정 성공 시 게시물 id. */
  onPublished: (id: string) => void;
  /** 주어지면 수정 모드(파일은 그대로 두고 메타·사진만 갱신). */
  edit?: GalleryEditTarget;
}) {
  const isEdit = !!edit;
  const [tab, setTab] = useState<Tab>("upload");
  const [title, setTitle] = useState(edit?.title ?? "");
  const [description, setDescription] = useState(edit?.description ?? "");
  const [tags, setTags] = useState((edit?.tags ?? []).join(", "));
  const [price, setPrice] = useState(edit && edit.price > 0 ? String(edit.price) : ""); // 판매가(코인). 빈값/0 = 무료.

  const [file, setFile] = useState<File | null>(null); // upload 탭
  const [cloudFiles, setCloudFiles] = useState<CloudFile[]>([]);
  const [cloudErr, setCloudErr] = useState<string | null>(null);
  const [cloudLoading, setCloudLoading] = useState(false);
  const [cloudSel, setCloudSel] = useState<string>(""); // 선택한 클라우드 파일 path

  const [cover, setCover] = useState<File | null>(null); // 직접 올린 표지(.schem 필수 · .bp 는 선택 override)
  const coverPreview = useMemo(() => cover ? URL.createObjectURL(cover) : null, [cover]);
  const [bpPreview, setBpPreview] = useState<{ file: File; url: string | null } | null>(null);
  const bpThumbUrl = !isEdit && tab === "upload" && bpPreview?.file === file ? bpPreview.url : null; // .bp 내장 Axiom 표지 미리보기
  // 표지 추출 전용 .bp(수정 모드) — 인게임에서 각도를 다시 잡아 저장한 블루프린트에서 썸네일만 가져온다.
  const [coverBp, setCoverBp] = useState<File | null>(null);
  const [coverBpThumbUrl, setCoverBpThumbUrl] = useState<string | null>(null);
  const [rotate, setRotate] = useState(edit?.coverRotate ?? 0); // 표지 회전각(0/90/180/270)
  const [resetCover, setResetCover] = useState(false); // 수정 모드 .bp — 내장 표지로 되돌리기

  const [keepImages, setKeepImages] = useState<string[]>(edit?.images ?? []); // 유지할 기존 사진(수정 모드)
  const [newImages, setNewImages] = useState<File[]>([]); // 새로 추가할 사진
  // 미리보기 Blob URL 은 파일 목록에서 곧바로 파생시키고(상태 아님), 목록이 바뀌거나 모달이 닫힐 때 해제한다.
  const newImagePreviews = useMemo(() => newImages.map((f) => URL.createObjectURL(f)), [newImages]);
  useEffect(() => () => newImagePreviews.forEach((u) => URL.revokeObjectURL(u)), [newImagePreviews]);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errNonce, setErrNonce] = useState(0);
  // 모든 검증/제출 오류는 이 헬퍼로 띄운다 — 도킹된 알림이 nonce 변화로 remount 되어
  // 같은 오류가 반복돼도(예: 제목 없이 재제출) 다시 흔들리고 스크린리더가 재-공지된다.
  // (오류 '해제'는 흔들면 안 되므로 setError(null) 그대로 사용.)
  const showError = (m: string) => { setError(m); setErrNonce((n) => n + 1); };
  const fileRef = useRef<HTMLInputElement | null>(null);

  // 현재 선택된 파일의 확장자(표지 요구사항 판단). 수정 모드는 기존 게시물의 확장자 고정.
  const selectedExt: ".bp" | ".schem" | null = isEdit
    ? (edit!.ext === ".bp" ? ".bp" : ".schem")
    : tab === "upload" ? (file ? extOf(file.name) : null) : (cloudSel ? extOf(cloudSel) : null);
  // .schem 은 내장 미리보기가 없어 표지가 필수 — 수정 모드에선 이미 표지가 있으므로 다시 요구하지 않는다.
  const coverRequired = selectedExt === ".schem" && !isEdit;
  const imageCount = keepImages.length + newImages.length;

  const openCloud = () => {
    setTab("cloud");
    if (cloudFiles.length > 0 || cloudLoading) return;
    setCloudLoading(true);
    setCloudErr(null);
    listMyCloudBlueprints().then((r) => {
      if (r.success) setCloudFiles(r.files as CloudFile[]);
      else setCloudErr(r.error || "클라우드 파일을 불러오지 못했습니다.");
    }).catch(() => setCloudErr("클라우드 파일을 불러오지 못했습니다."))
      .finally(() => setCloudLoading(false));
  };

  useEffect(() => () => { if (coverPreview) URL.revokeObjectURL(coverPreview); }, [coverPreview]);

  // File ownership prevents stale asynchronous thumbnails from replacing a new selection.
  useEffect(() => {
    let url: string | null = null;
    let cancelled = false;
    if (!isEdit && file && extOf(file.name) === ".bp") {
      file.arrayBuffer().then((buffer) => {
        if (cancelled) return;
        url = carveBpThumbUrl(buffer);
        setBpPreview({ file, url });
      }).catch(() => { if (!cancelled) setBpPreview({ file, url: null }); });
    }
    return () => { cancelled = true; if (url) URL.revokeObjectURL(url); };
  }, [file, isEdit]);

  /** 표지용 .bp 선택 → 내장 썸네일을 클라에서 잘라 미리보기(서버도 같은 썸네일을 뽑는다). 파일 자체는 게시물에 저장되지 않는다. */
  const pickCoverBp = async (f: File | null) => {
    if (!f) return;
    if (extOf(f.name) !== ".bp") return showError("Axiom 블루프린트(.bp) 파일을 올려주세요.");
    setError(null);
    setCover(null);
    setResetCover(false);
    setCoverBp(f);
    try {
      setCoverBpThumbUrl(carveBpThumbUrl(await f.arrayBuffer()));
    } catch {
      setCoverBpThumbUrl(null);
    }
  };
  const clearCoverBp = () => {
    setCoverBp(null);
    setCoverBpThumbUrl((u) => { if (u) URL.revokeObjectURL(u); return null; });
  };

  // 파일 선택(클릭/드롭 공용) — .bp/.schem 만 허용.
  const pickFile = (f: File | null) => {
    if (f && !extOf(f.name)) {
      showError(".bp / .schem 파일만 올릴 수 있습니다.");
      return;
    }
    setError(null);
    setFile(f);
  };
  const { dragging, dropProps } = useFileDrop((files) => pickFile(files[0]));

  /** 추가 사진 고르기 — 장수·용량 상한을 클라에서 먼저 걸러 서버 왕복을 아낀다. */
  const pickImages = (list: FileList | null) => {
    if (!list || !list.length) return;
    const picked = Array.from(list);
    if (picked.some((f) => f.size > MAX_IMAGE_BYTES)) return showError("사진 1장당 최대 8MB까지 올릴 수 있습니다.");
    const room = MAX_IMAGES - imageCount;
    if (room <= 0) return showError(`사진은 최대 ${MAX_IMAGES}장까지 첨부할 수 있습니다.`);
    setError(null);
    setNewImages((prev) => [...prev, ...picked.slice(0, room)]);
    if (picked.length > room) showError(`사진은 최대 ${MAX_IMAGES}장까지 첨부할 수 있어 ${room}장만 추가했습니다.`);
  };

  // 표지 미리보기에 걸 회전 — 새로 가져온 그림(이미지 업로드·.bp 추출)은 절대각,
  // 기존 표지는 이미 옛 각도가 구워져 있으므로 차이각만 돈다(서버와 동일한 분기).
  const freshCover = !!cover || !!coverBp;
  const previewRotate = isEdit && !freshCover ? (((rotate - (edit!.coverRotate || 0)) % 360) + 360) % 360 : rotate;

  const submit = async () => {
    setError(null);
    if (!title.trim()) return showError("제목을 입력해주세요.");
    if (!isEdit) {
      if (tab === "upload" && !file) return showError("공유할 .bp / .schem 파일을 선택해주세요.");
      if (tab === "cloud" && !cloudSel) return showError("내 클라우드에서 파일을 선택해주세요.");
      if (!selectedExt) return showError("갤러리는 .bp / .schem 파일만 공유할 수 있습니다.");
      if (coverRequired && !cover) return showError(".schem 은 내장 미리보기가 없어 표지 이미지를 직접 올려야 합니다.");
    }
    // 판매가 검증(서버와 동일 임계값) — 유료(>0)는 최소 BLUEPRINT_MIN_PAID_PRICE 코인. 서버 왕복 없이 즉시 안내.
    const priceNum = Math.max(0, Math.floor(Number(price) || 0));
    if (priceNum > 0 && priceNum < BLUEPRINT_MIN_PAID_PRICE)
      return showError(`유료로 판매하려면 판매가를 최소 ${BLUEPRINT_MIN_PAID_PRICE}코인 이상으로 설정해주세요.`);

    setSubmitting(true);
    try {
      const fd = new FormData();
      fd.append("title", title.trim());
      fd.append("description", description.trim());
      fd.append("tags", tags);
      fd.append("price", String(priceNum));
      fd.append("coverRotate", String(rotate));
      for (const img of newImages) fd.append("images", img);

      if (isEdit) {
        fd.append("id", edit!.id);
        fd.append("keepImages", JSON.stringify(keepImages));
        if (resetCover) fd.append("resetCover", "1");
        if (cover) fd.append("cover", cover);
        if (coverBp) fd.append("coverBp", coverBp); // 썸네일만 뽑고 서버가 파일은 버린다
      } else {
        fd.append("source", tab);
        if (tab === "upload" && file) fd.append("file", file);
        if (tab === "cloud") fd.append("cloudPath", cloudSel);
        if (cover) fd.append("cover", cover); // .bp 도 직접 올린 표지가 있으면 그것을 쓴다
      }

      const r = await fetch(isEdit ? "/api/gallery/update" : "/api/gallery/upload", { method: "POST", body: fd });
      const j = await r.json();
      if (r.ok && j.success) {
        onPublished(j.id);
      } else {
        showError(j.error || (isEdit ? "수정에 실패했습니다." : "공유에 실패했습니다."));
        setSubmitting(false);
      }
    } catch {
      showError("업로드 중 오류가 발생했습니다.");
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => !submitting && onClose()}>
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-lg flex flex-col max-h-[88vh]" onClick={(e) => e.stopPropagation()}>
        <div className="shrink-0 px-5 py-3.5 border-b border-neutral-100 flex items-center justify-between">
          <h3 className="text-sm font-bold text-neutral-900 flex items-center gap-1.5">
            {isEdit ? <Pencil size={16} className="text-indigo-600" /> : <Boxes size={16} className="text-indigo-600" />}
            {isEdit ? "게시물 수정" : "블루프린트 공유"}
          </h3>
          <button onClick={onClose} disabled={submitting} className="text-neutral-400 hover:text-neutral-700 disabled:opacity-50">
            <X size={16} />
          </button>
        </div>

        <div className="min-h-0 overflow-y-auto p-5 space-y-4">
          {isEdit ? (
            <div className="flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl bg-[#F1EFE8] text-[11px] text-neutral-500 leading-snug">
              <FileBox size={16} className="text-neutral-400 shrink-0" />
              <span>
                블루프린트 파일({edit!.ext})은 바꿀 수 없습니다 — 이미 받아간 사람과 다른 물건이 되지 않도록 제목·설명·태그·판매가·사진만 수정합니다.
                다른 파일을 올리려면 새로 공유해주세요.
              </span>
            </div>
          ) : (
            <>
              {/* 소스 탭 */}
              <div className="flex items-center rounded-xl border border-neutral-200 overflow-hidden text-[12px] font-bold">
                <button
                  onClick={() => setTab("upload")}
                  className={`flex-1 flex items-center justify-center gap-1.5 py-2 ${tab === "upload" ? "bg-neutral-900 text-white" : "text-neutral-500 hover:bg-neutral-50"}`}
                >
                  <Upload size={13} /> 파일 업로드
                </button>
                <button
                  onClick={openCloud}
                  className={`flex-1 flex items-center justify-center gap-1.5 py-2 ${tab === "cloud" ? "bg-neutral-900 text-white" : "text-neutral-500 hover:bg-neutral-50"}`}
                >
                  <Cloud size={13} /> 내 클라우드에서 선택
                </button>
              </div>

              {/* 파일 선택 */}
              {tab === "upload" ? (
                <label className="block">
                  <div
                    {...dropProps}
                    className={`flex items-center gap-3 px-4 py-4 rounded-xl border border-dashed cursor-pointer transition-colors ${
                      dragging
                        ? "border-indigo-400 bg-indigo-50"
                        : file
                          ? "border-emerald-300 bg-emerald-50/40"
                          : "border-neutral-300 hover:border-neutral-400 bg-neutral-50"
                    }`}
                  >
                    <FileBox size={20} className={dragging ? "text-indigo-500" : file ? "text-emerald-500" : "text-neutral-400"} />
                    <div className="min-w-0 flex-1">
                      {dragging ? (
                        <div className="text-sm font-semibold text-indigo-600">여기에 놓아 업로드</div>
                      ) : file ? (
                        <>
                          <div className="text-sm font-semibold text-neutral-900 truncate">{file.name}</div>
                          <div className="text-[11px] text-neutral-400">{formatBytes(file.size)} · {extOf(file.name) || "?"}</div>
                        </>
                      ) : (
                        <>
                          <div className="text-sm font-semibold text-neutral-700">.bp / .schem 파일 선택 또는 드래그</div>
                          <div className="text-[11px] text-neutral-400">클릭하거나 파일을 이 영역에 끌어다 놓으세요</div>
                        </>
                      )}
                    </div>
                    <input
                      ref={fileRef}
                      type="file"
                      accept=".bp,.schem"
                      className="hidden"
                      onChange={(e) => pickFile(e.target.files?.[0] || null)}
                    />
                  </div>
                </label>
              ) : (
                <div className="rounded-xl border border-neutral-200 max-h-52 overflow-y-auto">
                  {cloudLoading ? (
                    <div className="flex items-center justify-center gap-2 py-8 text-neutral-400 text-sm">
                      <Loader2 size={16} className="animate-spin" /> 불러오는 중...
                    </div>
                  ) : cloudErr ? (
                    <div className="p-6 text-center text-sm text-neutral-500">{cloudErr}</div>
                  ) : cloudFiles.length === 0 ? (
                    <div className="p-6 text-center text-sm text-neutral-400">
                      <HardDrive size={22} className="mx-auto mb-2 text-neutral-300" />
                      클라우드에 .bp / .schem 파일이 없습니다.
                    </div>
                  ) : (
                    <div className="divide-y divide-neutral-100">
                      {cloudFiles.map((f) => (
                        <button
                          key={f.path}
                          onClick={() => { setCloudSel(f.path); setError(null); }}
                          className={`w-full flex items-center gap-2.5 px-3 py-2 text-left ${cloudSel === f.path ? "bg-indigo-50" : "hover:bg-neutral-50"}`}
                        >
                          <span className={`w-3.5 h-3.5 rounded-full border shrink-0 ${cloudSel === f.path ? "border-indigo-600 bg-indigo-600" : "border-neutral-300"}`} />
                          <FileBox size={15} className="text-neutral-400 shrink-0" />
                          <span className="min-w-0 flex-1">
                            <span className="block text-sm font-medium text-neutral-900 truncate">{f.name}</span>
                            <span className="block text-[10px] text-neutral-400 truncate">{f.path.includes("/") ? `📁 ${f.path.slice(0, f.path.lastIndexOf("/"))} · ` : ""}{formatBytes(f.bytes)}</span>
                          </span>
                          <span className="text-[10px] font-bold text-neutral-400 shrink-0">{f.ext}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </>
          )}

          {/* 제목 / 설명 / 태그 */}
          <div className="space-y-3">
            <div>
              <label className="block text-[12px] font-bold text-neutral-800 mb-1">제목 <span className="text-rose-500">*</span></label>
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                maxLength={80}
                placeholder="예: 중세 성문, 판타지 등대"
                className="w-full px-3 py-2 bg-white border border-neutral-300 rounded-lg text-sm text-neutral-900 placeholder:text-neutral-400 focus:border-black focus:ring-2 focus:ring-black/5 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[12px] font-bold text-neutral-800 mb-1">설명 <span className="text-neutral-400 font-medium">(선택)</span></label>
              <textarea
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                maxLength={2000}
                rows={3}
                placeholder="크기 · 사용 블록 팔레트 · 출처 등"
                className="w-full px-3 py-2 bg-white border border-neutral-300 rounded-lg text-sm text-neutral-900 placeholder:text-neutral-400 focus:border-black focus:ring-2 focus:ring-black/5 focus:outline-none resize-none"
              />
            </div>
            <div>
              <label className="block text-[12px] font-bold text-neutral-800 mb-1">태그 <span className="text-neutral-400 font-medium">(쉼표로 구분 · 선택)</span></label>
              <input
                value={tags}
                onChange={(e) => setTags(e.target.value)}
                placeholder="예: 중세, 성, 판타지"
                className="w-full px-3 py-2 bg-white border border-neutral-300 rounded-lg text-sm text-neutral-900 placeholder:text-neutral-400 focus:border-black focus:ring-2 focus:ring-black/5 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[12px] font-bold text-neutral-800 mb-1">판매가 <span className="text-neutral-400 font-medium">(코인 · 비워두면 무료 · 유료는 최소 {BLUEPRINT_MIN_PAID_PRICE})</span></label>
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400 text-sm">🪙</span>
                <input
                  type="number"
                  min={0}
                  step={100}
                  value={price}
                  onChange={(e) => setPrice(e.target.value)}
                  placeholder="0 (무료)"
                  className="w-full pl-9 pr-3 py-2 bg-white border border-neutral-300 rounded-lg text-sm text-neutral-900 tabular-nums placeholder:text-neutral-400 focus:border-black focus:ring-2 focus:ring-black/5 focus:outline-none"
                />
              </div>
              {(() => {
                const p = Math.floor(Number(price) || 0);
                if (p > 0 && p < BLUEPRINT_MIN_PAID_PRICE)
                  return (
                    <p className="text-[11px] text-rose-500 mt-1 leading-snug font-medium">
                      유료로 판매하려면 최소 {BLUEPRINT_MIN_PAID_PRICE}코인 이상이어야 해요. (수수료를 떼면 판매 수익이 남지 않는 금액이에요.)
                    </p>
                  );
                return (
                  <p className="text-[11px] text-neutral-400 mt-1 leading-snug">
                    {p > 0
                      ? "유료로 판매됩니다. 구매자는 판매가에 구매수수료가 더해진 금액을 지불하고, 판매자는 판매수수료를 뗀 금액을 받습니다. 수수료(합 20%)는 소각됩니다."
                      : "비워두거나 0이면 기존처럼 무료로 공유됩니다(다운로드 보상 지급)."}
                    {isEdit && p !== (edit!.price || 0) && " 이미 구매한 사람은 그대로 다운로드할 수 있습니다."}
                  </p>
                );
              })()}
            </div>
          </div>

          {/* 표지 */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-[12px] font-bold text-neutral-700 flex items-center gap-1.5">
                <ImageIcon size={13} className="text-neutral-500" /> 표지
                {isEdit ? null : selectedExt === ".bp" ? (
                  <span className="text-indigo-500 font-medium">(Axiom 내장 표지 자동 · 직접 올리면 그것을 사용)</span>
                ) : coverRequired ? (
                  <span className="text-rose-500">(필수)</span>
                ) : (
                  <span className="text-neutral-400 font-medium">(선택)</span>
                )}
              </span>
              {cover ? (
                <button onClick={() => setCover(null)} className="text-[11px] font-bold text-neutral-400 hover:text-rose-500">직접 올린 표지 제거</button>
              ) : coverBp ? (
                <button onClick={clearCoverBp} className="text-[11px] font-bold text-neutral-400 hover:text-rose-500">가져온 표지 취소</button>
              ) : null}
            </div>

            {selectedExt ? (
              <div className="flex items-start gap-3">
                {/* 표지 미리보기 — 클릭하면 직접 올린 이미지로 교체(.bp 포함) */}
                <label className="shrink-0 cursor-pointer">
                  <div className="w-20 h-20 rounded-xl border border-neutral-200 hover:border-neutral-400 overflow-hidden flex items-center justify-center bg-neutral-100">
                    {coverPreview ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={coverPreview} alt="표지 미리보기" className="w-full h-full object-contain" style={{ transform: `rotate(${previewRotate}deg)` }} />
                    ) : coverBpThumbUrl ? (
                      // 잘라낸 내장 PNG 는 상하가 뒤집혀 있다 → scaleY(-1) 뒤 회전(서버 파이프라인과 같은 순서).
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={coverBpThumbUrl} alt=".bp 에서 가져온 표지" className="w-full h-full object-contain" style={{ imageRendering: "pixelated", transform: `rotate(${previewRotate}deg) scaleY(-1)` }} />
                    ) : coverBp ? (
                      <Boxes size={22} className="text-neutral-300" />
                    ) : resetCover ? (
                      <Boxes size={22} className="text-neutral-300" />
                    ) : isEdit && edit!.coverUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={edit!.coverUrl}
                        alt="현재 표지"
                        className="w-full h-full object-contain"
                        style={{ imageRendering: selectedExt === ".bp" ? "pixelated" : undefined, transform: `rotate(${previewRotate}deg)` }}
                      />
                    ) : bpThumbUrl ? (
                      // 서버는 flip() 후 회전 → 미리보기도 scaleY(-1) 다음 회전이 걸리도록 이 순서로 쓴다.
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={bpThumbUrl} alt="Axiom 내장 표지" className="w-full h-full object-contain" style={{ imageRendering: "pixelated", transform: `rotate(${previewRotate}deg) scaleY(-1)` }} />
                    ) : (
                      <ImageIcon size={20} className="text-neutral-300" />
                    )}
                  </div>
                  <input type="file" accept="image/*" className="hidden" onChange={(e) => { const f = e.target.files?.[0] || null; if (f) { setCover(f); clearCoverBp(); setResetCover(false); setError(null); } }} />
                </label>

                <div className="min-w-0 flex-1 space-y-2">
                  {/* 주 동작 = 건물 각도 바꾸기.
                      ⚠ 표지는 그 각도에서 구워진 평면 PNG라 웹에서 건물을 돌릴 방법이 없다(돌리려면 블록을 다시 렌더링해야 함).
                      대신 Axiom 이 이미 가진 렌더러의 결과를 받아온다 — 인게임에서 각도를 다시 잡아 저장한 .bp 를 올리면
                      거기 박힌 썸네일만 꺼내 표지로 쓴다(파일은 저장하지 않음). 아래 '사진 기울이기'는 방향 교정용 보조 도구. */}
                  {isEdit && !cover ? (
                    <label className="flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-neutral-300 bg-white hover:border-black text-[12px] font-bold text-neutral-800 cursor-pointer w-fit">
                      <Boxes size={14} className="text-indigo-600" />
                      {coverBp ? "다른 .bp 로 바꾸기" : "건물 각도 바꾸기 (.bp 올리기)"}
                      <input type="file" accept=".bp" className="hidden" onChange={(e) => { pickCoverBp(e.target.files?.[0] || null); e.target.value = ""; }} />
                    </label>
                  ) : null}

                  <p className="text-[11px] text-neutral-400 leading-snug">
                    {coverBp
                      ? `'${coverBp.name}' 에 들어있는 표지를 가져옵니다. 블루프린트 파일 자체는 저장되지 않고 표지만 바뀝니다.`
                      : cover
                        ? "직접 올린 이미지를 표지로 사용합니다."
                        : selectedExt === ".bp"
                          ? resetCover
                            ? "저장하면 원래 파일의 Axiom 내장 표지로 되돌립니다."
                            : isEdit
                              ? "건물을 다른 각도에서 보이게 하려면 인게임에서 각도를 잡아 저장한 .bp 를 올려주세요 — 표지의 각도는 저장 시점에 정해지므로 웹에서는 바꿀 수 없습니다."
                              : "Axiom 블루프린트에 내장된 표지를 사용합니다. 건물 각도는 인게임 저장 시점에 정해지니, 원하는 각도로 맞춰 저장한 파일을 올려주세요."
                          : isEdit
                            ? "왼쪽 사각형을 눌러 표지 이미지를 바꿀 수 있어요."
                            : ".schem 은 내장 미리보기가 없어 표지 이미지(PNG/JPG/WebP)를 직접 올려야 합니다."}
                  </p>

                  {/* 보조: 사진 기울이기(방향 교정) — 건물을 돌리는 게 아니라 그림 자체를 90°씩 돌린다. */}
                  <div className="flex items-center gap-1.5">
                    <span className="text-[11px] font-medium text-neutral-400 shrink-0">사진 기울이기</span>
                    <RotateButtons rotate={rotate} onChange={(v) => { setRotate(v); setError(null); }} disabled={submitting} />
                  </div>

                  {isEdit && selectedExt === ".bp" && !cover && !coverBp && (
                    <button
                      type="button"
                      onClick={() => { setResetCover((v) => !v); setError(null); }}
                      className={`flex items-center gap-1 text-[11px] font-bold ${resetCover ? "text-indigo-600" : "text-neutral-400 hover:text-black"}`}
                    >
                      <Undo2 size={12} /> {resetCover ? "되돌리기 취소" : "원래 파일의 내장 표지로 되돌리기"}
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <p className="text-[11px] text-neutral-400">파일을 먼저 선택하면 표지 안내가 표시됩니다.</p>
            )}
          </div>

          {/* 추가 사진 — 표지와 별개로 상세에서 갤러리로 보여준다(.bp/.schem 공통) */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-[12px] font-bold text-neutral-700 flex items-center gap-1.5">
                <ImageIcon size={13} className="text-neutral-500" /> 추가 사진
                <span className="text-neutral-400 font-medium">(선택 · 최대 {MAX_IMAGES}장)</span>
              </span>
              <span className="text-[10px] font-bold text-neutral-400 tabular-nums">{imageCount}/{MAX_IMAGES}</span>
            </div>
            <div className="grid grid-cols-4 gap-2">
              {keepImages.map((url) => (
                <div key={url} className="relative aspect-square rounded-lg border border-neutral-200 overflow-hidden bg-neutral-100">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={url} alt="첨부 사진" className="w-full h-full object-cover" />
                  <button
                    type="button"
                    onClick={() => setKeepImages((prev) => prev.filter((u) => u !== url))}
                    title="사진 제거"
                    className="absolute top-1 right-1 p-1 rounded-md bg-white/90 border border-neutral-200 text-neutral-500 hover:text-rose-600"
                  >
                    <X size={11} />
                  </button>
                </div>
              ))}
              {newImagePreviews.map((url, i) => (
                <div key={url} className="relative aspect-square rounded-lg border border-emerald-200 overflow-hidden bg-neutral-100">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={url} alt="새 사진" className="w-full h-full object-cover" />
                  <button
                    type="button"
                    onClick={() => setNewImages((prev) => prev.filter((_, idx) => idx !== i))}
                    title="사진 제거"
                    className="absolute top-1 right-1 p-1 rounded-md bg-white/90 border border-neutral-200 text-neutral-500 hover:text-rose-600"
                  >
                    <X size={11} />
                  </button>
                </div>
              ))}
              {imageCount < MAX_IMAGES && (
                <label className="aspect-square rounded-lg border border-dashed border-neutral-300 hover:border-neutral-400 bg-neutral-50 flex flex-col items-center justify-center cursor-pointer text-neutral-400">
                  <Plus size={16} />
                  <span className="text-[10px] font-bold mt-0.5">사진 추가</span>
                  <input type="file" accept="image/*" multiple className="hidden" onChange={(e) => { pickImages(e.target.files); e.target.value = ""; }} />
                </label>
              )}
            </div>
            <p className="text-[11px] text-neutral-400 mt-1.5 leading-snug">
              완성 사진·내부 구조·야경 등 원하는 스크린샷을 자유롭게 올릴 수 있어요. 상세 페이지에서 표지와 함께 넘겨볼 수 있습니다.
            </p>
          </div>

        </div>

        {/* 검증 오류 알림 — 스크롤 영역 '밖', 공유 버튼 바로 위에 도킹해 스크롤 위치와 무관하게 항상 보인다.
            role=alert + aria-live=assertive 로 스크린리더도 즉시 공지. key={errNonce} 로 같은 오류가 반복돼도 재-흔들림. */}
        {error && (
          <div
            key={errNonce}
            role="alert"
            aria-atomic="true"
            className="bc-shake shrink-0 mx-5 mb-2 px-3 py-2.5 rounded-lg text-xs font-semibold flex items-start gap-2 bg-rose-50 text-rose-700 border border-rose-200 shadow-sm"
          >
            <ShieldAlert size={14} className="mt-px shrink-0" />
            <span className="leading-snug">{error}</span>
          </div>
        )}

        <div className="shrink-0 px-5 py-3 border-t border-neutral-100 flex justify-end gap-2">
          <button onClick={onClose} disabled={submitting} className="px-3 py-1.5 text-[12px] font-bold text-neutral-600 hover:bg-neutral-100 rounded-lg disabled:opacity-50">취소</button>
          <button
            onClick={submit}
            disabled={submitting}
            className="flex items-center gap-1.5 px-4 py-1.5 text-[12px] font-bold bg-black hover:bg-neutral-800 text-white rounded-lg disabled:opacity-40"
          >
            {submitting ? <Loader2 size={13} className="animate-spin" /> : <CheckCircle2 size={13} />} {isEdit ? "저장하기" : "공유하기"}
          </button>
        </div>
      </div>
    </div>
  );
}
