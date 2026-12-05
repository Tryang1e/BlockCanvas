"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { unlinkDiscord } from "@/app/actions/discord";
import { roleLabel } from "@/lib/roles";
import { MINECRAFT_LINK_HINT } from "@/lib/minecraftLinkHelp";
import { MinecraftLinkFaq } from "@/components/auth/MinecraftLinkHelp";

interface Props {
  creatorName: string;
  displayName: string | null;
  role: string;
  dashboardHref: string;
  discord: { id: string; username: string | null } | null;
  minecraft: { uuid: string; username: string | null } | null;
  discordConfigured: boolean;
  minecraftConnectHref: string;
  minecraftConfigured: boolean;
  /** 이메일 로그인(없으면 null) — 추가는 대시보드 연동 화면의 기존 기능으로 보낸다. */
  email: string | null;
  emailAddHref: string;
  /** Discord 로 가입해 이메일·비밀번호가 없는 계정 — 이메일은 선택, Discord 해제 불가(로그인 수단이 사라짐). */
  discordOnly: boolean;
  /** 일반 회원이 건축 권한까지 남은 것(다 했으면 null). */
  buildTodo: string[] | null;
}

export default function HubConnections(props: Props) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);

  const disconnectDiscord = async () => {
    if (!confirm("Discord 연결을 해제할까요?")) return;
    setBusy("discord");
    try {
      const res = await unlinkDiscord();
      if (res?.success) {
        router.replace("/auth");
        router.refresh();
        return;
      }
      alert(res?.error || "연결 해제에 실패했습니다.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-2.5">
      {/* 로그인된 계정 정체성 */}
      {/* 하우스 라이트 고정 — 페이지 셸(크림+화이트 카드)과 톤 일치, dark: 변형 제거 */}
      <div className="flex items-center justify-between gap-3 bg-[#FAF9F5] border border-neutral-200 rounded-2xl p-3.5">
        <div className="min-w-0">
          <div className="font-bold text-sm text-neutral-900 truncate">
            {props.displayName || props.creatorName}
          </div>
          <div className="text-xs text-neutral-400 truncate">
            @{props.creatorName} · {roleLabel(props.role)}
          </div>
        </div>
        <a
          href={props.dashboardHref}
          className="text-xs px-3.5 py-2 rounded-xl bg-black text-white font-bold hover:bg-neutral-800 transition-colors whitespace-nowrap"
        >
          내 대시보드
        </a>
      </div>

      {/* Discord 연결 */}
      <ConnectionCard
        name="Discord"
        color="#5865F2"
        connected={!!props.discord}
        label={props.discord?.username || props.discord?.id || null}
        connectHref="/api/auth/discord/start"
        configured={props.discordConfigured}
        busy={busy === "discord"}
        onDisconnect={props.discordOnly ? undefined : disconnectDiscord}
      />

      {/* 마인크래프트 — Microsoft 정품 로그인으로 연동(미설정 시 안내). 해제는 대시보드에서. */}
      <ConnectionCard
        name="Minecraft"
        color="#3AAE4F"
        connected={!!props.minecraft}
        label={props.minecraft?.username || props.minecraft?.uuid || null}
        connectHref={props.minecraftConnectHref}
        configured={props.minecraftConfigured}
        note="설정 필요"
        busy={false}
      />
      {!props.minecraft && props.minecraftConfigured && (
        <div className="px-1 space-y-1.5">
          <p className="text-[11px] text-neutral-400">{MINECRAFT_LINK_HINT}</p>
          <MinecraftLinkFaq />
        </div>
      )}

      {/* 이메일 로그인 — Discord 가입은 선택, 이메일 가입은 이미 있음 */}
      <ConnectionCard
        name="이메일"
        color="#262626"
        connected={!!props.email}
        label={props.email}
        connectHref={props.emailAddHref}
        configured
        connectLabel="추가"
        emptySub={props.discordOnly ? "선택 — 지금은 Discord로 로그인해요" : "없음"}
        busy={false}
      />

      {props.buildTodo && props.buildTodo.length > 0 && (
        <p className="text-[11px] text-neutral-500 text-center pt-1">
          건축하려면 남은 것: <b className="font-bold text-neutral-700">{props.buildTodo.join(" · ")}</b>
        </p>
      )}

      <div className="text-center pt-3">
        <a
          href="/api/auth/hub/logout"
          className="text-xs text-neutral-400 hover:text-black transition-colors"
        >
          로그아웃
        </a>
      </div>
    </div>
  );
}

function CardShell({
  name,
  color,
  sub,
  children,
}: {
  name: string;
  color: string;
  sub: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-3 bg-[#FAF9F5] border border-neutral-200 rounded-2xl p-3.5">
      <div className="flex items-center gap-3 min-w-0">
        <span
          className="w-9 h-9 rounded-xl flex items-center justify-center font-black text-white shrink-0 text-sm"
          style={{ backgroundColor: color }}
        >
          {name[0]}
        </span>
        <div className="min-w-0">
          <div className="font-bold text-sm text-neutral-900">{name}</div>
          <div className="text-xs text-neutral-400 truncate">{sub}</div>
        </div>
      </div>
      {children}
    </div>
  );
}

function ConnectionCard({
  name,
  color,
  connected,
  label,
  connectHref,
  configured,
  note,
  busy,
  onDisconnect,
  connectLabel = "연결",
  emptySub = "연결 안 됨",
}: {
  name: string;
  color: string;
  connected: boolean;
  label: string | null;
  connectHref?: string;
  configured: boolean;
  note?: string;
  busy: boolean;
  onDisconnect?: () => void;
  connectLabel?: string;
  emptySub?: string;
}) {
  return (
    <CardShell name={name} color={color} sub={connected ? label || "연결됨" : emptySub}>
      {connected ? (
        onDisconnect ? (
          <button
            onClick={onDisconnect}
            disabled={busy}
            className="text-xs px-3.5 py-2 rounded-xl bg-white border border-neutral-200 text-neutral-500 hover:text-rose-600 hover:border-rose-200 transition-colors disabled:opacity-50 whitespace-nowrap"
          >
            {busy ? "..." : "해제"}
          </button>
        ) : (
          <span className="text-[10px] text-emerald-500 font-bold whitespace-nowrap">연결됨</span>
        )
      ) : configured && connectHref ? (
        <a
          href={connectHref}
          className="text-xs px-3.5 py-2 rounded-xl text-white font-bold hover:opacity-90 transition-opacity whitespace-nowrap"
          style={{ backgroundColor: color }}
        >
          {connectLabel}
        </a>
      ) : (
        <span className="text-[10px] text-neutral-400 whitespace-nowrap">{note || "설정 필요"}</span>
      )}
    </CardShell>
  );
}
