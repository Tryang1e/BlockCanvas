import { NextResponse } from "next/server";
import { createReadStream } from "fs";
import { promises as fs } from "fs";
import { Readable } from "stream";
import { cookies } from "next/headers";
import { prisma } from "@/lib/prisma";
import { verifySessionFull } from "@/lib/session";
import { backupWorld } from "@/app/actions/worlds";
import { parseBackupList } from "@/lib/worldLifecycle";
import { hasCapability } from "@/lib/worldPerms";
import { openDownloadSession, throttledReadable } from "@/lib/uploadThrottle";
import { transferMultiplier } from "@/lib/transferEta";

export const runtime = "nodejs";

// 월드 다운로드(소유자 전용):
//   ?ts=<백업 timestamp> → 백업 리스트의 해당 날짜 zip 을 그대로 스트리밍.
//   ts 없음 + 활성 → 새 백업 후 스트리밍. ts 없음 + 비활성 → 최신 백업 스트리밍.
//   → 압축본을 보내 outbound 용량을 줄이고, 라이브 월드 폴더를 직접 노출하지 않는다.
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const full = verifySessionFull((await cookies()).get("session")?.value);
  if (!full) return NextResponse.json({ error: "로그인이 필요합니다." }, { status: 401 });

  const profile = await prisma.profile.findUnique({ where: { creator_name: full.name.toLowerCase() } });
  if (!profile) return NextResponse.json({ error: "프로필을 찾을 수 없습니다." }, { status: 403 });
  if (profile.token_version !== full.version) return NextResponse.json({ error: "세션이 만료되었습니다. 다시 로그인해 주세요." }, { status: 401 });

  const world = await prisma.minecraftWorld.findUnique({ where: { id } });
  if (!world) {
    return NextResponse.json({ error: "월드를 찾을 수 없습니다." }, { status: 404 });
  }
  if (!hasCapability(world, profile, "download")) {
    return NextResponse.json({ error: "다운로드 권한이 없습니다." }, { status: 403 });
  }

  const backups = parseBackupList(world.backups);
  const tsParam = new URL(request.url).searchParams.get("ts");

  let zipPath: string;
  let chosenTs: number | null = null;
  let chosenVersion: string | null = null;
  if (tsParam) {
    // 특정 날짜의 백업 다운로드
    const found = backups.find((b) => String(b.ts) === tsParam);
    if (!found) return NextResponse.json({ error: "해당 백업을 찾을 수 없습니다." }, { status: 404 });
    zipPath = found.path;
    chosenTs = found.ts;
    chosenVersion = found.targetVersion ?? (found.kind === "legacy-original" ? "original" : null);
  } else if (world.status === "archived") {
    // 비활성: 최신 백업 그대로(잠금 중에도 가능)
    const latestRestorable = backups.find((b) => b.kind === "current")
      ?? backups.find((b) => b.kind === "conversion-recovery")
      ?? backups.find((b) => b.kind === "legacy-original");
    zipPath = latestRestorable?.path || world.backup_path || "";
    chosenTs = latestRestorable?.ts ?? null;
    if (!zipPath) return NextResponse.json({ error: "다운로드할 백업이 없습니다." }, { status: 404 });
  } else {
    // 활성 + ts 없음: 새 백업 후 스트리밍
    const backup = await backupWorld(id, { force: true }); // force=잠금 중에도 허용
    if (!backup.success) {
      return NextResponse.json({ error: backup.error || "백업/다운로드에 실패했습니다." }, { status: 502 });
    }
    if (!backup.backupPath) {
      return NextResponse.json({ error: "백업 경로를 받지 못했습니다." }, { status: 502 });
    }
    zipPath = backup.backupPath;
  }

  // zipPath 는 DB 에서 온 동적 절대경로(MC 서버 backups 폴더). Turbopack 의 정적 파일추적이
  // 프로젝트 전체를 번들에 끌어오지 않도록 동적 fs 인자를 추적 제외 처리한다.
  let size = 0;
  try {
    const st = await fs.stat(/* turbopackIgnore: true */ zipPath);
    size = st.size;
  } catch {
    return NextResponse.json({ error: "백업 파일을 찾을 수 없습니다." }, { status: 502 });
  }

  // 위 backupWorld 가 수 분 걸릴 수 있다 — 대기 중 클라이언트가 취소/이탈했으면 fd·스로틀 세션을
  // 열기 전에 여기서 끝낸다(백업 자체는 이미 완료돼 다음 다운로드가 재사용).
  if (request.signal.aborted) return NextResponse.json({ error: "요청이 취소되었습니다." }, { status: 499 });

  const safeName = (world.name || "world").replace(/[^\w가-힣 .-]/g, "_");
  const dateSuffix = chosenTs ? "_" + new Date(chosenTs).toISOString().slice(0, 10) : "";
  const versionSuffix = chosenVersion ? `_${chosenVersion}` : "";
  const filename = `${safeName}${dateSuffix}${versionSuffix}.zip`;
  const nodeStream = createReadStream(/* turbopackIgnore: true */ zipPath);
  // 아웃바운드 속도 제한(공평 큐잉) — cloudflared 가 서버 회선을 포화시켜 MC 를 끊지 않도록.
  // 총합은 env 값으로 고정, **유저 단위** 가중 배분(creator 이상 2배 지분, 같은 유저 다중 연결은 몫 분할).
  // request.signal 전달 필수 — 클라 이탈 시 세션/fd 정리(throttledReadable 참고).
  const throttle = openDownloadSession(transferMultiplier(profile.role), profile.id);
  const webStream = Readable.toWeb(throttledReadable(nodeStream, throttle, request.signal)) as unknown as ReadableStream<Uint8Array>;

  return new NextResponse(webStream, {
    status: 200,
    headers: {
      "Content-Type": "application/zip",
      "Content-Length": String(size),
      "Content-Disposition": `attachment; filename="world.zip"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      "Cache-Control": "no-store",
    },
  });
}
