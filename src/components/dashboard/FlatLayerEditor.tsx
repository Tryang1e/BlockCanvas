"use client";

import { useMemo, useState } from "react";
import { GripVertical, Trash2, Plus, Minus, Search, Copy, Check, Code2, Layers } from "lucide-react";
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  CLASSIC_FLAT_SPEC,
  FLAT_BLOCKS,
  FLAT_BIOMES,
  FLAT_PRESETS,
  flatBiomeLabel,
  flatBiomeNote,
  flatBlockOption,
  formatFlatCode,
  parseFlatCode,
  isVoidSpec,
  surfaceY,
  totalHeight,
  toDisplayOrder,
  fromDisplayOrder,
  validateFlatSpec,
  WORLD_HEIGHT,
  WORLD_MIN_Y,
  type FlatLayer,
  type FlatSpec,
} from "@/lib/flatPreset";

// 평지 층 구성 UI — 유저는 마크의 "슈퍼플랫 코드" 문자열을 볼 일이 없다.
// 0단 프리셋 카드 → 1단 층 편집기(블록은 목록 선택뿐이라 오타 불가) → 2단 코드 붙여넣기(접혀 있음).
// ⚠ 표시 순서는 마크 화면과 같은 **위→아래**, 정본(FlatSpec.layers)은 **아래→위**.
//    뒤집기는 flatPreset.ts 의 toDisplayOrder/fromDisplayOrder 한 쌍에서만 한다(두 번 뒤집는 사고 방지).

/** 층 색 위에 올릴 글자색 — 눈·석영처럼 밝은 블록에 흰 글씨를 쓰면 안 보인다. */
function inkOn(hex: string): string {
  const h = hex.replace("#", "");
  if (h.length !== 6) return "rgba(255,255,255,.9)";
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? "rgba(0,0,0,.65)" : "rgba(255,255,255,.9)";
}

/* ────────────────────────── 단면 미리보기 ────────────────────────── */

/**
 * 층 단면도. 두께를 그대로 픽셀로 쓰면 122칸 돌층이 화면을 다 먹고 1칸 잔디가 사라지므로
 * 지수 압축(h^0.45)으로 비율을 눌러 그리되, 각 층의 실제 두께 숫자를 같이 적는다.
 */
export function FlatCrossSection({ spec, compact = false }: { spec: FlatSpec; compact?: boolean }) {
  const boxH = compact ? 64 : 236;
  const total = totalHeight(spec);
  const isVoid = isVoidSpec(spec);
  const top = surfaceY(spec);

  const bars = useMemo(() => {
    if (isVoid || total <= 0) return [];
    // 먼저 모든 층에 최소 두께를 깔고 남은 픽셀만 비율로 나눈다 — 1칸짜리 표면(잔디·눈)이 사라지지 않고,
    // 합이 박스 높이를 정확히 채워 넘치지 않는다(flex-col-reverse 라 넘치면 잘리는 쪽이 하필 맨 위 = 지표다).
    const n = spec.layers.length;
    const minPx = compact ? 8 : 11;
    if (n * minPx >= boxH) {
      const each = boxH / n;
      return spec.layers.map((l) => ({ layer: l, px: each }));
    }
    // 카드(compact)는 더 세게 압축한다 — 두꺼운 속층보다 "무슨 땅인지"가 먼저 읽혀야 한다.
    const exp = compact ? 0.25 : 0.45;
    const weights = spec.layers.map((l) => Math.pow(Math.max(1, l.height), exp));
    const sum = weights.reduce((a, b) => a + b, 0) || 1;
    const rest = boxH - n * minPx;
    return spec.layers.map((l, i) => ({ layer: l, px: minPx + (weights[i] / sum) * rest }));
  }, [spec.layers, total, isVoid, boxH, compact]);

  if (isVoid || !bars.length) {
    return (
      <div
        className="relative w-full rounded-lg border border-neutral-200 bg-gradient-to-b from-[#0B0D12] to-[#15181F] flex items-center justify-center"
        style={{ height: boxH }}
      >
        <div className="text-center">
          <div className="text-[11px] font-bold text-neutral-300">공허</div>
          {!compact && <div className="text-[10px] text-neutral-500 mt-0.5">스폰에 9×9 발판이 놓입니다</div>}
        </div>
      </div>
    );
  }

  return (
    <div className="w-full">
      {/* flex-col-reverse — 정본이 아래→위 순서이므로 첫 원소(기반암)가 바닥에 오게 뒤집어 그린다 */}
      <div
        className="w-full rounded-lg border border-neutral-200 overflow-hidden flex flex-col-reverse bg-[#0B0D12]"
        style={{ height: boxH }}
      >
        {bars.map((b, i) => {
          const opt = flatBlockOption(b.layer.block);
          return (
            <div
              key={`${b.layer.block}-${i}`}
              className="w-full flex items-center justify-between px-2 shrink-0 border-t border-black/10 first:border-t-0"
              style={{ height: b.px, backgroundColor: opt?.color ?? "#888" }}
              title={`${opt?.label ?? b.layer.block} × ${b.layer.height}`}
            >
              {!compact && b.px >= 15 && (
                <>
                  <span className="text-[10px] font-bold truncate" style={{ color: inkOn(opt?.color ?? "#888888") }}>
                    {opt?.label ?? b.layer.block}
                  </span>
                  <span className="text-[10px] font-mono" style={{ color: inkOn(opt?.color ?? "#888888") }}>
                    {b.layer.height}
                  </span>
                </>
              )}
            </div>
          );
        })}
      </div>
      {!compact && (
        <div className="flex items-center justify-between mt-1.5 text-[10px] text-neutral-400 font-mono">
          <span>바닥 y={WORLD_MIN_Y}</span>
          <span className="text-neutral-600 font-bold">
            🧍 지표 y={top !== null ? top + 1 : "—"}
          </span>
        </div>
      )}
    </div>
  );
}

/* ────────────────────────── 0단: 프리셋 카드 ────────────────────────── */

export function FlatPresetPicker({
  value,
  onChange,
  disabled,
}: {
  value: string;
  onChange: (id: string) => void;
  disabled?: boolean;
}) {
  return (
    <div className="grid grid-cols-3 gap-1.5">
      {FLAT_PRESETS.map((p) => {
        const active = value === p.id;
        // classic 은 spec=null(서버 기본) — 미리보기는 실제 기본 평지와 같은 층으로 그린다.
        const preview: FlatSpec = p.spec ?? CLASSIC_FLAT_SPEC;
        return (
          <button
            key={p.id}
            type="button"
            disabled={disabled}
            onClick={() => onChange(p.id)}
            title={p.desc}
            className={`text-left rounded-lg border p-1.5 transition-all disabled:opacity-50 ${
              active ? "border-[#42634c] ring-2 ring-[#42634c]/10 bg-[#edf3ed]" : "border-neutral-200 hover:border-[#a7bca9] bg-white"
            }`}
          >
            <FlatCrossSection spec={preview} compact />
            <div className={`mt-1.5 text-[11px] font-bold leading-tight ${active ? "text-neutral-900" : "text-neutral-600"}`}>
              {p.label}
            </div>
          </button>
        );
      })}
    </div>
  );
}

/* ────────────────────────── 블록 선택 팝오버 ────────────────────────── */

function BlockPicker({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const opt = flatBlockOption(value);

  const groups = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list = needle
      ? FLAT_BLOCKS.filter((b) => b.label.toLowerCase().includes(needle) || b.id.includes(needle))
      : FLAT_BLOCKS;
    const out = new Map<string, typeof FLAT_BLOCKS>();
    for (const b of list) out.set(b.group, [...(out.get(b.group) ?? []), b]);
    return [...out.entries()];
  }, [q]);

  return (
    <div className="relative flex-1 min-w-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center gap-1.5 bg-white border border-neutral-200 px-2 py-1.5 rounded-lg text-[12px] hover:border-neutral-400 focus:outline-none focus:border-black"
      >
        <span
          className="w-4 h-4 rounded shrink-0 border border-black/10"
          style={{
            backgroundColor: opt?.color === "transparent" ? undefined : opt?.color,
            backgroundImage: opt?.color === "transparent" ? "linear-gradient(45deg,#eee 25%,transparent 25%,transparent 75%,#eee 75%),linear-gradient(45deg,#eee 25%,transparent 25%,transparent 75%,#eee 75%)" : undefined,
            backgroundSize: "6px 6px",
            backgroundPosition: "0 0, 3px 3px",
          }}
        />
        <span className="truncate font-bold text-neutral-700">{opt?.label ?? value}</span>
      </button>

      {open && (
        <>
          {/* 바깥 클릭 닫기 */}
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <div className="absolute z-50 mt-1 w-[248px] max-h-[264px] overflow-y-auto bg-white border border-neutral-200 rounded-xl shadow-xl p-2">
            <div className="flex items-center gap-1.5 px-2 py-1.5 mb-1.5 bg-neutral-50 border border-neutral-200 rounded-lg sticky top-0">
              <Search size={12} className="text-neutral-400 shrink-0" />
              <input
                autoFocus
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="블록 검색"
                className="w-full bg-transparent text-[12px] focus:outline-none"
              />
            </div>
            {groups.map(([group, items]) => (
              <div key={group} className="mb-1.5 last:mb-0">
                <div className="text-[9px] font-bold text-neutral-400 px-1 mb-1 uppercase tracking-wider">{group}</div>
                <div className="grid grid-cols-2 gap-1">
                  {items.map((b) => (
                    <button
                      key={b.id}
                      type="button"
                      onClick={() => {
                        onChange(b.id);
                        setOpen(false);
                        setQ("");
                      }}
                      className={`flex items-center gap-1.5 px-1.5 py-1 rounded-lg text-[11px] text-left hover:bg-neutral-100 ${
                        b.id === value ? "bg-neutral-100 font-bold" : ""
                      }`}
                    >
                      <span
                        className="w-3.5 h-3.5 rounded shrink-0 border border-black/10"
                        style={{ backgroundColor: b.color === "transparent" ? "#F5F5F5" : b.color }}
                      />
                      <span className="truncate text-neutral-700">{b.label}</span>
                    </button>
                  ))}
                </div>
              </div>
            ))}
            {!groups.length && <div className="text-[11px] text-neutral-400 px-2 py-3 text-center">검색 결과가 없어요.</div>}
          </div>
        </>
      )}
    </div>
  );
}

/** 고른 바이옴이 평지에서 실제로 바꾸는 것 — 하늘·물 색은 데이터의 실제 값으로 칩을 찍는다. */
function BiomeNote({ id }: { id: string }) {
  const note = flatBiomeNote(id);
  if (!note.weather) return null;
  const chip = (color: string, name: string) => (
    <span key={name} className="flex items-center gap-1" title={`${name} ${color}`}>
      <span className="w-2.5 h-2.5 rounded-sm border border-black/10" style={{ backgroundColor: color }} />
      {name}
    </span>
  );
  return (
    <div className="flex items-center flex-wrap gap-x-2 gap-y-1 mt-1 text-[10px] text-neutral-500">
      {note.sky && chip(note.sky, "하늘")}
      {note.water && chip(note.water, "물")}
      {note.grass && chip(note.grass, "잔디")}
      <span className="font-bold text-neutral-600">{note.weather}</span>
      {note.tint && <span className="text-neutral-400">{note.tint}</span>}
    </div>
  );
}

/* ────────────────────────── 1단: 층 편집기 ────────────────────────── */

interface Row extends FlatLayer {
  key: string;
}

/**
 * 드래그 정렬용 행 id. 같은 블록이 여러 층일 수 있으므로 "블록#등장순서"로 유일하게 만든다.
 * 내용에서 파생하므로 렌더마다 안정적이고(드래그 중엔 내용이 안 바뀐다) ref 를 들고 다닐 필요가 없다.
 */
function withRowKeys(layers: FlatLayer[]): Row[] {
  const seen = new Map<string, number>();
  return layers.map((l) => {
    const n = (seen.get(l.block) ?? 0) + 1;
    seen.set(l.block, n);
    return { ...l, key: `${l.block}#${n}` };
  });
}

function SortableRow({
  row,
  onBlock,
  onHeight,
  onRemove,
  canRemove,
}: {
  row: Row;
  onBlock: (id: string) => void;
  onHeight: (h: number) => void;
  onRemove: () => void;
  canRemove: boolean;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: row.key });
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={`flex items-center gap-1.5 ${isDragging ? "opacity-60 z-10 relative" : ""}`}
    >
      <button
        type="button"
        {...attributes}
        {...listeners}
        className="shrink-0 text-neutral-300 hover:text-neutral-500 cursor-grab active:cursor-grabbing touch-none"
        title="드래그해서 순서 변경"
      >
        <GripVertical size={14} />
      </button>

      <BlockPicker value={row.block} onChange={onBlock} />

      {/* 두께 스테퍼 — 숫자를 몰라도 눌러서 맞출 수 있게 */}
      <div className="flex items-center shrink-0 border border-neutral-200 rounded-lg overflow-hidden bg-white">
        <button
          type="button"
          onClick={() => onHeight(row.height - 1)}
          className="px-1.5 py-1.5 text-neutral-400 hover:bg-neutral-100 hover:text-neutral-700"
          title="한 칸 얇게"
        >
          <Minus size={12} />
        </button>
        <input
          value={row.height}
          onChange={(e) => onHeight(Number(e.target.value.replace(/[^0-9]/g, "")) || 0)}
          inputMode="numeric"
          className="w-9 text-center text-[12px] font-mono font-bold text-neutral-700 focus:outline-none"
        />
        <button
          type="button"
          onClick={() => onHeight(row.height + 1)}
          className="px-1.5 py-1.5 text-neutral-400 hover:bg-neutral-100 hover:text-neutral-700"
          title="한 칸 두껍게"
        >
          <Plus size={12} />
        </button>
      </div>

      <button
        type="button"
        onClick={onRemove}
        disabled={!canRemove}
        className="shrink-0 p-1 text-neutral-300 hover:text-red-500 disabled:opacity-30 disabled:hover:text-neutral-300"
        title="층 삭제"
      >
        <Trash2 size={13} />
      </button>
    </div>
  );
}

export function FlatLayerEditor({ spec, onChange }: { spec: FlatSpec; onChange: (s: FlatSpec) => void }) {
  const [codeOpen, setCodeOpen] = useState(false);
  // null = 유저가 아직 손대지 않음 → 현재 층 구성을 실시간으로 보여준다.
  // 손댄 뒤에는 그 텍스트를 유지한다(타이핑 중에 값이 바뀌면 안 되므로). 적용 성공 시 다시 null 로 돌아가 라이브가 된다.
  // ⚠ 이걸 안 하면 코드칸이 옛 값을 들고 있다가, 드래그·두께 편집 뒤 "적용"을 누르는 순간 편집분이 통째로 되돌아간다.
  const [codeDraft, setCodeDraft] = useState<string | null>(null);
  const [codeError, setCodeError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  // 화면은 위→아래(마크 슈퍼플랫 화면과 같은 방향)
  const rows: Row[] = toDisplayOrder(withRowKeys(spec.layers));

  const commit = (nextRows: Row[]) => {
    onChange({ ...spec, layers: fromDisplayOrder(nextRows).map(({ block, height }) => ({ block, height })) });
  };

  const total = totalHeight(spec);
  const over = total > WORLD_HEIGHT;
  const top = surfaceY(spec);

  const liveCode = formatFlatCode(spec);
  const codeValue = codeDraft ?? liveCode;

  const applyCode = () => {
    const parsed = parseFlatCode(codeValue);
    if (!parsed.ok) {
      setCodeError(parsed.error);
      return;
    }
    setCodeError(null);
    setCodeDraft(null); // 적용된 구성이 곧 라이브 값
    onChange(parsed.spec);
  };

  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText(liveCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    } catch { /* 클립보드 거부 시 조용히 무시 — textarea 에서 직접 선택 가능 */ }
  };

  return (
    <div className="grid grid-cols-1 sm:grid-cols-[1fr_136px] gap-3">
      <div className="min-w-0 space-y-2">
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={(e: DragEndEvent) => {
            const { active, over: dropOver } = e;
            if (!dropOver || active.id === dropOver.id) return;
            const from = rows.findIndex((r) => r.key === active.id);
            const to = rows.findIndex((r) => r.key === dropOver.id);
            if (from < 0 || to < 0) return;
            commit(arrayMove(rows, from, to));
          }}
        >
          <SortableContext items={rows.map((r) => r.key)} strategy={verticalListSortingStrategy}>
            <div className="space-y-1.5">
              {rows.map((row, i) => (
                <SortableRow
                  key={row.key}
                  row={row}
                  canRemove={rows.length > 1}
                  onBlock={(id) => commit(rows.map((r, j) => (i === j ? { ...r, block: id } : r)))}
                  onHeight={(h) =>
                    commit(rows.map((r, j) => (i === j ? { ...r, height: Math.max(1, Math.min(WORLD_HEIGHT, h)) } : r)))
                  }
                  onRemove={() => commit(rows.filter((_, j) => j !== i))}
                />
              ))}
            </div>
          </SortableContext>
        </DndContext>

        <button
          type="button"
          onClick={() => {
            onChange({ ...spec, layers: [...spec.layers, { block: "minecraft:stone", height: 1 }] });
          }}
          className="w-full flex items-center justify-center gap-1 py-1.5 rounded-lg border border-dashed border-neutral-300 text-[11px] font-bold text-neutral-500 hover:border-neutral-500 hover:text-neutral-700"
        >
          <Plus size={12} /> 맨 위에 층 추가
        </button>

        {/* 높이 예산 — 넘으면 서버가 잘라버리므로 생성 자체를 막는다 */}
        <div>
          <div className="flex items-center justify-between text-[10px] mb-1">
            <span className="text-neutral-400 font-bold">
              총 높이 <span className={`font-mono ${over ? "text-red-600" : "text-neutral-600"}`}>{total}</span>
              <span className="text-neutral-300"> / {WORLD_HEIGHT}</span>
            </span>
            <span className="text-neutral-400">
              지표 <span className="font-mono font-bold text-neutral-600">y={top !== null ? top + 1 : "—"}</span>
            </span>
          </div>
          <div className="h-1 w-full rounded-full bg-neutral-100 overflow-hidden">
            <div
              className={`h-full rounded-full ${over ? "bg-red-500" : "bg-neutral-800"}`}
              style={{ width: `${Math.min(100, (total / WORLD_HEIGHT) * 100)}%` }}
            />
          </div>
        </div>

        <div>
          <div className="text-[10px] text-neutral-400 font-bold mb-1">바이옴 — 지형은 그대로, 하늘·물·잔디 색과 날씨만 바뀝니다</div>
          <select
            value={spec.biome}
            onChange={(e) => onChange({ ...spec, biome: e.target.value })}
            className="w-full bg-white border border-neutral-200 px-2 py-1.5 rounded-lg text-[12px] focus:outline-none focus:border-black"
          >
            {/* 자주 쓰는 것(평지에서 눈에 띄게 다른 것들)을 위로, 나머지 전체는 아래 묶음으로 */}
            <optgroup label="자주 쓰는">
              {FLAT_BIOMES.filter((b) => b.common).map((b) => (
                <option key={b.id} value={b.id}>
                  {flatBiomeLabel(b.id)}
                </option>
              ))}
            </optgroup>
            <optgroup label="그 밖 전체">
              {FLAT_BIOMES.filter((b) => !b.common).map((b) => (
                <option key={b.id} value={b.id}>
                  {flatBiomeLabel(b.id)}
                </option>
              ))}
            </optgroup>
          </select>
          {/* 고른 바이옴이 실제로 뭘 바꾸는지 — 전부 게임 데이터에서 그대로 읽은 값 */}
          <BiomeNote id={spec.biome} />
        </div>

        {/* 2단: 코드 — 파워유저용 뒷문이라 접어둔다 */}
        <div className="pt-0.5">
          <button
            type="button"
            onClick={() => {
              setCodeOpen((v) => !v);
              setCodeDraft(null);
              setCodeError(null);
            }}
            className="flex items-center gap-1 text-[10px] font-bold text-neutral-400 hover:text-neutral-700"
          >
            <Code2 size={11} /> 마크에서 쓰던 코드로 입력하기
          </button>
          {codeOpen && (
            <div className="mt-1.5 space-y-1.5">
              <textarea
                value={codeValue}
                onChange={(e) => setCodeDraft(e.target.value)}
                rows={2}
                spellCheck={false}
                placeholder="minecraft:bedrock,2*minecraft:dirt,minecraft:grass_block;minecraft:plains"
                className="w-full bg-neutral-50 border border-neutral-200 px-2 py-1.5 rounded-lg text-[11px] font-mono focus:outline-none focus:border-black"
              />
              {codeError && <div className="text-[10px] text-red-600 font-bold">{codeError}</div>}
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={applyCode}
                  className="px-2 py-1 rounded-lg bg-[#42634c] text-white text-[10px] font-bold hover:bg-[#334f3d]"
                >
                  적용
                </button>
                <button
                  type="button"
                  onClick={copyCode}
                  className="flex items-center gap-1 px-2 py-1 rounded-lg border border-neutral-200 text-[10px] font-bold text-neutral-600 hover:border-neutral-400"
                >
                  {copied ? <Check size={11} /> : <Copy size={11} />} 현재 구성 복사
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* 실시간 단면 — "116" 이 무슨 뜻인지 눈으로 보이게 하는 부분 */}
      <div className="shrink-0">
        <div className="flex items-center gap-1 text-[10px] text-neutral-400 font-bold mb-1">
          <Layers size={11} /> 미리보기
        </div>
        <FlatCrossSection spec={spec} />
      </div>
    </div>
  );
}

/** 생성 버튼 비활성 판정용 — 편집기 상태가 유효한가. */
export function flatSpecError(spec: FlatSpec): string | null {
  const v = validateFlatSpec(spec);
  return v.ok ? null : v.error;
}
