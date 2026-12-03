"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2, Network, Plus, Trash2, Send, CircleDot } from "lucide-react";
import {
  listProjectMembers,
  addProjectMember,
  removeProjectMember,
  sendMemberToProject,
  type ProjectMemberRow,
} from "@/app/actions/projectServer";
import { AdminPageHeader } from "@/components/admin/ui";

// 프로젝트 서버 초대(화이트리스트) 관리 — 등재된 마크 UUID 만 프로젝트 서버 로그인 가능.
//  초대: 웹 닉네임 / 마크 계정명 / 마크 UUID. 추방: 즉시 게이트 제외 + 접속 중이면 메인 송환.

function fmt(iso: string) {
  try {
    return new Date(iso).toLocaleString("ko-KR");
  } catch {
    return "—";
  }
}

const SERVER_LABEL: Record<string, string> = { main: "메인 접속 중", project: "프로젝트 접속 중" };

export default function ProjectServerClient() {
  const [members, setMembers] = useState<ProjectMemberRow[]>([]);
  const [configured, setConfigured] = useState(true);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [toast, setToast] = useState<{ type: "success" | "error"; text: string } | null>(null);

  const fetchRows = useCallback(() => {
    return listProjectMembers().then((r) => {
      setMembers(r.members);
      setConfigured(r.projectConfigured);
    }).catch(() => {
      setToast({ type: "error", text: "목록을 불러오지 못했습니다." });
    }).finally(() => { setLoading(false); })
  }, []);
  const load = () => { setLoading(true); return fetchRows() }

  useEffect(() => {
    fetchRows();
  }, [fetchRows]);

  const add = async () => {
    if (!query.trim() || submitting) return;
    setSubmitting(true);
    setToast(null);
    const r = await addProjectMember(query, note);
    if (r.ok) {
      setToast({ type: "success", text: `'${r.name}' 을(를) 프로젝트 서버에 초대했습니다.` });
      setQuery("");
      setNote("");
      await load();
    } else {
      setToast({ type: "error", text: r.error || "초대에 실패했습니다." });
    }
    setSubmitting(false);
  };

  const remove = async (m: ProjectMemberRow) => {
    if (busy) return;
    if (!confirm(`'${m.minecraftUsername ?? m.minecraftUuid}' 의 프로젝트 서버 초대를 해제할까요?\n접속 중이면 메인 서버로 송환됩니다.`)) return;
    setBusy(m.id);
    const r = await removeProjectMember(m.id);
    if (r.ok) {
      setToast({ type: "success", text: "초대를 해제했습니다." });
      await load();
    } else {
      setToast({ type: "error", text: r.error || "해제에 실패했습니다." });
    }
    setBusy(null);
  };

  const sendTo = async (m: ProjectMemberRow) => {
    if (busy) return;
    setBusy(m.id);
    const r = await sendMemberToProject(m.id);
    setToast(r.ok
      ? { type: "success", text: "프로젝트 서버로 이동시켰습니다." }
      : { type: "error", text: r.error || "이동에 실패했습니다." });
    setBusy(null);
  };

  return (
    <div>
      <AdminPageHeader
        title="프로젝트 서버 멤버"
        description="초대된 유저만 프로젝트 서버에 입장할 수 있습니다. 초대는 웹 닉네임·마크 계정명·마크 UUID 로 등록합니다."
        icon={<Network size={18} />}
      />

      {!configured && (
        <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          프로젝트 서버 주소(MINECRAFT_PROJECT_API_URL)가 아직 설정되지 않았습니다 — 초대 목록은 저장되지만,
          게이트/송환은 프로젝트 서버 배포 후 동작합니다.
        </div>
      )}

      {toast && (
        <div
          className={`mb-4 rounded-lg px-4 py-3 text-sm ${
            toast.type === "success"
              ? "border border-emerald-200 bg-emerald-50 text-emerald-800"
              : "border border-red-200 bg-red-50 text-red-700"
          }`}
        >
          {toast.text}
        </div>
      )}

      {/* 초대 등록 */}
      <div className="mb-6 rounded-xl border border-neutral-200 bg-white p-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <label className="flex-1 text-sm">
            <span className="mb-1 block font-medium text-neutral-700">닉네임 / 마크 계정명 / UUID</span>
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && add()}
              placeholder="예: 삼각 또는 Try_ang1e 또는 069a79f4-44e9-…"
              className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm focus:border-neutral-900 focus:outline-none"
            />
          </label>
          <label className="flex-1 text-sm">
            <span className="mb-1 block font-medium text-neutral-700">메모 (선택)</span>
            <input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && add()}
              placeholder="예: 한강 프로젝트 팀"
              className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm focus:border-neutral-900 focus:outline-none"
            />
          </label>
          <button
            onClick={add}
            disabled={submitting || !query.trim()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-neutral-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-40"
          >
            {submitting ? <Loader2 size={15} className="animate-spin" /> : <Plus size={15} />}
            초대
          </button>
        </div>
      </div>

      {/* 목록 */}
      <div className="overflow-x-auto rounded-xl border border-neutral-200 bg-white">
        {loading ? (
          <div className="flex items-center justify-center gap-2 py-12 text-sm text-neutral-500">
            <Loader2 size={16} className="animate-spin" /> 불러오는 중…
          </div>
        ) : members.length === 0 ? (
          <div className="py-12 text-center text-sm text-neutral-500">아직 초대된 유저가 없습니다.</div>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-neutral-200 bg-neutral-50 text-left text-xs text-neutral-500">
                <th className="px-4 py-2.5 font-medium">유저</th>
                <th className="px-4 py-2.5 font-medium">웹 계정</th>
                <th className="px-4 py-2.5 font-medium">상태</th>
                <th className="px-4 py-2.5 font-medium">메모</th>
                <th className="px-4 py-2.5 font-medium">초대</th>
                <th className="px-4 py-2.5 text-right font-medium">동작</th>
              </tr>
            </thead>
            <tbody>
              {members.map((m) => (
                <tr key={m.id} className="border-b border-neutral-100 last:border-0">
                  <td className="px-4 py-2.5">
                    <div className="font-medium text-neutral-900">{m.minecraftUsername ?? "(이름 미상)"}</div>
                    <div className="font-mono text-[11px] text-neutral-400">{m.minecraftUuid}</div>
                  </td>
                  <td className="px-4 py-2.5 text-neutral-700">{m.creatorName ?? "—"}</td>
                  <td className="px-4 py-2.5">
                    {m.onlineServer ? (
                      <span className="inline-flex items-center gap-1 text-emerald-600">
                        <CircleDot size={12} /> {SERVER_LABEL[m.onlineServer] ?? m.onlineServer}
                      </span>
                    ) : (
                      <span className="text-neutral-400">오프라인</span>
                    )}
                  </td>
                  <td className="max-w-[200px] truncate px-4 py-2.5 text-neutral-500">{m.note ?? "—"}</td>
                  <td className="px-4 py-2.5 text-xs text-neutral-500">
                    {m.invitedBy ?? "—"}
                    <div className="text-[11px] text-neutral-400">{fmt(m.createdAt)}</div>
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        onClick={() => sendTo(m)}
                        disabled={busy === m.id || m.onlineServer !== "main"}
                        title="프로젝트 서버로 이동"
                        className="inline-flex items-center gap-1 rounded-md border border-neutral-300 px-2.5 py-1.5 text-xs text-neutral-700 hover:bg-neutral-50 disabled:opacity-35"
                      >
                        <Send size={13} /> 보내기
                      </button>
                      <button
                        onClick={() => remove(m)}
                        disabled={busy === m.id}
                        title="초대 해제"
                        className="inline-flex items-center gap-1 rounded-md border border-red-200 px-2.5 py-1.5 text-xs text-red-600 hover:bg-red-50 disabled:opacity-35"
                      >
                        {busy === m.id ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />} 해제
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
