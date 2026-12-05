import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { buildDiscordAuthorizeUrl, isDiscordOAuthConfigured } from "@/lib/discordOAuth";
import { oauthRedirectUri, publicUrl } from "@/lib/publicUrl";
import { DISCORD_RETURN_COOKIE, parseAuthReturn } from "@/lib/discordSignup";

/**
 * GET /api/auth/discord/start?return=hub|dashboard — Discord 로그인·가입·연동 시작.
 * 버튼은 어느 도메인에 있든 auth 호스트로 보내므로(콜백 주소 1개) 여기 쿠키는 auth 호스트 전용이다.
 * return: 로그인을 마친 뒤 돌아갈 곳(허브 / 내 대시보드). 가입·연동은 항상 허브로 돌아온다.
 */
export async function GET(req: NextRequest) {
  if (!isDiscordOAuthConfigured()) {
    return NextResponse.redirect(publicUrl(req, "/auth?error=discord_not_configured"));
  }
  const state = crypto.randomBytes(16).toString("hex");
  const redirectUri = oauthRedirectUri(req, "/api/auth/discord/callback");
  const res = NextResponse.redirect(buildDiscordAuthorizeUrl(state, redirectUri));
  const opts = {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    maxAge: 600,
    path: "/",
  };
  res.cookies.set("dc_oauth_state", state, opts);
  res.cookies.set(DISCORD_RETURN_COOKIE, parseAuthReturn(req.nextUrl.searchParams.get("return")), opts);
  return res;
}
