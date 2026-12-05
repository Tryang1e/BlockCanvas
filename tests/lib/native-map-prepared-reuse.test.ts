import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, realpath, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { NativeMapStore } from "../../src/lib/native-map/store.ts";
import { NativeMapZoneStore } from "../../src/lib/native-map/zone-store.ts";
import { currentSourceIdentity } from "../../src/lib/native-map/source-stamp.ts";
import { decodeZonePage } from "../../src/lib/native-map/zone-mesh.ts";

const ASSETS = "a".repeat(64);
type Probe = { active: Promise<void> | null; backgroundNextAt: number; foregroundUntil: number };

async function fixture(t: { after(fn: () => Promise<void>): void }, external = false) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "bc-prepared-reuse-")));
  const directory = path.join(root, "world", "region"), cacheDir = path.join(root, "cache"), file = path.join(directory, "r.0.0.mca");
  await mkdir(directory, { recursive: true });
  const coordinates = [[0, 0], [1, 0], [0, 1], [1, 1]], region = Buffer.alloc(6 * 4096);
  for (const [i, [x, z]] of coordinates.entries()) {
    region.writeUIntBE(i + 2, (x + z * 32) * 4, 3); region[(x + z * 32) * 4 + 3] = 1;
    region.writeUInt32BE(external && i === 0 ? 1 : 2, (i + 2) * 4096);
    region[(i + 2) * 4096 + 4] = external && i === 0 ? 131 : 3;
    region[(i + 2) * 4096 + 5] = 10;
  }
  await writeFile(file, region);
  const externalFile = path.join(directory, "c.0.0.mcc");
  if (external) await writeFile(externalFile, Buffer.from([10]));
  let renders = 0;
  const raw = new NativeMapStore({ cacheDir, sourceRoot: root, assetsRevision: ASSETS, render: async ({ chunkX, chunkZ }) => {
    renders++;
    return { version: 2, chunkX, chunkZ, minY: 0, maxY: 1, groundY: 1, modifiedAt: 1000,
      positions: [0, 1, 0, 1, 1, 0, 0, 1, 1], normals: [0, 1, 0, 0, 1, 0, 0, 1, 0], colors: [.2, .3, .4, .2, .3, .4, .2, .3, .4],
      uvs: [0, 0, 1, 0, 0, 1], atlasRects: [.1, .2, .1, .1, .1, .2, .1, .1, .1, .2, .1, .1], emissive: [0, 0, 0], indices: [0, 1, 2] };
  } });
  const zones = new NativeMapZoneStore({ cacheDir, sourceRoot: root, store: raw, autoStart: false });
  t.after(async () => {
    await zones.close(); await raw.close();
    const relative = path.relative(await realpath(tmpdir()), root); assert.ok(relative.startsWith("bc-prepared-reuse-") && !relative.includes(path.sep));
    await rm(root, { recursive: true, force: true });
  });
  for (const [x, z] of coordinates) {
    let ready = false;
    for (let i = 0; i < 100; i++) {
      if ((await raw.get(file, x, z)).status === "ready") { ready = true; break; }
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.ok(ready);
  }
  const probe = raw as unknown as Probe;
  await probe.active;
  probe.foregroundUntil = 0;
  return { raw, zones, probe, directory, file, externalFile, region, get renders() { return renders; } };
}

test("a zone advances four existing inputs during cooldown but assembly still waits for the shared CPU lane", async t => {
  const f = await fixture(t);
  let now = Date.now(); t.mock.method(Date, "now", () => now);
  f.probe.backgroundNextAt = now + 5000;
  const prepare = t.mock.method(f.raw, "prepareVisible"), assemble = t.mock.method(f.raw, "runArtifactPreparation");
  await f.zones.manifest(f.directory, [{ x: 0, z: 0 }]);
  await f.zones.tick();
  assert.equal(prepare.mock.callCount(), 0, "Already saved metadata must not join the preparation queue");
  assert.equal(assemble.mock.callCount(), 1, "The complete page reaches admission during cooldown");
  assert.equal((await f.zones.manifest(f.directory, [{ x: 0, z: 0 }])).zones[0].status, "queued");
  assert.equal(f.renders, 4);
  now += 5000; await f.zones.tick();
  const descriptor = (await f.zones.manifest(f.directory, [{ x: 0, z: 0 }])).zones[0];
  assert.equal(descriptor.status, "ready"); assert.equal(f.renders, 4);
  const page = await f.zones.page(f.directory, 0, 0, descriptor.pages![0].revision, "identity");
  assert.equal(page.status, "ready");
  if (page.status === "ready") assert.equal(decodeZonePage(Uint8Array.from(page.bytes).buffer).members.length, 4);
});

test("missing or truncated prepared bodies fall back to bounded regeneration", async t => {
  for (const corruption of ["missing", "truncated"] as const) {
    const f = await fixture(t), input = (await f.raw.preparedArtifact(f.file, 0, 0))!;
    if (corruption === "missing") await unlink(input.file); else await writeFile(input.file, "short");
    assert.equal(await f.raw.currentPreparedArtifact(f.file, 0, 0, await currentSourceIdentity(f.file), true), null);
    const prepare = t.mock.method(f.raw, "prepareVisible");
    await f.zones.manifest(f.directory, [{ x: 0, z: 0 }]); await f.zones.tick(); await f.probe.active;
    assert.equal(prepare.mock.callCount(), 1); assert.equal(f.renders, 5);
    assert.ok(await f.raw.currentPreparedArtifact(f.file, 0, 0, await currentSourceIdentity(f.file), true));
  }
});

test("changed region or external source proofs cannot reuse the old prepared body", async t => {
  const f = await fixture(t, true);
  const original = await currentSourceIdentity(f.file);
  assert.ok(await f.raw.currentPreparedArtifact(f.file, 0, 0, original, true));
  await writeFile(f.externalFile, Buffer.from([10, 1]));
  assert.equal(await f.raw.currentPreparedArtifact(f.file, 0, 0, original, true), null);
  const bytes = await readFile(f.file); bytes[3 * 4096 + 5] = 42; await writeFile(f.file, bytes);
  assert.equal(await f.raw.currentPreparedArtifact(f.file, 1, 0, await currentSourceIdentity(f.file), true), null);
  assert.equal(f.renders, 4, "Metadata probing cannot start rendering");
});

test("same-size corrupted prepared bytes regenerate only the failed chunk and recover its zone", async t => {
  const f = await fixture(t), input = (await f.raw.preparedArtifact(f.file, 0, 0))!;
  const original = await readFile(input.file), corrupted = Buffer.from(original); corrupted[corrupted.length - 1] ^= 1;
  await writeFile(input.file, corrupted);
  let now = Date.now(); t.mock.method(Date, "now", () => now);
  await f.zones.manifest(f.directory, [{ x: 0, z: 0 }]); await f.zones.tick(); await f.probe.active;
  assert.equal(await f.raw.preparedArtifact(f.file, 0, 0), null, "Worker hash failure must retire the exact corrupted body");
  assert.ok(await f.raw.preparedArtifact(f.file, 1, 0), "Healthy neighbors remain reusable");
  now += 6000; await f.zones.tick(); await f.probe.active;
  now += 6000; await f.zones.tick(); await f.probe.active;
  assert.equal((await f.zones.manifest(f.directory, [{ x: 0, z: 0 }])).zones[0].status, "ready");
  assert.equal(f.renders, 5); assert.deepEqual(await readFile(input.file), original);
});

test("transient assembly I/O failures retain healthy raw artifacts", async t => {
  const f = await fixture(t), input = (await f.raw.preparedArtifact(f.file, 0, 0))!;
  const worker = (f.zones as unknown as { worker: { assemble: () => Promise<unknown> } }).worker;
  t.mock.method(worker, "assemble", async () => { throw Object.assign(new Error("Sharing violation"), { code: "EACCES" }); });
  await f.zones.manifest(f.directory, [{ x: 0, z: 0 }]); await f.zones.tick(); await f.probe.active;
  assert.equal(f.raw.preparedArtifactCurrent(input), true); assert.equal(f.renders, 4);
});
