import test from "node:test";
import * as crypto from "node:crypto";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import * as fs from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import ts from "typescript";
import { SavedChunkIndex, defaultSavedChunkBounds, parseSavedChunkBounds, validSavedChunkBounds } from "../../src/lib/native-map/saved-chunks.ts";
import * as requestAbort from "../../src/lib/native-map/request-abort.ts";

async function fixture(t: { after(fn: () => Promise<void>): void }) {
  const root = await mkdtemp(path.join(tmpdir(), "bc-map-saved-"));
  t.after(async () => {
    const relative = path.relative(tmpdir(), root);
    assert.ok(relative.startsWith("bc-map-saved-") && !relative.includes(path.sep));
    await rm(root, { recursive: true, force: true });
  });
  const canonical = await realpath(root);
  const directory = path.join(canonical, "region"); await mkdir(directory);
  return { root: canonical, directory };
}

function region(slots: number[]) {
  const result = Buffer.alloc((2 + slots.length) * 4096);
  slots.forEach((slot, i) => { result.writeUIntBE(i + 2, slot * 4, 3); result[slot * 4 + 3] = 1; });
  return result;
}

function indexWithIO(overrides: Record<string, unknown>, options?: ConstructorParameters<typeof SavedChunkIndex>[0]) {
  const exports = {} as { SavedChunkIndex: typeof SavedChunkIndex };
  const code = ts.transpileModule(readFileSync(new URL("../../src/lib/native-map/saved-chunks.ts", import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  new Function("require", "exports", "globalThis", code)((name: string) => {
    if (name === "./request-abort") return requestAbort;
    if (name === "node:fs/promises") return { ...fs, ...overrides };
    if (name === "node:path") return path;
    if (name === "node:crypto") return crypto;
    throw new Error(name);
  }, exports, {});
  return new exports.SavedChunkIndex(options ?? { refreshMs: 0 });
}

test("persisted saved index reuses unchanged headers after restart and rejects changed or deleted source identities", async t => {
  const { root, directory } = await fixture(t), file = path.join(directory, "r.0.0.mca"), checkpoint = { file: path.join(root, "index.json"), sourceRoot: root };
  const bounds = { minX: 0, maxX: 31, minZ: 0, maxZ: 31 };
  await writeFile(file, region([0, 1]));
  const first = new SavedChunkIndex({ checkpoint }); assert.deepEqual(await first.get(directory, bounds), [[0, 0], [1, 0]]); await first.close();
  let opens = 0;
  const second = indexWithIO({ open: async (...args: Parameters<typeof fs.open>) => { opens++; return fs.open(...args); } }, { checkpoint });
  assert.deepEqual(await second.get(directory, bounds), [[0, 0], [1, 0]]); assert.equal(opens, 0, "Matching stat proof skips header read after restart");
  await writeFile(file, region([2])); assert.deepEqual(await second.get(directory, bounds), [[2, 0]]); assert.equal(opens, 1);
  await rm(file); assert.deepEqual(await second.get(directory, bounds), []); await second.close();
});

test("saved index discovers sparse and negative chunks from headers without changing source files", async t => {
  const { directory } = await fixture(t), file = path.join(directory, "r.-1.-2.mca");
  const bytes = region([0, 31, 1023]); await writeFile(file, bytes);
  const before = await stat(file), index = new SavedChunkIndex();
  assert.deepEqual(await index.get(directory, { minX: -32, maxX: -1, minZ: -64, maxZ: -33 }), [[-32, -64], [-1, -64], [-1, -33]]);
  assert.deepEqual(await index.get(directory, { minX: -2, maxX: 2, minZ: -34, maxZ: 2 }), [[-1, -33]]);
  assert.deepEqual(await readFile(file), bytes);
  const after = await stat(file); assert.equal(after.mtimeMs, before.mtimeMs); assert.equal(after.size, before.size);
});

test("coverage-bound membership cannot join a header read begun before its source epoch", async t => {
  const { directory } = await fixture(t), file = path.join(directory, "r.0.0.mca"), index = new SavedChunkIndex();
  const bounds = { minX: 0, maxX: 31, minZ: 0, maxZ: 31 };
  await writeFile(file, region([2]));
  const inflight = (index as unknown as { inflight: Map<string, Promise<number[]>> }).inflight;
  // The first caller has already read the old bytes and has not yet completed its promise.
  inflight.set(file, Promise.resolve([0]));
  try {
    assert.deepEqual(await index.get(directory, bounds), [[0, 0]]);
    assert.deepEqual(await index.get(directory, bounds, undefined, true), [[2, 0]]);
  } finally { inflight.clear(); await index.close(); }
});

test("saved index refreshes added, removed and deleted chunks independently of game presence", async t => {
  const { directory } = await fixture(t), file = path.join(directory, "r.0.0.mca");
  const index = new SavedChunkIndex(), bounds = { minX: 0, maxX: 63, minZ: 0, maxZ: 0 };
  assert.deepEqual(await index.get(directory, bounds), []);
  await writeFile(file, region([0]));
  assert.deepEqual(await index.get(directory, bounds), [[0, 0]]);
  await writeFile(file, region([1, 2]));
  await writeFile(path.join(directory, "r.1.0.mca"), region([0]));
  assert.deepEqual(await index.get(directory, bounds), [[1, 0], [2, 0], [32, 0]]);
  await rm(file);
  assert.deepEqual(await index.get(directory, bounds), [[32, 0]]);
});

test("corrupt or truncated location tables cannot advertise unsaved terrain", async t => {
  const { directory } = await fixture(t), file = path.join(directory, "r.0.0.mca");
  const index = new SavedChunkIndex(), bounds = { minX: 0, maxX: 31, minZ: 0, maxZ: 31 };
  const invalid = [Buffer.alloc(8191), region([0]).subarray(0, 8192)];
  const offsetIntoHeader = region([0]); offsetIntoHeader.writeUIntBE(1, 0, 3); invalid.push(offsetIntoHeader);
  const noSectors = region([0]); noSectors[3] = 0; invalid.push(noSectors);
  const overlap = region([0, 1]); overlap.writeUIntBE(2, 4, 3); invalid.push(overlap);
  for (const bytes of invalid) { await writeFile(file, bytes); assert.deepEqual(await index.get(directory, bounds), []); }
  await writeFile(file, region([0])); assert.deepEqual(await index.get(directory, bounds), [[0, 0]]);
});

for (const phase of ["open", "read", "truncated", "overlap", "replacement"] as const) {
  test(`a saved region ${phase} race rejects the whole catalog instead of publishing a partial deletion`, async t => {
    const { directory } = await fixture(t), file = path.join(directory, "r.0.0.mca");
    await writeFile(file, region([0]));
    await writeFile(path.join(directory, "r.1.0.mca"), region([0]));
    let raced = false;
    const index = indexWithIO({
      open: async (target: string, flags: string) => {
        if (target === file && phase === "open" && !raced) { raced = true; await writeFile(file, region([0, 1])); }
        const handle = await fs.open(target, flags);
        return {
          stat: () => handle.stat(), close: () => handle.close(),
          read: async (buffer: Buffer, offset: number, length: number, position: number) => {
            const result = await handle.read(buffer, offset, length, position);
            if (target !== file || raced) return result;
            raced = true;
            if (phase === "replacement") return result;
            await writeFile(file, region([0, 1]));
            if (phase === "overlap") { buffer.writeUIntBE(2, 4, 3); buffer[7] = 1; }
            return phase === "truncated" ? { ...result, bytesRead: 4096 } : result;
          },
        };
      },
      lstat: async (target: string) => {
        const result = await fs.lstat(target);
        // NTFS file IDs can exceed Number.MAX_SAFE_INTEGER, so ino + 1 may equal ino.
        // Use a representably distinct ID to deterministically model path replacement.
        if (target === file && phase === "replacement" && raced) return Object.assign(Object.create(result), { ino: result.ino === 0 ? 1 : 0 });
        return result;
      },
    });
    const bounds = { minX: 0, maxX: 63, minZ: 0, maxZ: 31 };
    await assert.rejects(index.get(directory, bounds), error => !!error && typeof error === "object" && "code" in error && error.code === "SOURCE_CHANGED");
    // No valid neighboring region may turn the torn listing into a successful partial snapshot.
    await rm(file);
    assert.deepEqual(await index.get(directory, bounds), [[32, 0]], "A subsequent real deletion must still remove only the deleted region");
  });
}

test("saved index rejects directory aliases, including warm cached headers", async t => {
  const { root, directory } = await fixture(t);
  await writeFile(path.join(directory, "r.0.0.mca"), region([0]));
  const index = new SavedChunkIndex(), bounds = { minX: 0, maxX: 0, minZ: 0, maxZ: 0 };
  assert.deepEqual(await index.get(directory, bounds), [[0, 0]]);
  const alias = path.join(root, "alias"); await symlink(directory, alias, process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(index.get(alias, bounds), /Invalid saved chunk directory/);
});

test("saved viewport parser bounds work and permits exact world-coordinate edges", () => {
  assert.equal(parseSavedChunkBounds(new URLSearchParams()), null);
  for (const query of ["minX=0", "minX=NaN&maxX=1&minZ=0&maxZ=1", "minX=0&maxX=512&minZ=0&maxZ=0", "minX=0&maxX=511&minZ=0&maxZ=511", "minX=1&maxX=0&minZ=0&maxZ=1", "minX=1875001&maxX=1875001&minZ=0&maxZ=0"]) {
    assert.equal(parseSavedChunkBounds(new URLSearchParams(query)), false, query);
  }
  assert.deepEqual(parseSavedChunkBounds(new URLSearchParams("minX=-1875000&maxX=-1875000&minZ=1875000&maxZ=1875000")), { minX: -1875000, maxX: -1875000, minZ: 1875000, maxZ: 1875000 });
  for (const x of [-30_000_000, 0, 30_000_000]) assert.equal(validSavedChunkBounds(defaultSavedChunkBounds({ x, z: x })), true);
});

test("cancelled listing stops its runners while another listing reuses the surviving bounded region reads", async t => {
  const { directory } = await fixture(t);
  for (let x = 0; x < 8; x++) await writeFile(path.join(directory, `r.${x}.0.mca`), region([0]));
  let release!: () => void, started!: () => void, active = 0, peak = 0, reads = 0;
  const gate = new Promise<void>(resolve => { release = resolve; }), allStarted = new Promise<void>(resolve => { started = resolve; });
  const index = indexWithIO({ open: async (target: string, flags: string) => {
    const handle = await fs.open(target, flags);
    return { stat: () => handle.stat(), close: () => handle.close(), read: async (buffer: Buffer, offset: number, length: number, position: number) => {
      reads++; active++; peak = Math.max(peak, active); if (reads === 4) started();
      try { await gate; return await handle.read(buffer, offset, length, position); } finally { active--; }
    } };
  } });
  const controller = new AbortController();
  const cancelled = index.get(directory, { minX: 0, maxX: 255, minZ: 0, maxZ: 31 }, controller.signal);
  const rejected = assert.rejects(cancelled, { name: "AbortError" });
  try {
    await allStarted; assert.equal(reads, 4);
    const survivor = index.get(directory, { minX: 0, maxX: 127, minZ: 0, maxZ: 31 });
    controller.abort(); await rejected;
    assert.equal(reads, 4, "Aborting must return before the four shared reads finish");
    release(); assert.deepEqual(await survivor, [[0, 0], [32, 0], [64, 0], [96, 0]]);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(reads, 4, "The cancelled viewport must not advance to its remaining four regions"); assert.equal(peak, 4);
  } finally { release(); }
});
