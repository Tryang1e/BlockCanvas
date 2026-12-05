import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { verifySessionFull } from "@/lib/session";
import {
  resolveSchemAbs,
  walkSchematics,
  safeSchemName,
  safeRelFolder,
  hasValidMagic,
  MAX_FILE_BYTES,
  MAX_FILES,
  ALLOWED_EXT,
} from "@/lib/schematics";
import { resolveSchemAccess } from "@/lib/schematicShares";
import { getQuotaUsage, evaluateQuota } from "@/lib/worldQuotaEnforcement";
import { formatBytes } from "@/lib/worldQuota";
import { acquireUploadSlot, MULTIPART_OVERHEAD_BYTES, readLimitedFormData, UploadRequestError } from "@/lib/upload-request";
import { saveSchematicUploadFile, SchematicUploadBusy, SchematicUploadConflict } from "@/lib/schematicUploadStorage";
import { schematicVersionName } from "@/lib/schematicUpload";

export const runtime = "nodejs";

// 스키매틱 업로드 — 기존 파일은 보존하며 항상 새로운 파일만 생성한다.
export async function POST(request: Request) {
  let release: (() => void) | null = null;
  try {
    const full = verifySessionFull((await cookies()).get("session")?.value);
    if (!full) return NextResponse.json({ error: "로그인이 필요합니다." }, { status: 401 });
    const creatorName = full.name;
    const profile = await prisma.profile.findUnique({ where: { creator_name: creatorName.toLowerCase() } });
    if (!profile) return NextResponse.json({ error: "프로필을 찾을 수 없습니다." }, { status: 403 });
    if (profile.token_version !== full.version) return NextResponse.json({ error: "세션이 만료되었습니다. 다시 로그인해 주세요." }, { status: 401 });

    // 권한은 바디(파일) 버퍼링 전에 검사 → 무권한 요청에서 25MB 낭비 방지. owner/path 는 쿼리 파라미터(?owner=&path=폴더).
    const url = new URL(request.url);
    const ownerId = url.searchParams.get("owner");
    const access = await resolveSchemAccess(profile, ownerId);
    if (!access) {
      // 본인 폴더인데 미연동 → 연동 안내, 공유 폴더인데 권한 없음 → 거부
      if (!ownerId && !profile.minecraft_uuid) return NextResponse.json({ error: "먼저 마인크래프트 계정을 연동해주세요." }, { status: 400 });
      return NextResponse.json({ error: "이 폴더에 접근할 권한이 없습니다." }, { status: 403 });
    }
    if (!access.canWrite) return NextResponse.json({ error: "업로드 권한이 없습니다 (보기 전용 공유)." }, { status: 403 });

    const folder = safeRelFolder(url.searchParams.get("path") || "");
    if (folder === null) return NextResponse.json({ error: "잘못된 폴더 경로입니다." }, { status: 400 });

    release = acquireUploadSlot(profile.id);
    if (!release) return NextResponse.json({ error: "진행 중인 업로드가 많습니다. 잠시 후 다시 시도해주세요." }, { status: 429, headers: { "Retry-After": "5" } });
    const form = await readLimitedFormData(request, MAX_FILE_BYTES + MULTIPART_OVERHEAD_BYTES);
    const file = form.get("file") as File | null;
    if (!(file instanceof File)) return NextResponse.json({ error: "파일이 없습니다." }, { status: 400 });

    const requestedName = form.get("name");
    const safe = safeSchemName(typeof requestedName === "string" && requestedName ? requestedName : file.name);
    if (!safe) return NextResponse.json({ error: `허용되지 않는 파일입니다. (${ALLOWED_EXT.join(", ")} 만 가능)` }, { status: 400 });
    if (requestedName && (typeof requestedName !== "string" || safe !== requestedName || safe.split(".").pop()?.toLowerCase() !== file.name.split(".").pop()?.toLowerCase())) {
      return NextResponse.json({ error: "파일 이름만 바꿀 수 있습니다. 폴더 경로와 확장자는 변경할 수 없습니다." }, { status: 400 });
    }
    if (form.has("replaceVersion") || url.searchParams.has("replaceVersion")) {
      return NextResponse.json({ error: "기존 파일 덮어쓰기는 지원하지 않습니다. 화면을 새로고침한 뒤 '새 버전으로 저장'을 선택해주세요. 기존 파일은 보존됩니다.", code: "REPLACEMENT_DISABLED" }, { status: 409 });
    }
    const saveMode = form.get("saveMode");
    if (saveMode !== null && saveMode !== "version") return NextResponse.json({ error: "올바르지 않은 저장 방식입니다." }, { status: 400 });
    const asVersion = saveMode === "version";
    if (file.size > MAX_FILE_BYTES) {
      return NextResponse.json({ error: `파일이 너무 큽니다. (최대 ${Math.floor(MAX_FILE_BYTES / 1024 / 1024)}MB)` }, { status: 400 });
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    // 내용 검증: 확장자별 매직바이트(.schem=gzip NBT, .bp=Axiom) 확인 — 아무 파일 위장 차단.
    if (!hasValidMagic(safe, buffer)) {
      return NextResponse.json({ error: "올바른 스키매틱/블루프린트 파일이 아닙니다." }, { status: 400 });
    }

    // 일반 업로드와 새 버전 모두 새로운 파일 한 개를 추가한다.
    const all = await walkSchematics(access.uuid);
    if (all.length >= MAX_FILES) {
      return NextResponse.json({ error: `스키매틱 개수 한도(${MAX_FILES})를 초과했습니다.` }, { status: 400 });
    }

    // 원본을 남기므로 파일 전체 크기를 공동 쿼터에 추가한다.
    const quota = await getQuotaUsage(access.ownerId);
    if (quota.totalBytes !== null) {
      // 파일 하나가 총 용량보다 큰 경우(현재 사용량과 무관하게 절대 못 들어감)를 우선 차단 — 명확한 안내.
      if (file.size > quota.totalBytes) {
        return NextResponse.json(
          { error: `이 파일(${formatBytes(file.size)})이 회원님의 클라우드 총 용량(${formatBytes(quota.totalBytes)})보다 큽니다.` },
          { status: 413 }
        );
      }
      // 남은 용량 부족.
      if (quota.usedBytes + file.size > quota.totalBytes) {
        return NextResponse.json(
          { error: `클라우드 용량이 부족합니다 (${formatBytes(quota.usedBytes)} / ${formatBytes(quota.totalBytes)} 사용 중, 월드와 공동). 월드나 스키매틱을 정리해주세요.` },
          { status: 413 }
        );
      }
    }

    let savedName = safe;
    let savedPath = "";
    for (let attempt = 0; attempt < (asVersion ? 5 : 1); attempt++) {
      savedName = asVersion ? schematicVersionName(safe, randomUUID()) : safe;
      const relPath = folder ? `${folder}/${savedName}` : savedName;
      const destination = resolveSchemAbs(access.uuid, relPath);
      if (!destination) return NextResponse.json({ error: "잘못된 저장 경로입니다." }, { status: 400 });
      try {
        await saveSchematicUploadFile(destination, buffer);
        savedPath = relPath;
        break;
      } catch (error) {
        if (error instanceof SchematicUploadConflict) {
          if (asVersion) continue;
          return NextResponse.json({ error: error.message, code: "FILE_EXISTS", name: safe, path: relPath }, { status: 409 });
        }
        if (error instanceof SchematicUploadBusy) return NextResponse.json({ error: error.message, code: "UPLOAD_BUSY" }, { status: 409 });
        throw error;
      }
    }
    if (!savedPath) return NextResponse.json({ error: "새 버전 이름을 만들지 못했습니다. 다시 시도해주세요. 기존 파일은 보존됩니다.", code: "VERSION_NAME_BUSY" }, { status: 409 });
    // 업로드도 활동으로 간주 → 폴더 소유자의 90일 미접속 정리에서 보호(공유 폴더면 소유자 기준)
    await prisma.profile.update({ where: { id: access.ownerId }, data: { last_seen_at: new Date() } }).catch(() => {});
    try { await evaluateQuota(access.ownerId); } catch { /* 경고/잠금 전이 + 알림 반영(베스트에포트) */ }
    return NextResponse.json({ success: true, name: savedName, path: savedPath, savedAsVersion: asVersion });
  } catch (error: unknown) {
    if (error instanceof UploadRequestError) return NextResponse.json({ error: error.message }, { status: error.status });
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Schematic upload error:", msg);
    return NextResponse.json({ error: "업로드 실패: " + msg }, { status: 500 });
  } finally {
    release?.();
  }
}
