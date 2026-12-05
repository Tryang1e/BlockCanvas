import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import type { Profile } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import {
  exchangeCodeForDiscordIdentity,
  isDiscordGuildMember,
  isGuildGateEnabled,
  type DiscordIdentity,
} from "@/lib/discordOAuth";
import { sessionProfile } from "@/lib/server-auth";
import { evaluateBuildAccess } from "@/lib/roleSync";
import { oauthRedirectUri, publicUrl, mainSiteUrl, creatorUrl, cookieDomain, getPublicOrigin } from "@/lib/publicUrl";
import { isIdentityBlockedStrict } from "@/lib/blocklist";
import { signSession } from "@/lib/session";
import { getModerationState, blockedMessage } from "@/lib/moderation";
import { isAdminPanelAccess, hasEmailLogin } from "@/lib/roles";
import { recordLoginAttempt } from "@/lib/opsAudit";
import {
  DISCORD_RETURN_COOKIE,
  DISCORD_SIGNUP_COOKIE,
  DISCORD_SIGNUP_TTL_MS,
  PENDING_2FA_COOKIE,
  PENDING_2FA_TTL_MS,
  discordLoginDecision,
  encodePendingDiscordSignup,
  parseAuthReturn,
  type AuthReturn,
} from "@/lib/discordSignup";

/**
 * GET /api/auth/discord/callback — Discord 로그인·가입·연동.
 *  - 로그인 상태: 현재 Profile 에 discord_id 연결(다른 Profile 이 점유 중이면 거부, 공식 서버 미참여면 거부).
 *  - 비로그인 + 이 Discord 가 연결된 계정 있음: 그 계정으로 로그인(이용정지 거부, 2단계 인증 계정은 코드 확인,
 *    관리자·매니저는 2단계 인증을 켠 경우만).
 *  - 비로그인 + 연결된 계정 없음: 가입. 신원을 15분짜리 서명 쿠키에 담아 허브의 '가입 마무리'(닉네임·만 14세·동의)로 보낸다.
 *    계정은 마무리 폼을 제출해야 만들어진다(actions/discordSignup.ts).
 */
export async function GET(req: NextRequest) {
  const cookieStore = await cookies();
  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const oauthError = url.searchParams.get("error");
  const savedState = cookieStore.get("dc_oauth_state")?.value;
  const ret = parseAuthReturn(cookieStore.get(DISCORD_RETURN_COOKIE)?.value);

  const hub = (q: string) => publicUrl(req, `/auth${q}`);
  const clear = (res: NextResponse) => {
    res.cookies.set("dc_oauth_state", "", { maxAge: 0, path: "/" });
    res.cookies.set(DISCORD_RETURN_COOKIE, "", { maxAge: 0, path: "/" });
    return res;
  };

  if (oauthError) return clear(NextResponse.redirect(hub(`?error=${encodeURIComponent(oauthError)}`)));
  if (!code || !state || !savedState || state !== savedState) {
    return clear(NextResponse.redirect(hub("?error=invalid_state")));
  }

  try {
    const redirectUri = oauthRedirectUri(req, "/api/auth/discord/callback");
    const identity = await exchangeCodeForDiscordIdentity(code, redirectUri);

    // 접근 차단 목록 대조 — 제재 회피(부계정) 방지. 차단된 Discord 계정은 연동·로그인·가입을 모두 거부한다.
    // 조회 장애 시 strict 가 throw → catch(oauth_failed)로 빠져 아무것도 완료하지 않는다(fail-closed).
    if (await isIdentityBlockedStrict("discord_id", identity.id)) {
      return clear(
        NextResponse.redirect(hub(`?error=${encodeURIComponent("이 Discord 계정은 이용이 제한되어 사용할 수 없습니다.")}`))
      );
    }

    const me = await sessionProfile();

    // ── 로그인 상태: 현재 Profile 에 Discord 연결 ──
    if (me) {
      const owner = await prisma.profile.findFirst({ where: { discord_id: identity.id } });
      if (owner && owner.id !== me.id) {
        return clear(
          NextResponse.redirect(hub(`?error=${encodeURIComponent("이 Discord 계정은 이미 다른 계정에 연결되어 있습니다.")}`))
        );
      }
      const guild = await checkGuild(identity.id);
      if (!guild.ok) return clear(NextResponse.redirect(hub(`?error=${guild.error}`)));
      await prisma.profile.update({
        where: { id: me.id },
        data: { discord_id: identity.id, discord_username: identity.username, discord_in_guild: guild.inGuild },
      });
      // Discord 연결로 3종 인증이 충족됐는지 재평가 → 인게임 건축 권한 자동 반영
      await evaluateBuildAccess(me.id).catch(() => {});
      return clear(NextResponse.redirect(hub("?connected=discord")));
    }

    // ── 비로그인: 연결된 계정이 있으면 로그인, 없으면 가입 마무리로 ──
    // discord_id 는 DB 에서 unique 가 아니다 — 두 계정 이상에 걸려 있으면 아무 쪽으로도 로그인시키지 않는다(임의 선택 금지).
    const owners = await prisma.profile.findMany({ where: { discord_id: identity.id }, take: 2 });
    if (owners.length > 1) {
      await recordLoginAttempt(`discord:${identity.id}`, clientIp(req), false, "discord_ambiguous");
      return clear(NextResponse.redirect(hub("?error=discord_ambiguous")));
    }
    if (owners.length === 1) return clear(await loginWithDiscord(req, owners[0], identity, ret));
    return clear(await startDiscordSignup(req, identity));
  } catch (error: unknown) {
    console.error("Discord callback error:", error instanceof Error ? error.message : String(error));
    return clear(NextResponse.redirect(hub("?error=oauth_failed")));
  }
}

/**
 * 공식 Discord 서버(길드) 참여 확인 — 연동·가입 공용(같은 규칙).
 *  - 게이트 켜짐(봇 토큰+길드 ID): 멤버면 통과, 아니면 not_guild_member. 조회 장애(429·네트워크)는 fail-closed(guild_check_failed).
 *  - 게이트 꺼짐: 운영에서는 설정 누락으로 보고 미인증(inGuild=false) — 연동은 그대로 통과, 가입은 거절(startDiscordSignup).
 *    개발/로컬은 3종 흐름 테스트를 위해 true.
 */
async function checkGuild(
  discordId: string
): Promise<{ ok: true; inGuild: boolean } | { ok: false; error: "not_guild_member" | "guild_check_failed" }> {
  if (!isGuildGateEnabled()) return { ok: true, inGuild: process.env.NODE_ENV !== "production" };
  try {
    const member = await isDiscordGuildMember(discordId);
    // 미가입자 — 허브가 이 코드를 보고 안내 메시지 + "서버 참여하기" 초대 버튼을 함께 띄운다.
    return member ? { ok: true, inGuild: true } : { ok: false, error: "not_guild_member" };
  } catch {
    return { ok: false, error: "guild_check_failed" };
  }
}

function clientIp(req: NextRequest): string {
  return (req.headers.get("cf-connecting-ip") || (req.headers.get("x-forwarded-for") || "").split(",")[0] || "").trim();
}

async function loginWithDiscord(
  req: NextRequest,
  owner: Profile,
  identity: DiscordIdentity,
  ret: AuthReturn
): Promise<NextResponse> {
  const hub = (q: string) => publicUrl(req, `/auth${q}`);
  const who = `discord:${identity.id}`;
  const ip = clientIp(req);
  const secure = getPublicOrigin(req).startsWith("https");

  // 제재 게이트: 이용정지/영구차단 계정은 세션을 발급하지 않는다(이메일 로그인과 같은 기준).
  const mod = getModerationState(owner);
  if (mod.isBlocked) {
    await recordLoginAttempt(who, ip, false, "blocked");
    return NextResponse.redirect(hub(`?error=${encodeURIComponent(blockedMessage(mod))}`));
  }

  const decision = discordLoginDecision({
    isStaff: isAdminPanelAccess(owner.role),
    twoFactorEnabled: owner.two_factor_enabled && !!owner.two_factor_secret,
  });
  if (decision === "staff_needs_2fa") {
    await recordLoginAttempt(who, ip, false, "discord_staff_no_2fa");
    // 이메일 로그인이 없는 계정에 "이메일로 로그인하세요"는 길이 없는 안내 — 운영진 문의로 보낸다.
    return NextResponse.redirect(hub(`?error=${hasEmailLogin(owner) ? "staff_2fa_required" : "staff_2fa_required_no_email"}`));
  }
  if (decision === "needs_2fa") {
    // 6자리 코드 화면은 메인 도메인 /login 에 있다 → 임시 토큰을 .craftopia.work 공유 쿠키로 넘긴다(주소창에 안 실음).
    const res = NextResponse.redirect(mainSiteUrl(req, `/login?step=2fa${ret === "hub" ? "&auth=true" : ""}`));
    res.cookies.set(PENDING_2FA_COOKIE, signSession(`${owner.creator_name}:temp_2fa`, 0, PENDING_2FA_TTL_MS), {
      httpOnly: true,
      secure,
      sameSite: "lax",
      path: "/",
      domain: cookieDomain(req),
      maxAge: PENDING_2FA_TTL_MS / 1000,
    });
    return res;
  }

  const res = NextResponse.redirect(
    ret === "dashboard" ? creatorUrl(req, owner.creator_name, "/dashboard") : hub("?connected=login")
  );
  res.cookies.set("session", signSession(owner.creator_name, owner.token_version), {
    httpOnly: true,
    secure,
    sameSite: "lax",
    path: "/",
    domain: cookieDomain(req),
    maxAge: 60 * 60 * 24 * 30, // 30일
  });
  await recordLoginAttempt(who, ip, true, "discord");
  try {
    if (owner.discord_username !== identity.username) {
      await prisma.profile.update({ where: { id: owner.id }, data: { discord_username: identity.username } });
    }
    await prisma.creatorLog.create({
      data: { creator_name: owner.creator_name, action: "LOGIN", details: `Discord 로그인 (${owner.role || "user"})` },
    });
  } catch {
    /* 기록 실패는 로그인을 막지 않음 */
  }
  return res;
}

async function startDiscordSignup(req: NextRequest, identity: DiscordIdentity): Promise<NextResponse> {
  const hub = (q: string) => publicUrl(req, `/auth${q}`);
  if (process.env.ENABLE_SIGNUP === "false") return NextResponse.redirect(hub("?error=signup_closed"));

  // 가입도 연동과 같은 규칙 — 공식 Discord 서버에 참여한 사람만.
  const guild = await checkGuild(identity.id);
  if (!guild.ok) return NextResponse.redirect(hub(`?error=${guild.error}`));
  // 운영에서 참여 확인 설정(봇 토큰·길드 ID)이 빠지면 참여를 확인할 수 없다 → 새 계정은 만들지 않는다(fail-closed).
  if (!guild.inGuild) return NextResponse.redirect(hub("?error=guild_check_failed"));

  const pending = encodePendingDiscordSignup({
    id: identity.id,
    username: identity.username,
    globalName: identity.globalName,
    inGuild: guild.inGuild,
  });
  const res = NextResponse.redirect(hub(""));
  // auth 호스트 전용 쿠키(도메인 미지정) — 마무리 폼도 허브(auth 호스트)에서 제출된다.
  res.cookies.set(DISCORD_SIGNUP_COOKIE, signSession(pending, 0, DISCORD_SIGNUP_TTL_MS), {
    httpOnly: true,
    secure: getPublicOrigin(req).startsWith("https"),
    sameSite: "lax",
    path: "/",
    maxAge: DISCORD_SIGNUP_TTL_MS / 1000,
  });
  return res;
}
