import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { cookies } from "next/headers";
import { prisma } from "@/lib/prisma";
import { verifySessionFull } from "@/lib/session";
import { rateLimit } from "@/lib/rate-limit";
import { mainSiteUrl } from "@/lib/publicUrl";
import { canUseBuildDashboard } from "@/lib/roles";
import { getModerationState } from "@/lib/moderation";
import { GALLERY_MAX_IMAGES, GALLERY_MAX_IMAGE_BYTES, GALLERY_MAX_FILE_BYTES, normalizeCoverRotate, shareGateError } from "@/lib/blueprintGallery";
import { updateBlueprintPost, GalleryValidationError } from "@/lib/blueprintPublish";
import { acquireUploadSlot, MULTIPART_OVERHEAD_BYTES, readLimitedFormData, UploadRequestError } from "@/lib/upload-request";

export const runtime = "nodejs";

// 갤러리 게시물 수정 — 작성자 본인(또는 스태프). 원본 .bp/.schem 은 교체하지 않고 메타/사진만 갱신한다.
// 필드: id, title, description?, tags?(comma), price?, cover?(새 표지 이미지), coverBp?(표지만 뽑을 .bp),
//       coverRotate?(0/90/180/270), resetCover?("1" = 원본 .bp 내장 표지로 되돌리기),
//       keepImages?(유지할 사진 URL JSON 배열), images?(새 사진 여러 장)
export async function POST(request: NextRequest) {
  let release: (() => void) | null = null;
  try {
    const full = verifySessionFull((await cookies()).get("session")?.value);
    if (!full) return NextResponse.json({ error: "로그인이 필요합니다." }, { status: 401 });
    if (!rateLimit("gallery-update:" + full.name, 30, 60 * 1000)) {
      return NextResponse.json({ error: "요청이 너무 많습니다. 잠시 후 다시 시도해 주세요." }, { status: 429 });
    }
    const profile = await prisma.profile.findUnique({ where: { creator_name: full.name.toLowerCase() } });
    if (!profile) return NextResponse.json({ error: "프로필을 찾을 수 없습니다." }, { status: 403 });
    if (profile.token_version !== full.version) {
      return NextResponse.json({ error: "만료된 세션입니다. 다시 로그인해주세요." }, { status: 401 });
    }
    if (!canUseBuildDashboard(profile)) {
      return NextResponse.json({ error: "갤러리는 인증을 완료한 유저만 이용할 수 있습니다." }, { status: 403 });
    }
    // 수정도 '내용을 게시하는 행위'라 신규 공유와 같은 게이트(3종 인증·정지/뮤트)를 통과해야 한다
    // — 뮤트된 유저가 기존 글 제목·설명을 갈아끼워 우회 발화하는 길을 막는다.
    // 스태프(모더레이션 목적 수정)는 이 게이트 대신 정지/차단만 확인한다(스태프 계정은 마크 미연동일 수 있음).
    const isStaff = profile.role === "admin" || profile.role === "manager";
    if (isStaff) {
      if (getModerationState(profile).isBlocked) {
        return NextResponse.json({ error: "현재 계정이 이용정지/차단 상태로 수정할 수 없습니다." }, { status: 403 });
      }
    } else {
      const gate = shareGateError(profile);
      if (gate) return NextResponse.json({ error: gate }, { status: 403 });
    }

    release = acquireUploadSlot(profile.id);
    if (!release) return NextResponse.json({ error: "진행 중인 업로드가 많습니다. 잠시 후 다시 시도해주세요." }, { status: 429, headers: { "Retry-After": "5" } });
    const form = await readLimitedFormData(request, GALLERY_MAX_FILE_BYTES + (GALLERY_MAX_IMAGES + 1) * GALLERY_MAX_IMAGE_BYTES + MULTIPART_OVERHEAD_BYTES);
    const id = String(form.get("id") || "");
    if (!id) return NextResponse.json({ error: "게시물 id 가 없습니다." }, { status: 400 });

    const coverFile = form.get("cover") as File | null;
    if (coverFile && coverFile.size > GALLERY_MAX_IMAGE_BYTES) {
      return NextResponse.json({ error: "표지 이미지가 너무 큽니다. (최대 8MB)" }, { status: 400 });
    }
    const coverBuf = coverFile && coverFile.size > 0 ? Buffer.from(await coverFile.arrayBuffer()) : null;

    // 표지 추출 전용 .bp — 내장 썸네일만 뽑아 쓰고 파일은 저장하지 않는다(원본 스냅샷 불변).
    // 인게임에서 각도를 다시 잡아 저장한 블루프린트를 올리면 그 각도의 표지로 갈아끼우는 용도.
    const coverBpFile = form.get("coverBp") as File | null;
    if (coverBpFile && coverBpFile.size > GALLERY_MAX_FILE_BYTES) {
      return NextResponse.json({ error: `블루프린트 파일이 너무 큽니다. (최대 ${Math.floor(GALLERY_MAX_FILE_BYTES / 1024 / 1024)}MB)` }, { status: 400 });
    }
    const coverBpBuf = coverBpFile && coverBpFile.size > 0 ? Buffer.from(await coverBpFile.arrayBuffer()) : null;

    const imageFiles = form.getAll("images").filter((v): v is File => v instanceof File && v.size > 0);
    if (imageFiles.length > GALLERY_MAX_IMAGES) {
      return NextResponse.json({ error: `사진은 최대 ${GALLERY_MAX_IMAGES}장까지 첨부할 수 있습니다.` }, { status: 400 });
    }
    if (imageFiles.some((f) => f.size > GALLERY_MAX_IMAGE_BYTES)) {
      return NextResponse.json({ error: "사진이 너무 큽니다. (1장당 최대 8MB)" }, { status: 400 });
    }
    const imageBufs = await Promise.all(imageFiles.map(async (f) => Buffer.from(await f.arrayBuffer())));

    // 유지할 기존 사진(순서 = 최종 순서). 잘못된 JSON 은 "전부 제거"가 아니라 오류로 돌려준다(실수로 사진이 날아가지 않게).
    let keepImages: string[] = [];
    const keepRaw = form.get("keepImages");
    if (typeof keepRaw === "string" && keepRaw.trim()) {
      try {
        const parsed = JSON.parse(keepRaw);
        if (!Array.isArray(parsed)) throw new Error("not array");
        keepImages = parsed.filter((s): s is string => typeof s === "string");
      } catch {
        return NextResponse.json({ error: "사진 목록이 올바르지 않습니다." }, { status: 400 });
      }
    }

    const result = await updateBlueprintPost({
      postId: id,
      editor: { id: profile.id, creator_name: profile.creator_name, isStaff },
      title: String(form.get("title") || ""),
      description: String(form.get("description") || ""),
      tags: String(form.get("tags") || "")
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean),
      price: Math.max(0, Math.floor(Number(form.get("price")) || 0)),
      coverBuf,
      coverBpBuf,
      coverRotate: normalizeCoverRotate(form.get("coverRotate")),
      resetCover: String(form.get("resetCover") || "") === "1",
      keepImages,
      imageBufs,
      origin: mainSiteUrl(request, ""),
    });

    return NextResponse.json({ success: true, id: result.id });
  } catch (error: unknown) {
    if (error instanceof UploadRequestError) return NextResponse.json({ error: error.message }, { status: error.status });
    const msg = error instanceof Error ? error.message : String(error);
    if (!(error instanceof GalleryValidationError)) {
      console.error("Blueprint gallery update error:", msg);
    }
    return NextResponse.json({ error: msg }, { status: 400 });
  } finally {
    release?.();
  }
}
