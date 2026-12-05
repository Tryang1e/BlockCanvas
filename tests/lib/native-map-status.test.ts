import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { readNativeMapStatus } from "../../scripts/native-map-status.mjs";

async function fixture() {
  const directory = await realpath(await mkdtemp(path.join(tmpdir(), "bc-map-status-")));
  return { directory, async clean() {
    const relative = path.relative(await realpath(tmpdir()), directory);
    assert.ok(relative.startsWith("bc-map-status-") && !relative.includes(path.sep));
    await rm(directory, { recursive: true, force: true });
  } };
}
function entry(directory: string, chunkX: number, state: string, error?: string) {
  const regionFile = path.join(directory, "private-world-secret", "r.0.0.mca");
  const id = createHash("sha256").update(`voxel-1\0${regionFile}\0${chunkX}\0${0}`).digest("hex");
  return { version: 1, id, regionFile, chunkX, chunkZ: 0, revision: "a".repeat(64), state, error,
    bytes: state === "ready" ? 1024 : 0, modifiedAt: 1000.5, updatedAt: 2000, lastAccess: 2000 };
}

test("status aggregates validated metadata without exposing source paths or arbitrary errors", async () => {
  const f = await fixture();
  try {
    const records = [entry(f.directory, 0, "ready"), entry(f.directory, 1, "queued"), entry(f.directory, 2, "error", "SOURCE_CHANGED"), entry(f.directory, 3, "error", "PRIVATE_SECRET_TOKEN")];
    for (const record of records) await writeFile(path.join(f.directory, `${record.id}.json`), JSON.stringify(record));
    const before = await readFile(path.join(f.directory, `${records[0].id}.json`), "utf8");
    const status = await readNativeMapStatus(f.directory);
    assert.equal(status.available, true); assert.equal(status.complete, true);
    assert.deepEqual(status.states, { ready: 1, queued: 1, error: 2 });
    assert.equal(status.recordedBytes, 1024); assert.equal(status.latestUpdateAt, 2000);
    assert.deepEqual(status.errors, { SOURCE_CHANGED: 1, OTHER: 1 });
    assert.equal(JSON.stringify(status).includes("private-world-secret"), false);
    assert.equal(JSON.stringify(status).includes("PRIVATE_SECRET_TOKEN"), false);
    assert.equal(JSON.stringify(status).includes(f.directory), false);
    assert.equal((await readdir(f.directory)).length, 4);
    assert.equal(await readFile(path.join(f.directory, `${records[0].id}.json`), "utf8"), before);
  } finally { await f.clean(); }
});

test("status rejects forged ids, invalid bounds, malformed and oversized metadata without creating a cache", async () => {
  const f = await fixture();
  try {
    const absent = path.join(f.directory, "missing");
    assert.equal((await readNativeMapStatus(absent)).reason, "CACHE_NOT_CREATED");
    assert.deepEqual(await readdir(f.directory), []);
    const wrongId = entry(f.directory, 0, "ready");
    await writeFile(path.join(f.directory, `${"b".repeat(64)}.json`), JSON.stringify(wrongId));
    const badBytes = entry(f.directory, 1, "ready"); badBytes.bytes = -1;
    await writeFile(path.join(f.directory, `${badBytes.id}.json`), JSON.stringify(badBytes));
    await writeFile(path.join(f.directory, `${"c".repeat(64)}.json`), "{");
    await writeFile(path.join(f.directory, `${"d".repeat(64)}.json`), " ".repeat(4097));
    await writeFile(path.join(f.directory, "unrelated.json"), "{}");
    const status = await readNativeMapStatus(f.directory);
    assert.equal(status.metadata.invalid, 4); assert.equal(status.metadata.valid, 0);
    assert.equal(status.metadata.ignored, 1); assert.equal(status.recordedBytes, 0);
  } finally { await f.clean(); }
});

test("status includes textured mesh metadata and validates the atlas revision in its cache key", async () => {
  const f = await fixture();
  try {
    const modern = (chunkX: number, bytes: number, assetsRevision = "b".repeat(64)) => {
      const record = { ...entry(f.directory, chunkX, "ready"), assetsRevision, bytes };
      record.id = createHash("sha256").update(`models-2\0${assetsRevision}\0${record.regionFile}\0${chunkX}\0${0}`).digest("hex");
      return record;
    };
    const valid = modern(0, 28_000_064), tooLarge = modern(1, 28_000_065), invalidRevision = modern(2, 1024, "secret-do-not-print"), wrongRevision = modern(3, 1024);
    wrongRevision.assetsRevision = "c".repeat(64); // File key still names the previous atlas.
    const legacy = entry(f.directory, 4, "ready");
    for (const record of [valid, tooLarge, invalidRevision, wrongRevision, legacy]) await writeFile(path.join(f.directory, `${record.id}.json`), JSON.stringify(record));
    const status = await readNativeMapStatus(f.directory);
    assert.equal(status.metadata.valid, 2);
    assert.equal(status.metadata.invalid, 3);
    assert.equal(status.recordedBytes, 28_001_088);
    assert.deepEqual(status.states, { ready: 2, queued: 0, error: 0 });
    assert.equal(JSON.stringify(status).includes("secret-do-not-print"), false);
    assert.equal(JSON.stringify(status).includes(valid.assetsRevision), false);
  } finally { await f.clean(); }
});
