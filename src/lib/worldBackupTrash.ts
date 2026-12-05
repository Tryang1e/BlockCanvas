import {promises as fs} from "node:fs";
import path from "node:path";
import {randomUUID} from "node:crypto";
import type {BackupEntry} from "./worldBackupRetention";

/** 순환 정리한 파일은 즉시 파괴하지 않고 관리 백업 폴더 밖의 격리 보관소로 옮긴다. */
export async function quarantineBackup(entry:BackupEntry, backupRoot:string) {
  const canonicalRoot = await fs.realpath(backupRoot);
  const directory = path.join(path.dirname(canonicalRoot),"backup-retention-trash",`${Date.now()}-${randomUUID()}`);
  const moved:string[] = [];
  const pending:string[] = [];
  for (const candidate of [entry.path,entry.logPath].filter((p):p is string=>!!p)) {
    try {
      const canonical = await fs.realpath(candidate);
      const relative = path.relative(canonicalRoot,canonical);
      // 전역 수동 백업/삽입 원본 등 이 관리 루트 밖의 파일은 삭제하거나 이동하지 않는다.
      if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) continue;
      await fs.mkdir(directory,{recursive:true});
      await fs.writeFile(path.join(directory,"manifest.json"),JSON.stringify({entry,moved,pending:[...pending,candidate]},null,2));
      await fs.rename(canonical,path.join(directory,path.basename(canonical)));
      moved.push(candidate);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") pending.push(candidate);
    }
  }
  if (moved.length || pending.length) {
    await fs.mkdir(directory,{recursive:true});
    await fs.writeFile(path.join(directory,"manifest.json"),JSON.stringify({entry,moved,pending},null,2));
  }
  if (pending.length) console.warn("[world-backup-retention] 파일 잠금으로 정리 보류",pending);
}
