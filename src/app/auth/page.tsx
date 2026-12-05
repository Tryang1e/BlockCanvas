import { cookies, headers } from "next/headers";
import Image from "next/image";
import { verifySession } from "@/lib/session";
import { sessionProfile } from "@/lib/server-auth";
import { isDiscordOAuthConfigured } from "@/lib/discordOAuth";
import { isOAuthConfigured as isMinecraftOAuthConfigured } from "@/lib/minecraftOAuth";
import { DISCORD_SIGNUP_COOKIE, decodePendingDiscordSignup, suggestDiscordNickname } from "@/lib/discordSignup";
import { isDiscordOnlyAccount, verificationSteps } from "@/lib/roles";
import HubConnections from "@/components/auth/HubConnections";
import DiscordIcon from "@/components/auth/DiscordIcon";
import DiscordSignupForm from "@/components/auth/DiscordSignupForm";
import { MinecraftLinkHelpCard } from "@/components/auth/MinecraftLinkHelp";

export const dynamic = "force-dynamic";

function hubErrorText(code: string): string {
  switch (code) {
    case "invalid_state":
      return "보안 검증에 실패했습니다. 다시 시도해주세요.";
    case "oauth_failed":
      return "인증에 실패했습니다. 다시 시도해주세요.";
    case "discord_not_configured":
      return "Discord 로그인이 아직 설정되지 않았습니다.";
    case "not_guild_member":
      return "먼저 Discord 서버에 참여한 뒤 다시 시도해 주세요.";
    case "guild_check_failed":
      return "Discord 서버 참여 확인에 실패했습니다. 잠시 후 다시 시도해 주세요.";
    case "signup_closed":
      return "현재 회원가입을 받고 있지 않습니다.";
    case "staff_2fa_required":
      return "관리자·매니저 계정은 2단계 인증을 켠 뒤에 Discord로 로그인할 수 있어요. 지금은 이메일로 로그인해 주세요.";
    case "staff_2fa_required_no_email":
      return "관리자·매니저 계정은 2단계 인증을 켠 뒤에 Discord로 로그인할 수 있어요. 이 계정은 이메일 로그인이 없어 지금은 로그인할 수 없으니 운영진에게 문의해 주세요.";
    case "discord_ambiguous":
      return "이 Discord 계정이 여러 계정에 연결돼 있어 Discord로 로그인할 수 없어요. 이메일로 로그인하거나 운영진에게 문의해 주세요.";
    case "access_denied":
      return "Discord 로그인을 취소했어요.";
    default:
      // 콜백이 encodeURIComponent 로 한 번 실어 보낸 문구 — searchParams 는 이미 풀린 값이라 그대로 쓴다.
      // (다시 풀면 정지 사유의 "100%" 같은 % 에서 URIError 가 나 정지 안내가 사라진다.)
      return code;
  }
}

/** 현재 공개 호스트(auth.craftopia.work)에서 베이스 도메인을 구해 대시보드 절대 URL 생성. */
async function buildDashboardHref(creatorName: string): Promise<string> {
  const h = await headers();
  const host = h.get("x-forwarded-host") || h.get("host") || "craftopia.work";
  const isLocal = host.includes("localhost") || host.includes("127.0.0.1");
  const proto = !isLocal || h.get("x-forwarded-proto") === "https" ? "https" : "http";
  // auth.craftopia.work → craftopia.work / auth.localhost:3000 → localhost:3000
  const baseDomain = isLocal ? host.split(".").slice(-1).join(".") : host.split(".").slice(-2).join(".");
  return `${proto}://${creatorName}.${baseDomain}/dashboard`;
}

/** 메인(루트) 도메인 절대 URL. auth.craftopia.work → craftopia.work 로 가입/로그인을 보낸다. */
async function buildMainUrl(path: string): Promise<string> {
  const h = await headers();
  const host = h.get("x-forwarded-host") || h.get("host") || "craftopia.work";
  const isLocal = host.includes("localhost") || host.includes("127.0.0.1");
  const proto = !isLocal || h.get("x-forwarded-proto") === "https" ? "https" : "http";
  const baseDomain = isLocal ? host.split(".").slice(-1).join(".") : host.split(".").slice(-2).join(".");
  return `${proto}://${baseDomain}${path}`;
}

/**
 * 마크 OAuth 중앙화: MS 로그인 시작 URL을 단일 호스트(auth.<base>) 기준 절대경로로 만든다.
 * (대시보드 connections 의 buildMsLoginUrl 과 동일 규칙 — Azure redirect_uri 1개를 공유)
 */
async function buildMsLoginUrl(): Promise<string> {
  const h = await headers();
  const host = h.get("x-forwarded-host") || h.get("host") || "craftopia.work";
  const isLocal = host.includes("localhost") || host.includes("127.0.0.1");
  const proto = !isLocal || h.get("x-forwarded-proto") === "https" ? "https" : "http";
  const base = isLocal ? host : host.split(".").slice(-2).join(".");
  const authHost = isLocal ? host : `auth.${base}`;
  return `${proto}://${authHost}/api/auth/minecraft/start`;
}

export default async function AuthHubPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const sp = await searchParams;
  const cookieStore = await cookies();
  // 대시보드·액션과 같은 판정(서명·만료 + token_version 대조) — 다른 곳에서 비밀번호를 바꿔 해지된 세션은
  // 로그아웃 화면을 본다(전에는 옛 계정 화면이 보이고 Discord "연결"이 조용히 아무 일도 안 했다).
  const profile = await sessionProfile();

  const connectedMsg = sp.mc_linked === "1"
    ? "마인크래프트 연결 완료"
    : sp.connected
    ? sp.connected === "discord"
      ? "Discord 연결 완료"
      : sp.connected === "login"
        ? "Discord로 로그인했어요."
      : sp.connected === "signup"
        ? "가입을 마쳤어요! 건축하려면 마인크래프트 계정을 연결해 주세요."
      : sp.connected === "patreon"
        ? sp.sub === "1"
          ? "Patreon 후원 연결 완료 — 구독이 적용되었습니다."
          : sp.sub === "pending"
            ? "Patreon 계정은 연결됐지만 구독 적용에 일시적으로 실패했습니다. 잠시 후 다시 연결해주세요."
            : "Patreon 계정이 연결되었습니다. (활성 후원자가 아니라 구독 혜택은 적용되지 않았습니다)"
        : "로그인되었습니다"
    : null;
  const errorMsg = sp.error ? hubErrorText(sp.error) : null;
  // 미가입자(not_guild_member) 에러일 때만 "서버 참여하기" 초대 버튼을 노출한다.
  // 초대 링크는 env(DISCORD_INVITE_URL)로 관리(만료·변경 대비)하며, 미설정 시 기본 초대 링크로 폴백.
  const guildInviteUrl =
    sp.error === "not_guild_member" ? (process.env.DISCORD_INVITE_URL || "https://discord.gg/xbA5Y5QWf5") : null;

  const dashboardHref = profile ? await buildDashboardHref(profile.creator_name) : null;
  // 허브에서 시작한 마크 연동은 결과도 허브로 돌아온다(return=hub).
  const msLoginUrl = profile ? `${await buildMsLoginUrl()}?return=hub` : null;
  const discordOnly = profile ? isDiscordOnlyAccount(profile) : false;
  // 일반 회원이 건축 권한(3종)까지 남은 것 — /minecraft 잠금 화면과 같은 단계 목록(roles.verificationSteps).
  // Discord 가입은 이메일 단계가 없다.
  const buildTodo =
    profile && (profile.role || "user").toLowerCase() === "user"
      ? verificationSteps(profile).filter((s) => !s.done).map((s) => s.label)
      : null;
  // 비로그인 시 이메일 로그인/가입은 메인 도메인에서.
  // ?auth=true 마킹: 로그인/가입 완료 후 대시보드가 아니라 이 허브로 자동 복귀시킨다.
  const loginHref = profile ? null : await buildMainUrl("/login?auth=true");
  // auth 호스트는 /api 밖의 모든 경로를 허브로 돌리므로 약관·처리방침은 메인 도메인 주소로 건다.
  const termsHref = await buildMainUrl("/terms");
  const privacyHref = await buildMainUrl("/privacy");
  const discordConfigured = isDiscordOAuthConfigured();
  // 가입 중단(ENABLE_SIGNUP=false) 중에는 로그인만 안내한다 — 콜백·가입 액션도 가입을 거절한다.
  const signupOpen = process.env.ENABLE_SIGNUP !== "false";
  // Discord 콜백이 남긴 가입 대기 신원(15분, 서명) — 비로그인일 때만 '가입 마무리'를 보여준다.
  const pendingSignup = profile
    ? null
    : decodePendingDiscordSignup(verifySession(cookieStore.get(DISCORD_SIGNUP_COOKIE)?.value));

  return (
    // 하우스 디자인: 크림 캔버스(#FAF9F5) + CAD 그리드 — 랜딩/탐색/갤러리와 동일 언어(라이트 고정)
    <div className="relative min-h-screen w-full flex items-center justify-center bg-[#FAF9F5] overflow-hidden px-6 py-20">
      <div
        className="absolute inset-0 pointer-events-none"
        style={{
          backgroundImage:
            'linear-gradient(to right, #E2E2D933 1px, transparent 1px), linear-gradient(to bottom, #E2E2D933 1px, transparent 1px)',
          backgroundSize: '40px 40px',
        }}
      />

      <a
        href="https://craftopia.work"
        className="absolute left-6 top-6 sm:left-10 sm:top-10 z-50 flex items-center gap-2 text-[10px] font-mono font-bold tracking-widest uppercase text-neutral-500 hover:text-black py-2 px-4 rounded-full border border-neutral-200 bg-white hover:border-black transition-colors shadow-sm"
      >
        ← CRAFTOPIA.WORK
      </a>

      {/* 크롭마크 시그니처 카드 — 호버/포커스 시 네 모서리에 도면 재단선 */}
      <div className="bc-cropmark w-full max-w-[460px] bg-white border border-neutral-200 rounded-[24px] p-8 sm:p-10 shadow-[0_24px_80px_rgba(30,32,34,0.06)] relative z-10">
        <div className="flex flex-col items-center text-center mb-8 select-none">
          <p className="text-[9px] font-mono font-bold tracking-[0.25em] text-neutral-400 uppercase mb-5">
            [ AUTH_HUB // ACCOUNT_LINK ]
          </p>
          <div className="flex items-center justify-center gap-2 mb-4">
            <Image src="/logo_icon.png" alt="BlockCanvas Icon" width={40} height={40} className="h-10 w-auto object-contain" />
            <Image src="/logo_text.png" alt="BLOCK CANVAS" width={140} height={32} className="h-6 w-auto object-contain" />
          </div>
          <h1 className="text-2xl font-extrabold tracking-tight text-neutral-900 leading-tight">
            계정 연동<span className="text-[#FF424D]">.</span>
          </h1>
          <p className="text-xs text-neutral-400 mt-2 font-medium tracking-wide">
            Discord · 마인크래프트 계정을 연결하세요
          </p>
        </div>

        {connectedMsg && (
          <div className="mb-5 p-3.5 text-xs font-semibold text-emerald-600 bg-emerald-50/50 border border-emerald-100 rounded-2xl text-center">
            {connectedMsg}
          </div>
        )}
        {errorMsg && (
          <div className="mb-5 p-3.5 text-xs font-semibold text-rose-600 bg-rose-50/50 border border-rose-100 rounded-2xl text-center">
            {errorMsg}
            {sp.detail && (
              <div className="mt-2 text-[10px] font-mono font-normal text-rose-500/80 break-all">
                {sp.detail}
              </div>
            )}
            {guildInviteUrl && (
              <a
                href={guildInviteUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-3 flex items-center justify-center gap-2 w-full py-2.5 rounded-xl font-bold text-xs text-white bg-[#5865F2] hover:bg-[#4752C4] active:scale-[0.99] transition-all"
              >
                <DiscordIcon />
                Discord 서버 참여하기
              </a>
            )}
          </div>
        )}
        {sp.mc_error && (
          <div className="mb-5">
            <MinecraftLinkHelpCard code={sp.mc_error} retryHref={msLoginUrl} />
          </div>
        )}

        {profile ? (
          <HubConnections
            creatorName={profile.creator_name}
            displayName={profile.display_name}
            role={profile.role}
            dashboardHref={dashboardHref || "#"}
            discord={profile.discord_id ? { id: profile.discord_id, username: profile.discord_username } : null}
            minecraft={
              profile.minecraft_uuid ? { uuid: profile.minecraft_uuid, username: profile.minecraft_nick || profile.minecraft_username } : null
            }
            discordConfigured={discordConfigured}
            minecraftConnectHref={msLoginUrl || "#"}
            minecraftConfigured={isMinecraftOAuthConfigured()}
            email={profile.email}
            emailAddHref={`${dashboardHref || ""}/connections`}
            discordOnly={discordOnly}
            buildTodo={buildTodo}
          />
        ) : pendingSignup ? (
          <DiscordSignupForm
            discordUsername={pendingSignup.username}
            suggestedNickname={suggestDiscordNickname(pendingSignup)}
            emailLoginHref={loginHref || "/login"}
            privacyHref={privacyHref}
          />
        ) : (
          <div className="space-y-3">
            {discordConfigured && (
              <a
                href="/api/auth/discord/start?return=hub"
                className="flex items-center justify-center gap-2 w-full py-3.5 rounded-2xl font-bold text-sm text-white bg-[#5865F2] shadow-sm hover:bg-[#4752C4] active:scale-[0.99] transition-all"
              >
                <DiscordIcon />
                {signupOpen ? "Discord로 로그인 / 가입" : "Discord로 로그인"}
              </a>
            )}
            <a
              href={loginHref || "/login"}
              className={
                discordConfigured
                  ? "flex items-center justify-center gap-2 w-full py-3.5 rounded-2xl font-bold text-sm text-neutral-800 bg-white border border-neutral-200 shadow-sm hover:border-black active:scale-[0.99] transition-all"
                  : "flex items-center justify-center gap-2 w-full py-3.5 rounded-2xl font-bold text-sm text-white bg-black border border-black shadow-sm hover:bg-neutral-800 active:scale-[0.99] transition-all"
              }
            >
              {signupOpen ? "이메일로 로그인 / 회원가입" : "이메일로 로그인"}
            </a>
            <p className="text-[11px] text-neutral-400 text-center pt-2">
              {!signupOpen ? (
                <>지금은 새 계정을 만들 수 없어요. 계정이 있다면 Discord나 이메일로 로그인하세요.</>
              ) : discordConfigured ? (
                <>
                  Discord로 처음 오셨다면 바로 가입할 수 있어요.<br />
                  이메일로 가입한 계정은 이메일로 로그인한 뒤 Discord를 연결하세요.
                </>
              ) : (
                <>
                  먼저 이메일로 가입·로그인하세요.<br />
                  Discord·마인크래프트는 로그인 후 계정에서 연동할 수 있습니다.
                </>
              )}
            </p>
            <p className="text-[10px] text-neutral-400 text-center">
              계속하면{" "}
              <a href={termsHref} target="_blank" rel="noopener noreferrer" className="underline hover:text-black">
                이용약관
              </a>
              {" "}및{" "}
              <a href={privacyHref} target="_blank" rel="noopener noreferrer" className="underline hover:text-black">
                개인정보 처리방침
              </a>
              에 동의하는 것으로 간주됩니다.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
