import { NextRequest, NextResponse } from "next/server";
import { verifyCardUrlSignature } from "@/lib/minecraft";
import { getMinecraftStatus } from "@/lib/minecraftStatus";
import { Readable } from "node:stream";
import { prisma } from "@/lib/prisma";
import { minecraftUuidVariants } from "@/lib/minecraftUuid";
import { qosWeight } from "@/lib/qosPolicy";
import { guestTransferKey } from "@/lib/transferIdentity";
import { openDownloadSession, throttledReadable, type ThrottleSession } from "@/lib/uploadThrottle";
import {
  statusToCardData, renderLinkedTiles, renderUnlinkedTiles, buildResourcePackZip, sha1Hex, loadIaFontAssets,
} from "@/lib/statusCardPack";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// 플레이어별 상태창 카드를 작은 개인 리소스팩(zip)으로 렌더해 반환한다.
// ★ 클라이언트(플레이어 MC)가 setResourcePack 으로 직접 받는 GET URL — 본문 HMAC 대신 단기 서명 토큰 인증.
//   플러그인이 ?uuid&name&exp&sig (sig=HMAC(secret,"uuid:name:exp")) 서명 URL 생성 → 클라가 다운로드.
//   공용 ItemsAdder 팩 전체를 섞지 않고 card_R_C 및 필요한 폰트 자산만 담아 사용자 간 혼선을 막는다.
//   그룹 GUI는 바닐라 아이템만 사용하므로 이 개인 팩과 무관하다.
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  // ign(name)·ttl(exp): 마크 색상코드 글자로 시작하면 팩 URL에서 &n/&e 가 잘려서 안전한 파라미터명 사용.
  const uuid = sp.get("uuid") ?? "";
  const name = sp.get("ign") ?? "";
  if (!uuid || !name || !verifyCardUrlSignature(uuid, name, sp.get("ttl"), sp.get("sig"))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  let session: ThrottleSession | null = null;
  let source: Readable | undefined;
  let paced: Readable | undefined;
  try {
    if (req.signal.aborted) return NextResponse.json({ error: "Request cancelled" }, { status: 499 });
    const status = await getMinecraftStatus(uuid);
    const tiles = status.linked
      ? await renderLinkedTiles(statusToCardData(name, status), await fetchFace(uuid))
      : await renderUnlinkedTiles(name);
    // IA 팩에서 카드 폰트 정의(default.json 카드 provider + char/black.png)만 동봉한다.
    const zip = buildResourcePackZip(tiles, loadIaFontAssets());
    // The signed game UUID resolves to the same profile ID used by web map/file transfers.
    const profile = status.linked ? await prisma.profile.findFirst({
      where: { minecraft_uuid: { in: minecraftUuidVariants(uuid) } }, select: { id: true, role: true },
    }) : null;
    if (req.signal.aborted) return NextResponse.json({ error: "Request cancelled" }, { status: 499 });
    session = openDownloadSession(qosWeight(profile?.role), profile?.id ?? guestTransferKey(req));
    source = Readable.from([zip]);
    paced = throttledReadable(source, session, req.signal);
    const body = Readable.toWeb(paced, { strategy: { highWaterMark: 1, size: () => 1 } }) as ReadableStream<Uint8Array>;
    return new NextResponse(body, {
      status: 200,
      headers: {
        "Content-Type": "application/zip",
        "Content-Length": String(zip.length),
        "X-Accel-Buffering": "no",
        "Content-Disposition": `inline; filename="bc_status_${uuid.replace(/[^0-9a-f-]/gi, "")}.zip"`,
        "X-Pack-Sha1": sha1Hex(zip),
        // 사용자별 ZIP이 CDN/브라우저의 경로 단위 캐시에 섞이지 않도록 모든 계층의 저장을 금지한다.
        "Cache-Control": "private, no-store, no-cache, max-age=0, must-revalidate",
        "CDN-Cache-Control": "no-store",
        "Cloudflare-CDN-Cache-Control": "no-store",
        "Surrogate-Control": "no-store",
      },
    });
  } catch (e: unknown) {
    paced?.destroy();
    source?.destroy();
    session?.end();
    const msg = e instanceof Error ? e.message : String(e);
    return NextResponse.json({ error: "Render failed", detail: msg }, { status: 500 });
  }
}

// 플레이어 얼굴(사각 머리). 네트워크 실패 시 null → 슬롯 프레임만.
async function fetchFace(uuid: string): Promise<Buffer | null> {
  const nodash = uuid.replace(/-/g, "");
  // ⚠ mc-heads 는 가끔 전체를 기본 스티브로 내려보내는 장애가 있어 minotar 를 우선 시도한다.
  for (const u of [`https://minotar.net/avatar/${nodash}/64.png`, `https://mc-heads.net/avatar/${uuid}/64`]) {
    try {
      const r = await fetch(u, { signal: AbortSignal.timeout(4000) });
      if (r.ok) return Buffer.from(await r.arrayBuffer());
    } catch {
      /* 다음 소스 */
    }
  }
  return null;
}
