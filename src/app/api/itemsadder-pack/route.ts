import { NextResponse } from "next/server";
import { createReadStream, promises as fs, type ReadStream } from "fs";
import { Readable } from "stream";
import path from "path";
import { MC_SERVER_DIR } from "@/lib/mcServerDir";
import { openDownloadSession, throttledReadable, type ThrottleSession } from "@/lib/uploadThrottle";
import { guestTransferKey } from "@/lib/transferIdentity";
import { sessionProfile } from "@/lib/server-auth";
import { qosWeight } from "@/lib/qosPolicy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// ItemsAdder external-host 용 — 생성된 리소스팩(output/generated.zip)을 그대로 서빙한다.
// 자체호스팅이라 웹과 MC 서버가 같은 머신 → 디스크에서 직접 읽고, 클라이언트는 craftopia.work(CF 터널)로 받는다.
// simple_self_host(자체 포트/auto 주소)가 터널 환경에서 클라에 안 닿던 문제를 우회한다.
// 경로는 ITEMSADDER_PACK_PATH env 로 덮어쓸 수 있음(기본=프로젝트 루트 기준).
const PACK_PATH =
  process.env.ITEMSADDER_PACK_PATH ||
  path.join(MC_SERVER_DIR, "plugins", "ItemsAdder", "output", "generated.zip");

export async function GET(request: Request) {
  let session: ThrottleSession | null = null;
  let source: ReadStream | undefined;
  let paced: Readable | undefined;
  try {
    const info = await fs.stat(/* turbopackIgnore: true */ PACK_PATH);
    if (!info.isFile() || !Number.isSafeInteger(info.size) || info.size <= 0) throw new Error("Invalid resource pack");
    if (request.signal.aborted) return NextResponse.json({ error: "Request cancelled" }, { status: 499 });
    // Browsers share their account's map/file allowance; sessionless Minecraft clients remain public guests.
    const profile = await sessionProfile();
    if (request.signal.aborted) return NextResponse.json({ error: "Request cancelled" }, { status: 499 });
    session = openDownloadSession(qosWeight(profile?.role), profile?.id ?? guestTransferKey(request));
    source = createReadStream(/* turbopackIgnore: true */ PACK_PATH, { highWaterMark: 64 * 1024 });
    paced = throttledReadable(source, session, request.signal);
    const body = Readable.toWeb(paced, { strategy: { highWaterMark: 1, size: () => 1 } }) as ReadableStream<Uint8Array>;
    return new NextResponse(body, {
      status: 200,
      headers: {
        "Content-Type": "application/zip",
        "Content-Length": String(info.size),
        "Content-Disposition": 'attachment; filename="blockcanvas-pack.zip"',
        "Cache-Control": "no-store",
        "X-Accel-Buffering": "no",
      },
    });
  } catch {
    paced?.destroy();
    source?.destroy();
    session?.end();
    return NextResponse.json(
      { error: "ItemsAdder pack not found — 서버에서 /iazip 로 팩을 먼저 생성하세요." },
      { status: 404 }
    );
  }
}
