import { NextResponse } from "next/server";
import { createReadStream, promises as fs, type ReadStream } from "fs";
import { createHash } from "crypto";
import { Readable } from "stream";
import path from "path";
import { MC_SERVER_DIR } from "@/lib/mcServerDir";
import { openDownloadSession, throttledReadable, type ThrottleSession } from "@/lib/uploadThrottle";
import { guestTransferKey } from "@/lib/transferIdentity";
import { qosWeight } from "@/lib/qosPolicy";
import { uiPackFileName } from "@/lib/uiPack";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// 인게임 다이얼로그 UI 팩(화면용 그림·폰트) — GET /api/ui-pack/<sha1>.zip
//
// 플레이어의 마인크래프트 클라이언트가 직접 받는 주소다(로그인·쿠키 없음). 팩은 모든 플레이어에게 같은 파일이고,
// 플레이어별로 만들어 보내던 상태창 카드 팩(/api/minecraft/status-card)과 달리 화면을 열 때마다 받지 않는다.
//
// 파일은 플러그인(BlockCanvasLink)이 켜질 때 자기 jar 에 든 팩을 plugins/BlockCanvasLink/ui-pack/<sha1>.zip 으로
// 내놓은 것이다. 웹과 마크 서버가 같은 머신이라 디스크에서 그대로 읽는다(ItemsAdder 팩 라우트와 같은 방식).
// 폴더는 UI_PACK_DIR env 로 덮어쓸 수 있다.
//
// 이름이 곧 내용의 SHA-1 이므로 응답은 무기한 캐시해도 된다(immutable) — CDN 이 받아 두면 원본 회선을 쓰지 않는다.
// 그 약속을 서버가 지키도록, 파일 내용의 해시가 이름과 같은 것을 확인한 뒤에만 내보낸다(깨진 파일이 1년짜리
// 캐시에 들어가면 주소를 바꾸기 전에는 되돌릴 수 없다). 실패 응답은 캐시하지 않는다 — 플러그인보다 웹이 먼저
// 배포돼 아직 파일이 없을 때의 404 가 CDN 에 남으면 안 된다.
const PACK_DIR =
  process.env.UI_PACK_DIR ||
  path.join(MC_SERVER_DIR, "plugins", "BlockCanvasLink", "ui-pack");

/** 해시 확인을 위해 통째로 읽는 크기의 상한. 실제 팩은 2MB 안팎이다. */
const MAX_PACK_BYTES = 32 * 1024 * 1024;

/** 이름과 내용이 맞는 것을 확인한 파일: 이름 → "크기:수정시각". 파일이 바뀌면 다시 확인한다. */
const verified = new Map<string, string>();

function notFound() {
  return NextResponse.json(
    { error: "UI pack not found" },
    { status: 404, headers: { "Cache-Control": "no-store", "CDN-Cache-Control": "no-store" } },
  );
}

async function contentMatchesName(target: string, name: string, stamp: string): Promise<boolean> {
  if (verified.get(name) === stamp) return true;
  const sha1 = createHash("sha1").update(await fs.readFile(/* turbopackIgnore: true */ target)).digest("hex");
  if (`${sha1}.zip` !== name) return false;
  verified.set(name, stamp);
  return true;
}

export async function GET(request: Request, context: { params: Promise<{ file: string }> }) {
  // 이 이름은 디스크 경로에 붙는다 — "<소문자 16진수 40자>.zip" 말고는 파일 시스템에 닿기 전에 걸러진다.
  const name = uiPackFileName((await context.params).file);
  if (!name) return notFound();

  let session: ThrottleSession | null = null;
  let source: ReadStream | undefined;
  let paced: Readable | undefined;
  try {
    const target = path.join(PACK_DIR, name);
    const info = await fs.stat(/* turbopackIgnore: true */ target);
    if (!info.isFile() || !Number.isSafeInteger(info.size) || info.size <= 0 || info.size > MAX_PACK_BYTES) {
      throw new Error("Invalid UI pack");
    }
    if (!(await contentMatchesName(target, name, `${info.size}:${info.mtimeMs}`))) {
      console.warn(`[ui-pack] ${name} 의 내용이 이름(SHA-1)과 다릅니다 — 내보내지 않습니다.`);
      throw new Error("UI pack content does not match its name");
    }
    if (request.signal.aborted) return NextResponse.json({ error: "Request cancelled" }, { status: 499 });
    // 게임 클라이언트는 로그인 정보가 없다 — 지도·파일 내려받기와 같은 "손님" 몫의 대역을 나눠 쓴다.
    session = openDownloadSession(qosWeight(null), guestTransferKey(request));
    source = createReadStream(/* turbopackIgnore: true */ target, { highWaterMark: 64 * 1024 });
    paced = throttledReadable(source, session, request.signal);
    const body = Readable.toWeb(paced, { strategy: { highWaterMark: 1, size: () => 1 } }) as ReadableStream<Uint8Array>;
    return new NextResponse(body, {
      status: 200,
      headers: {
        "Content-Type": "application/zip",
        "Content-Length": String(info.size),
        "Content-Disposition": 'attachment; filename="blockcanvas-ui-pack.zip"',
        "Cache-Control": "public, max-age=31536000, immutable",
        "X-Accel-Buffering": "no",
      },
    });
  } catch {
    paced?.destroy();
    source?.destroy();
    session?.end();
    return notFound();
  }
}
