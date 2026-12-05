import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { prisma } from "@/lib/prisma";
import { sessionProfile } from "@/lib/server-auth";
import { exchangeCodeForIdentity, MinecraftOAuthError, MC_RETURN_COOKIE } from "@/lib/minecraftOAuth";
import { oauthErrorParamCode } from "@/lib/minecraftLinkHelp";
import { evaluateBuildAccess } from "@/lib/roleSync";
import { oauthRedirectUri, publicUrl, creatorUrl } from "@/lib/publicUrl";
import { isIdentityBlockedStrict } from "@/lib/blocklist";
import { refreshMinecraftIdentitySnapshots } from "@/lib/minecraftIdentitySnapshots";
import { minecraftUuidVariants, sameMinecraftUuid } from "@/lib/minecraftUuid";
import { pushWorldAccess } from "@/lib/worldManage";

/**
 * GET /api/auth/minecraft/callback
 * 로그인된 크리에이터 Profile 에 마크(정품 Java) 계정을 연동한다.
 * redirect_uri / 리다이렉트 대상 모두 공개 호스트 기준(터널 대응).
 * 실패는 원인 코드(minecraftLinkHelp 의 MinecraftLinkErrorCode)로 넘겨 화면이 원인별 안내를 보여주게 한다.
 */
export async function GET(req: NextRequest) {
  const cookieStore = await cookies();
  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const oauthError = url.searchParams.get("error");
  const savedState = cookieStore.get("mc_oauth_state")?.value;
  const toHub = cookieStore.get(MC_RETURN_COOKIE)?.value === "hub";
  const redirectUri = oauthRedirectUri(req, "/api/auth/minecraft/callback");

  const clear = (res: NextResponse) => {
    res.cookies.set("mc_oauth_state", "", { maxAge: 0, path: "/" });
    res.cookies.set(MC_RETURN_COOKIE, "", { maxAge: 0, path: "/" });
    return res;
  };

  const profile = await sessionProfile();
  if (!profile) return clear(NextResponse.redirect(publicUrl(req, "/")));
  const creatorName = profile.creator_name;

  // 중앙화: OAuth 가 auth.<base> 에서 처리된다. 허브에서 시작했으면 허브로, 아니면 본인 대시보드 연동 화면으로.
  const accountUrl = (params: Record<string, string>) => {
    const qs = new URLSearchParams(params).toString();
    if (toHub) return publicUrl(req, `/auth${qs ? `?${qs}` : ""}`).toString();
    return creatorUrl(req, creatorName, `/dashboard/connections${qs ? `?${qs}` : ""}`);
  };

  if (oauthError) return clear(NextResponse.redirect(accountUrl({ mc_error: oauthErrorParamCode(oauthError) })));
  if (!code || !state || !savedState || state !== savedState) {
    return clear(NextResponse.redirect(accountUrl({ mc_error: "invalid_state" })));
  }

  try {
    const identity = await exchangeCodeForIdentity(code, redirectUri);

    // 접근 차단 목록 대조 — 제재 회피(부계정) 방지. 차단된 마크 계정은 연동을 거부한다.
    // 조회 장애 시 strict 가 throw → 아래 연동(update) 대신 catch 로 빠져 연동을 완료하지 않는다(fail-closed).
    if (await isIdentityBlockedStrict("minecraft_uuid", identity.uuid)) {
      return clear(NextResponse.redirect(accountUrl({ mc_error: "blocked" })));
    }

    const existing = await prisma.profile.findFirst({
      where: { minecraft_uuid: { in: minecraftUuidVariants(identity.uuid) } },
    });
    if (existing && existing.id !== profile.id) {
      return clear(NextResponse.redirect(accountUrl({ mc_error: "already_linked" })));
    }

    const sameAccount = sameMinecraftUuid(profile.minecraft_uuid, identity.uuid);
    const retainedNick = sameAccount ? profile.minecraft_nick : null;
    await prisma.profile.update({
      where: { id: profile.id },
      // 같은 UUID의 공식 계정명 갱신은 CMI 닉을 보존하고, 다른 계정 재연동일 때만 이전 닉 사본을 지운다.
      data: { minecraft_uuid: identity.uuid, minecraft_username: identity.username, minecraft_nick: retainedNick },
    });
    await refreshMinecraftIdentitySnapshots({
      uuid: identity.uuid,
      username: identity.username,
      nickname: retainedNick,
    }).catch(() => {});

    // Profile.id 소유 월드는 계정 재연동 뒤 새 UUID를 소유자 권한으로 즉시 재바인딩한다.
    // 플러그인의 access 목록은 전체 교체라 이전 UUID의 월드 권한도 함께 제거된다.
    const ownedWorlds = await prisma.minecraftWorld.findMany({
      where: { owner_id: profile.id, mv_world: { not: null } },
      select: { mv_world: true, trusted_players: true },
    });
    for (const world of ownedWorlds) {
      await pushWorldAccess(world.mv_world, identity.uuid, world.trusted_players).catch(() => {});
    }
    // MS OAuth 로 마크 연동했으니 3종 인증 충족 여부 재평가 → 인게임 건축 권한 자동 반영
    await evaluateBuildAccess(profile.id).catch(() => {});
    return clear(NextResponse.redirect(accountUrl({ mc_linked: "1" })));
  } catch (error: unknown) {
    console.error("Minecraft OAuth callback error:", error instanceof Error ? error.message : String(error));
    // Xbox 프로필 없음·한국 본인 인증·자녀 계정·지역·자바 없음은 원인 코드로, 그 밖의 실패는 oauth_failed 로.
    const mcError = error instanceof MinecraftOAuthError ? error.code : "oauth_failed";
    return clear(NextResponse.redirect(accountUrl({ mc_error: mcError })));
  }
}
