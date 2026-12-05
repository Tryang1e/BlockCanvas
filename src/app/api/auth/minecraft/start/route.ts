import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { cookies } from "next/headers";
import { verifySession } from "@/lib/session";
import { buildAuthorizeUrl, isOAuthConfigured, MC_RETURN_COOKIE } from "@/lib/minecraftOAuth";
import { oauthRedirectUri, publicUrl, creatorUrl } from "@/lib/publicUrl";

/**
 * GET /api/auth/minecraft/start?return=hub
 * 로그인된 크리에이터가 대시보드/허브에서 마크(정품) 계정을 연동한다(결과를 본인 Profile 에 붙인다).
 * 중앙화: 대시보드/허브 버튼이 단일 호스트(auth.<base>)로 보내므로 redirect_uri 도 단일(Azure 등록 1개).
 * redirect_uri 는 요청의 공개 호스트에서 동적 생성(터널 대응).
 * return=hub 면 결과를 허브로, 아니면 지금처럼 대시보드 연동 화면으로 돌려보낸다.
 */
export async function GET(req: NextRequest) {
  const cookieStore = await cookies();
  const toHub = req.nextUrl.searchParams.get("return") === "hub";

  const creatorName = verifySession(cookieStore.get("session")?.value);
  if (!creatorName) return NextResponse.redirect(publicUrl(req, "/"));
  if (!isOAuthConfigured()) {
    return NextResponse.redirect(
      toHub
        ? publicUrl(req, "/auth?mc_error=oauth_not_configured")
        : creatorUrl(req, creatorName, `/dashboard/connections?mc_error=oauth_not_configured`)
    );
  }

  const state = crypto.randomBytes(16).toString("hex");
  const redirectUri = oauthRedirectUri(req, "/api/auth/minecraft/callback");
  const res = NextResponse.redirect(buildAuthorizeUrl(state, redirectUri));
  const opts = {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    maxAge: 600,
    path: "/",
  };
  res.cookies.set("mc_oauth_state", state, opts);
  // 이전 시도의 표시가 남지 않게 매번 덮어쓴다(대시보드에서 시작하면 지운다).
  if (toHub) res.cookies.set(MC_RETURN_COOKIE, "hub", opts);
  else res.cookies.set(MC_RETURN_COOKIE, "", { ...opts, maxAge: 0 });
  return res;
}
