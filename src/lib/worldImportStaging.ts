import { createReadStream, promises as fs } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { partPath, IMPORT_STAGE_TTL_MS } from "@/lib/importParts";
import { inspectMinecraftWorld } from "@/lib/minecraft";
import { friendlyImportError } from "@/lib/worldImportErrors";
import { isWorldImportInspection, type WorldImportInspection, type WorldImportSelection } from "@/lib/worldImportInspection";

export type ImportStage = {
  schema: 1;
  ownerId: string;
  uploadId: string;
  bytes: number;
  updatedAt: number;
  phase: "uploaded" | "ready" | "committing" | "complete";
  inspection?: WorldImportInspection;
  selection?: WorldImportSelection & { name: string; icon?: string };
  result?: { success: true; worldId: string; name?: string };
};

export class ImportStageError extends Error {
  constructor(public code: string, public status = 409) { super(friendlyImportError(code)); }
}

export function stagePath(ownerId: string, uploadId: string): string { return partPath(ownerId, uploadId) + ".json"; }

/** Callers serialize operations on partPath, including upload, inspect, confirm and expiry. */
export async function readImportStage(ownerId: string, uploadId: string, allowExpiredPending = false): Promise<ImportStage | null> {
  let raw: string;
  try { raw = await fs.readFile(stagePath(ownerId, uploadId), "utf8"); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return null; throw e; }
  let stage: ImportStage;
  try { stage = JSON.parse(raw); } catch { throw new ImportStageError("invalid_import_stage"); }
  if (stage.schema !== 1 || stage.ownerId !== ownerId || stage.uploadId !== uploadId
    || !["uploaded", "ready", "committing", "complete"].includes(stage.phase)
    || !Number.isSafeInteger(stage.bytes) || stage.bytes <= 0 || !Number.isFinite(stage.updatedAt)
    || (stage.inspection !== undefined && !isWorldImportInspection(stage.inspection))) throw new ImportStageError("invalid_import_stage");
  if (Date.now() - stage.updatedAt > IMPORT_STAGE_TTL_MS && !(allowExpiredPending && stage.phase === "committing"))
    throw new ImportStageError("import_inspection_expired", 410);
  return stage;
}

export async function writeImportStage(stage: ImportStage): Promise<void> {
  const destination = stagePath(stage.ownerId, stage.uploadId);
  const temporary = destination + "." + randomUUID() + ".tmp";
  stage.updatedAt = Date.now();
  try {
    await fs.writeFile(temporary, JSON.stringify(stage), { flag: "wx" });
    await fs.rename(temporary, destination);
    const now = new Date();
    await fs.utimes(partPath(stage.ownerId, stage.uploadId), now, now).catch(() => {});
  } finally { await fs.unlink(temporary).catch(() => {}); }
}

export async function archiveSha256(file: string): Promise<string> {
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(file)) digest.update(chunk);
  return digest.digest("hex");
}

export async function removeImportStage(ownerId: string, uploadId: string): Promise<void> {
  await fs.unlink(partPath(ownerId, uploadId)).catch(() => {});
  await fs.unlink(stagePath(ownerId, uploadId)).catch(() => {});
}

export async function inspectStagedUpload(ownerId: string, uploadId: string, bytes?: number): Promise<ImportStage> {
  let stage = await readImportStage(ownerId, uploadId, true);
  if (stage?.inspection) return stage;
  const file = partPath(ownerId, uploadId);
  const stat = await fs.stat(file).catch(() => null);
  if (!stat || stat.size <= 0 || (bytes !== undefined && stat.size !== bytes)) throw new ImportStageError("import_inspection_expired", 410);
  stage ??= { schema: 1, ownerId, uploadId, bytes: stat.size, phase: "uploaded", updatedAt: Date.now() };
  await writeImportStage(stage); // An HTTP retry must not truncate an archive being inspected.
  const inspected = await inspectMinecraftWorld(file);
  if (!inspected.success) {
    if (inspected.status < 500 && inspected.status !== 429 && inspected.status !== 408) await removeImportStage(ownerId, uploadId);
    throw new ImportStageError(inspected.code ?? "import_inspection_failed", inspected.status >= 500 ? 503 : inspected.status);
  }
  if (!isWorldImportInspection(inspected.inspection)) throw new ImportStageError("import_inspection_failed", 502);
  stage.phase = "ready";
  stage.inspection = inspected.inspection;
  await writeImportStage(stage);
  return stage;
}

export function inspectionResponse(stage: ImportStage) {
  if (stage.result) return { ...stage.result, uploadId: stage.uploadId };
  return { success: true as const, uploadId: stage.uploadId, inspection: stage.inspection,
    ...(stage.phase === "committing" ? { lockedSelection: stage.selection } : {}) };
}

export function selectedCandidate(stage: ImportStage, selection: WorldImportSelection) {
  if (!stage.inspection || stage.inspection.archiveSha256 !== selection.archiveSha256)
    throw new ImportStageError("import_archive_changed");
  const candidate = stage.inspection.candidates.find(c => c.id === selection.sourceId);
  if (!candidate) throw new ImportStageError("invalid_import_selection", 400);
  if (!candidate.selectable) throw new ImportStageError(candidate.error ?? "import_dimension_unsupported", 400);
  if (stage.selection && (stage.selection.sourceId !== selection.sourceId || stage.selection.archiveSha256 !== selection.archiveSha256))
    throw new ImportStageError("import_selection_conflict");
  return candidate;
}

/** Server actions cannot bypass confirmation or supply arbitrary filesystem paths. */
export async function assertStagedSelection(ownerId: string, uploadId: string, file: string, selection: WorldImportSelection,
  requested: { name: string; icon?: string }) {
  if (path.resolve(file) !== path.resolve(partPath(ownerId, uploadId))) throw new ImportStageError("invalid_import_selection", 400);
  const stage = await readImportStage(ownerId, uploadId, true);
  if (!stage || stage.phase !== "committing" || !stage.selection) throw new ImportStageError("import_selection_required", 400);
  if (!requested || stage.selection.name !== requested.name || stage.selection.icon !== requested.icon)
    throw new ImportStageError("import_selection_conflict");
  return selectedCandidate(stage, selection);
}
