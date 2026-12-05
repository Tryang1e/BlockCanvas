import { NextResponse } from "next/server";
import { createReadStream, promises as fs } from "fs";
import { Readable } from "stream";
import { cookies } from "next/headers";
import { prisma } from "@/lib/prisma";
import { verifySessionFull } from "@/lib/session";
import { canUseBuildDashboard } from "@/lib/roles";
import { galleryFileAbs } from "@/lib/blueprintGallery";
import { recordDownloadAndReward } from "@/lib/blueprintPublish";
import { canAccessBlueprint } from "@/lib/blueprintPurchase";
import { getModerationState } from "@/lib/moderation";
import { openDownloadSession, throttledReadable } from "@/lib/uploadThrottle";
import { transferMultiplier } from "@/lib/transferEta";
import { rateLimit } from "@/lib/rate-limit";
import { guestTransferKey } from "@/lib/transferIdentity";

export const runtime = "nodejs";

// 비로그인(게스트) 다운로드 남용 완화 — IP 단위 횟수 창. 총 대역은 WFQ(openDownloadSession)가 따로 막는다.
const GUEST_MAX_DOWNLOADS = 60;
const GUEST_WINDOW_MS = 10 * 60 * 1000;

function clientIp(request: Request): string {
  return (request.headers.get("cf-connecting-ip") || (request.headers.get("x-forwarded-for") || "").split(",")[0] || "").trim();
}

// 갤러리 파일 다운로드: ?id=<postId> → 원본 .bp/.schem 첨부 스트리밍.
// 공개(published) 무료 블루프린트는 비로그인 게스트도 받을 수 있다. 회원(인증 완료)만 추가로:
// 유료 구매분·본인/스태프의 비공개 게시물에 접근하고, 고유 다운로드 기록·작성자 마일스톤 보상 대상이 된다.
export async function GET(request: Request) {
  const full = verifySessionFull((await cookies()).get("session")?.value);
  const row = full
    ? await prisma.profile.findUnique({
        where: { creator_name: full.name.toLowerCase() },
        select: { id: true, role: true, discord_id: true, discord_in_guild: true, minecraft_uuid: true, email: true, password: true, status: true, suspended_until: true, muted_until: true, moderation_reason: true, token_version: true },
      })
    : null;
  // 세션 무효화 대조(비밀번호 변경으로 token_version 이 오른 구 세션·도난 쿠키) + 인증/정지 게이트.
  // 어느 하나라도 어긋나면 401 로 막지 않고 게스트로 강등한다 — 공개 파일은 누구나 받을 수 있으므로.
  const profile =
    row && full && row.token_version === full.version && canUseBuildDashboard(row) && !getModerationState(row).isBlocked
      ? row
      : null;

  const ip = clientIp(request);
  if (!profile && !rateLimit(`gallery-dl:${ip}`, GUEST_MAX_DOWNLOADS, GUEST_WINDOW_MS)) {
    return NextResponse.json({ error: "다운로드 요청이 너무 많습니다. 잠시 후 다시 시도해주세요." }, { status: 429 });
  }

  const id = new URL(request.url).searchParams.get("id") || "";
  const post = await prisma.blueprintPost.findUnique({
    where: { id },
    select: { id: true, ext: true, title: true, status: true, price: true, author_id: true },
  });
  if (!post) {
    return NextResponse.json({ error: "게시물을 찾을 수 없습니다." }, { status: 404 });
  }
  // 공개(published)가 아닌 게시물(hidden=신고 검토 중 / removed)은 작성자·스태프만 다운로드(격리 콘텐츠 유출 방지).
  const isStaff = profile ? profile.role === "admin" || profile.role === "manager" : false;
  if (post.status !== "published" && !(profile && (post.author_id === profile.id || isStaff))) {
    return NextResponse.json({ error: "게시물을 찾을 수 없습니다." }, { status: 404 });
  }
  // 유료 블루프린트는 구매(또는 작성자/스태프)여야 다운로드 가능 — 게스트는 구매 수단이 없으므로 로그인 안내.
  if (post.price > 0 && !(profile && (await canAccessBlueprint(post, profile)))) {
    return NextResponse.json(
      { error: profile ? "유료 블루프린트입니다. 먼저 구매해주세요." : "유료 블루프린트입니다. 로그인 후 구매해주세요." },
      { status: 402 }
    );
  }

  const abs = galleryFileAbs(post.id, post.ext);
  if (!abs) return NextResponse.json({ error: "잘못된 경로입니다." }, { status: 400 });
  let size = 0;
  try {
    const st = await fs.stat(/* turbopackIgnore: true */ abs);
    if (!st.isFile()) throw new Error("not a file");
    size = st.size;
  } catch {
    return NextResponse.json({ error: "파일을 찾을 수 없습니다." }, { status: 404 });
  }

  // 고유 다운로드 기록 + 마일스톤 보상(best-effort — 스트리밍 전). 무료글만: 유료글은 판매수익이 보상이라 마일스톤 미지급.
  // 게스트(비로그인)는 제외 — 중복을 가려낼 계정 키가 없어 익명 반복 다운로드가 작성자 코인 발행 구멍이 된다.
  // (그래서 다운로드 카운트도 회원 고유 다운로드 기준으로만 오른다.)
  if (profile && post.price <= 0) {
    try {
      await recordDownloadAndReward(post.id, profile.id);
    } catch {
      /* ignore */
    }
  }

  const safeTitle = (post.title || "blueprint").replace(/[^\w가-힣 .()\-]/g, "_").slice(0, 60) || "blueprint";
  const downloadName = `${safeTitle}${post.ext}`;
  // 아웃바운드 속도 제한(공평 큐잉) — 총합은 env 값으로 고정, 유저 단위 가중 배분(creator 이상 2배 지분).
  // 게스트는 IP 를 유저 키로 삼아 기본 가중치(1) 지분만 받는다 — 익명 다운로드가 회원 대역을 잠식하지 않게.
  // request.signal 전달 필수 — 클라 이탈 시 세션/fd 정리(throttledReadable 참고).
  const throttle = openDownloadSession(
    transferMultiplier(profile?.role ?? null),
    profile ? profile.id : guestTransferKey(request)
  );
  const nodeStream = createReadStream(/* turbopackIgnore: true */ abs);
  const webStream = Readable.toWeb(throttledReadable(nodeStream, throttle, request.signal)) as unknown as ReadableStream<Uint8Array>;
  return new NextResponse(webStream, {
    status: 200,
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Length": String(size),
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(downloadName)}`,
      "Cache-Control": "no-store",
    },
  });
}
