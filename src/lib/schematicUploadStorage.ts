import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash, randomUUID } from "node:crypto";
import { lock } from "proper-lockfile";

export class SchematicUploadConflict extends Error {
  constructor() {
    super("같은 이름의 파일이 있습니다. 원본을 보존하고 새 버전이나 다른 이름으로 저장해주세요.");
    this.name = "SchematicUploadConflict";
  }
}

export class SchematicUploadBusy extends Error {
  constructor() { super("이 파일을 다른 요청에서 저장 중입니다. 잠시 후 다시 시도해주세요."); }
}

const hasCode = (error: unknown, code: string) => !!error && typeof error === "object" && "code" in error && error.code === code;

// The server and FAWE share a machine. Keep lock directories outside user-visible schematic trees.
export function schematicUploadLockPath(file: string): string {
  const resolved = path.resolve(file);
  const identity = process.platform === "win32" ? resolved.toLowerCase() : resolved;
  return path.join(os.tmpdir(), "blockcanvas-schematic-upload-locks", `${createHash("sha256").update(identity).digest("hex")}.lock`);
}

/** Publish complete bytes under a new name only. Never open, truncate, rename or unlink a target.
 * Atomic link protects existing files even when FAWE does not participate in the web lock.
 */
export async function saveSchematicUploadFile(file: string, data: Buffer): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const lockPath = schematicUploadLockPath(file);
  await fs.mkdir(path.dirname(lockPath), { recursive: true });
  let compromised: Error | null = null;
  let release: () => Promise<void>;
  try { release = await lock(file, { realpath: false, lockfilePath: lockPath, stale: 30_000, update: 5_000, retries: 0, onCompromised: error => { compromised = error; } }); }
  catch (error) {
    if (hasCode(error, "ELOCKED")) throw new SchematicUploadBusy();
    throw error;
  }
  const assertOwnership = () => { if (compromised) throw new Error("업로드 잠금이 해제되어 저장을 중단했습니다. 목록을 확인한 뒤 다시 시도해주세요.", { cause: compromised }); };
  const temporary = `${file}.${randomUUID()}.web-upload-tmp`;
  try {
    await fs.writeFile(temporary, data, { flag: "wx" });
    assertOwnership();
    try { await fs.link(temporary, file); }
    catch (error) {
      if (hasCode(error, "EEXIST")) throw new SchematicUploadConflict();
      throw error;
    }
  } finally {
    await fs.unlink(temporary).catch(() => {});
    await release().catch(() => {});
  }
}
