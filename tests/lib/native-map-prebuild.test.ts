import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { NativeMapPrebuilder, type PrebuildSource } from "../../src/lib/native-map/prebuild.ts";
import type { PreparedMesh } from "../../src/lib/native-map/store.ts";

async function fixture(t: { after(callback: () => Promise<void>): void }) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "bc-map-prebuild-")));
  t.after(async () => {
    const relative = path.relative(await realpath(tmpdir()), root);
    assert.ok(relative.startsWith("bc-map-prebuild-") && !relative.includes(path.sep));
    await rm(root, { recursive: true, force: true });
  });
  const sources: PrebuildSource[] = [];
  for (const name of ["alpha", "beta"]) {
    const directory = path.join(root, name, "region"); await mkdir(directory, { recursive: true });
    const region = Buffer.alloc(5 * 4096);
    for (let slot = 0; slot < 3; slot++) { region.writeUIntBE(slot + 2, slot * 4, 3); region[slot * 4 + 3] = 1; }
    await writeFile(path.join(directory, "r.0.0.mca"), region);
    sources.push({ name, directory });
  }
  return { root, sources, cacheDir: path.join(root, "cache") };
}

test("prebuilder fairly visits existing saved slots in each world without requiring a viewer or touching game data", async t => {
  const f = await fixture(t), calls: string[] = [];
  const sourceBytes = await readFile(path.join(f.sources[0].directory, "r.0.0.mca"));
  const builder = new NativeMapPrebuilder({ cacheDir: f.cacheDir, sources: async () => f.sources, store: {
    prepare: async (file, x, z) => { calls.push(`${path.basename(path.dirname(path.dirname(file)))}:${x}:${z}`); return { status: "ready" }; },
    nextChangedPreparation: async () => null,
  } });
  try {
    for (let step = 0; step < 6; step++) await builder.tick();
    assert.deepEqual(calls, ["alpha:0:0", "beta:0:0", "alpha:1:0", "beta:1:0", "alpha:2:0", "beta:2:0"]);
    assert.deepEqual(await readFile(path.join(f.sources[0].directory, "r.0.0.mca")), sourceBytes);
    assert.equal(builder.status("alpha")?.ready, 3);
    assert.equal(builder.status("private-unknown"), null);
  } finally { await builder.close(); }
});

test("durable per-world cursors resume after restart instead of rebuilding the first region repeatedly", async t => {
  const f = await fixture(t), calls: number[] = [];
  const options = { cacheDir: f.cacheDir, sources: async () => [f.sources[0]], store: {
    prepare: async (_file: string, x: number): Promise<PreparedMesh> => { calls.push(x); return { status: "ready" }; },
    nextChangedPreparation: async () => null,
  } };
  const first = new NativeMapPrebuilder(options);
  await first.tick(); await first.close();
  const checkpoint = JSON.parse(await readFile(path.join(f.cacheDir, "prebuild-state.json"), "utf8"));
  assert.equal(checkpoint.worlds.alpha.slot, 1);
  assert.equal(JSON.stringify(checkpoint).includes(f.root), false);
  const second = new NativeMapPrebuilder(options);
  try { await second.tick(); assert.deepEqual(calls, [0, 1]); }
  finally { await second.close(); }
});

test("queued or busy slots retain their cursor, while capacity skips cold slots and reports an incomplete world", async t => {
  const f = await fixture(t), calls: number[] = [];
  let outcome: PreparedMesh["status"] = "queued";
  const builder = new NativeMapPrebuilder({ cacheDir: f.cacheDir, sources: async () => [f.sources[0]], store: {
    prepare: async (_file, x) => { calls.push(x); return { status: outcome }; }, nextChangedPreparation: async () => null,
  } });
  try {
    await builder.tick(); outcome = "busy"; await builder.tick(); outcome = "ready"; await builder.tick();
    outcome = "capacity"; await builder.tick(); outcome = "ready"; await builder.tick();
    assert.deepEqual(calls, [0, 0, 0, 1, 2]);
    assert.equal(builder.status("alpha")?.state, "capacity");
    for (let step = 0; step < 3; step++) await builder.tick();
    assert.equal(builder.status("alpha")?.state, "capacity", "End of scan must not claim all terrain is prepared after a quota skip");
  } finally { await builder.close(); }
});

test("changed cached chunks use a maintenance lane before the cold-world sweep finishes", async t => {
  const f = await fixture(t), calls: string[] = [];
  let changed = true;
  const builder = new NativeMapPrebuilder({ cacheDir: f.cacheDir, sources: async () => f.sources, store: {
    prepare: async (file, x) => { calls.push(`${path.basename(path.dirname(path.dirname(file)))}:${x}`); return { status: "ready" }; },
    nextChangedPreparation: async directories => {
      assert.equal(directories.size, 2);
      if (!changed) return null; changed = false;
      return { regionFile: path.join(f.sources[1].directory, "r.0.0.mca"), chunkX: 2, chunkZ: 0 };
    },
  } });
  try { await builder.tick(); await builder.tick(); assert.deepEqual(calls, ["beta:2", "alpha:0"]); }
  finally { await builder.close(); }
});

test("inactive and deleted worlds leave the inventory even after a scan filesystem error", async t => {
  const f = await fixture(t), calls: string[] = []; let clock = 0, active = f.sources, inventories = 0;
  const builder = new NativeMapPrebuilder({ cacheDir: f.cacheDir, sources: async () => { inventories++; return active; }, now: () => clock, refreshSourcesMs: 1000, store: {
    prepare: async file => { calls.push(path.basename(path.dirname(path.dirname(file)))); return { status: "ready" }; }, nextChangedPreparation: async () => null,
  } });
  try {
    await builder.tick();
    const originalDirectory = f.sources[1].directory;
    assert.ok(path.relative(f.root, originalDirectory).startsWith(`beta${path.sep}`));
    await rm(originalDirectory, { recursive: true, force: true });
    await builder.tick(); assert.equal(builder.status("beta")?.state, "error");
    active = [f.sources[0]]; clock = 1001;
    await builder.tick(); assert.equal(inventories, 2); assert.equal(builder.status("beta"), null);
    for (let step = 0; step < 5; step++) { clock += 200; await builder.tick(); }
    assert.equal(calls.includes("beta"), false);
  } finally { await builder.close(); }
});

test("inventory failures back off instead of polling the database every scan tick", async t => {
  const f = await fixture(t); let clock = 0, calls = 0;
  const builder = new NativeMapPrebuilder({ cacheDir: f.cacheDir, sources: async () => { calls++; throw new Error("Database unavailable"); }, now: () => clock, store: {
    prepare: async () => ({ status: "ready" }), nextChangedPreparation: async () => null,
  } });
  try {
    for (let step = 0; step < 10; step++) { await builder.tick(); clock += 200; }
    assert.equal(calls, 1); clock = 30_001; await builder.tick(); assert.equal(calls, 2);
  } finally { await builder.close(); }
});

test("corrupt checkpoints cannot select arbitrary directories or chunk coordinates", async t => {
  const f = await fixture(t), calls: number[] = [];
  await mkdir(f.cacheDir);
  await writeFile(path.join(f.cacheDir, "prebuild-state.json"), JSON.stringify({ version: 1, worlds: { alpha: { region: "../../outside.mca", slot: -9 } } }));
  const builder = new NativeMapPrebuilder({ cacheDir: f.cacheDir, sources: async () => [f.sources[0]], store: {
    prepare: async (_file, x) => { calls.push(x); return { status: "ready" }; }, nextChangedPreparation: async () => null,
  } });
  try { await builder.tick(); assert.deepEqual(calls, [0]); }
  finally { await builder.close(); }
});
