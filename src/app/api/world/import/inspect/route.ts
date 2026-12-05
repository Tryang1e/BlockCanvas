import { NextResponse } from "next/server";
import { worldImportAuth } from "@/lib/worldImportAuth";
import { prisma } from "@/lib/prisma";
import { WORLD_UPLOAD_ID } from "@/lib/worldImportInspection";
import { partPath, serializeUpload } from "@/lib/importParts";
import { readImportStage, inspectStagedUpload, inspectionResponse, ImportStageError } from "@/lib/worldImportStaging";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const auth = await worldImportAuth();
  if (!auth.profile) return NextResponse.json({ success: false, error: auth.error }, { status: auth.status });
  const uploadId = new URL(request.url).searchParams.get("uploadId") ?? "";
  if (!WORLD_UPLOAD_ID.test(uploadId)) return NextResponse.json({ success: false, error: "잘못된 업로드 식별자입니다." }, { status: 400 });
  try {
    return await serializeUpload(partPath(auth.profile.id, uploadId), async () => {
      const existing = await prisma.minecraftWorld.findFirst({ where: { owner_id: auth.profile.id, import_key: uploadId } });
      if (existing && existing.status !== "provisioning") return NextResponse.json(
        { success: true, worldId: existing.id, name: existing.name, uploadId }, { headers: { "Cache-Control": "no-store" } });
      if (!await readImportStage(auth.profile.id, uploadId, !!existing)) {
        if (existing) return NextResponse.json({ success: false, pending: true, retryable: true,
          error: "기존 등록 결과를 확인 중입니다. 새로 업로드하지 말고 월드 목록에서 상태를 확인해 주세요." }, { status: 503 });
        throw new ImportStageError("import_inspection_expired", 410);
      }
      return NextResponse.json(inspectionResponse(await inspectStagedUpload(auth.profile.id, uploadId)), { headers: { "Cache-Control": "no-store" } });
    });
  } catch (e) {
    return NextResponse.json({ success: false, error: e instanceof ImportStageError ? e.message : "검사 결과를 확인하지 못했습니다. 잠시 후 다시 시도해 주세요." }, { status: e instanceof ImportStageError ? e.status : 503 });
  }
}
