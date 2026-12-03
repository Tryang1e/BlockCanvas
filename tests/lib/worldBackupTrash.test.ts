import assert from "node:assert/strict";
import {it} from "node:test";
import {promises as fs} from "node:fs";
import os from "node:os";
import path from "node:path";
import {quarantineBackup} from "../../src/lib/worldBackupTrash.ts";

it("순환 정리는 관리 백업만 복구 가능한 곳으로 옮기고 외부 원본은 건드리지 않는다",async()=>{
  const root = await fs.mkdtemp(path.join(os.tmpdir(),"bc-retention-test-"));
  try {
    const backups=path.join(root,"backups");
    await fs.mkdir(backups);
    const file=path.join(backups,"world_1.zip");
    const external=path.join(root,"original.zip");
    await fs.writeFile(file,"world-data");
    await fs.writeFile(external,"original-data");
    await quarantineBackup({path:file,ts:1,bytes:10,kind:"current"},backups);
    await assert.rejects(fs.stat(file),{code:"ENOENT"});
    const trash=path.join(root,"backup-retention-trash");
    const [directory]=await fs.readdir(trash);
    assert.equal(await fs.readFile(path.join(trash,directory,"world_1.zip"),"utf8"),"world-data");
    await quarantineBackup({path:external,ts:2,bytes:13,kind:"legacy-original"},backups);
    assert.equal(await fs.readFile(external,"utf8"),"original-data");
  } finally {
    const absolute=path.resolve(root);
    if (!absolute.startsWith(path.resolve(os.tmpdir())+path.sep) || !path.basename(absolute).startsWith("bc-retention-test-")) throw new Error("Unsafe test cleanup path");
    await fs.rm(absolute,{recursive:true,force:true});
  }
});
