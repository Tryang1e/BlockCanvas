import { NextResponse } from "next/server";
import { promises as fs } from "node:fs";
import { prisma } from "@/lib/prisma";
import { worldImportAuth } from "@/lib/worldImportAuth";
import { partPath, serializeUpload } from "@/lib/importParts";
import { WORLD_UPLOAD_ID, validImportSelection } from "@/lib/worldImportInspection";
import { archiveSha256, readImportStage, writeImportStage, selectedCandidate, ImportStageError } from "@/lib/worldImportStaging";
import { importWorld } from "@/app/actions/worlds";
import { validateWorldName } from "@/lib/worldManage";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const auth = await worldImportAuth();
  if (!auth.profile) return NextResponse.json({ success: false, error: auth.error }, { status: auth.status });
  let body: { uploadId: string; sourceId: string; archiveSha256: string; name: string; icon?: string };
  try {
    const text = await request.text();
    if (text.length > 4096) throw new Error("Request too large");
    body = JSON.parse(text);
  } catch { return NextResponse.json({ success: false, error: "등록 요청을 확인해 주세요.", pending: false, retryable: false }, { status: 400 }); }
  if (!body || typeof body.uploadId !== "string" || !WORLD_UPLOAD_ID.test(body.uploadId) || !validImportSelection(body)
    || typeof body.name !== "string" || (body.icon !== undefined && typeof body.icon !== "string")) {
    return NextResponse.json({ success: false, error: "등록할 월드를 먼저 선택해 주세요.", pending: false, retryable: false }, { status: 400 });
  }
  const ownerId = auth.profile.id, uploadId = body.uploadId;
  const selection = { sourceId: body.sourceId, archiveSha256: body.archiveSha256 };
  const file = partPath(ownerId, uploadId);
  let pending = false;
  try {
    return await serializeUpload(file, async () => {
      const existing = await prisma.minecraftWorld.findFirst({ where: { owner_id: ownerId, import_key: uploadId } });
      if (existing && existing.status !== "provisioning") {
        let saved;
        try { saved = JSON.parse(existing.flags ?? "{}").importSelection; } catch { /* older import */ }
        if (!saved || saved.sourceId !== selection.sourceId || saved.archiveSha256 !== selection.archiveSha256)
          throw new ImportStageError("import_selection_conflict");
        return NextResponse.json({ success: true, worldId: existing.id, name: existing.name, uploadId });
      }
      pending = !!existing;
      const stage = await readImportStage(ownerId, uploadId, !!existing);
      if (!stage?.inspection) throw new ImportStageError("import_inspection_expired", 410);
      pending ||= stage.phase === "committing";
      const candidate = selectedCandidate(stage, selection);
      if (stage.selection && (stage.selection.name !== body.name || stage.selection.icon !== body.icon))
        throw new ImportStageError("import_selection_conflict");
      if (stage.result) return NextResponse.json({ ...stage.result, uploadId });
      const name = validateWorldName(body.name);
      if (!name.ok) return NextResponse.json({ success: false, pending, retryable: pending, error: name.error }, { status: 400 });
      if (await archiveSha256(file) !== selection.archiveSha256) throw new ImportStageError("import_archive_changed");
      stage.selection ??= { ...selection, name: body.name, ...(body.icon !== undefined ? { icon: body.icon } : {}) };
      stage.phase = "committing";
      await writeImportStage(stage); // Durable choice before any DB reservation or server mutation.
      pending = true;
      const result = await importWorld(stage.selection.name, stage.selection.icon, file, candidate.sizeBytes,
        { importKey: uploadId, keepStaging: true, selection });
      if (result.success) {
        stage.phase = "complete";
        stage.result = { success: true, worldId: result.worldId, name: result.name };
        await writeImportStage(stage);
        await fs.unlink(file).catch(() => {});
        pending = false;
        return NextResponse.json({ ...result, uploadId });
      }
      pending = ("pending" in result && result.pending === true) || ("retryable" in result && result.retryable === true);
      if (!pending) {
        stage.phase = "ready";
        delete stage.selection;
      }
      await writeImportStage(stage);
      return NextResponse.json({ ...result, uploadId, pending, retryable: pending }, { status: pending ? 503 : 400 });
    });
  } catch (e) {
    return NextResponse.json({ success: false, uploadId, pending, retryable: pending || !(e instanceof ImportStageError),
      error: e instanceof ImportStageError ? e.message : "등록 결과를 확인하지 못했습니다. 같은 선택으로 다시 확인해 주세요.",
      ...(e instanceof ImportStageError ? { code: e.code } : {}),
    }, { status: e instanceof ImportStageError ? e.status : 503 });
  }
}
