import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PreparationScheduler } from "../../src/lib/native-map/preparation-scheduler.ts";
import { NativeMapStore } from "../../src/lib/native-map/store.ts";
import { NativeMapZoneStore } from "../../src/lib/native-map/zone-store.ts";
import { decodeZonePage } from "../../src/lib/native-map/zone-mesh.ts";
import type { NativeChunkMesh } from "../../src/lib/native-map/mesh.ts";

test("prebuilder-first polling gives three actual visible starts then one background start", () => {
  let now = 1000;
  const scheduler = new PreparationScheduler(() => now), starts: string[] = [];
  for (let turn = 0; turn < 12; turn++) {
    scheduler.request("view", "visible"); scheduler.request("scan", "background");
    const lane = scheduler.allowed("background") ? "background" : "visible";
    assert.equal(scheduler.allowed(lane), true);
    scheduler.started(lane === "visible" ? "view" : "scan", lane); starts.push(lane); now += 600;
  }
  assert.deepEqual(starts, Array.from({ length: 3 }, () => ["visible", "visible", "visible", "background"]).flat());
});

test("cached checks and busy polls do not consume starts or indefinitely renew a failed handoff", () => {
  let now = 0;
  const scheduler = new PreparationScheduler(() => now);
  scheduler.request("scan", "background"); scheduler.request("view", "visible");
  assert.equal(scheduler.allowed("background"), false);
  for (let i = 0; i < 3; i++) {
    scheduler.request("cached", "visible"); assert.equal(scheduler.allowed("visible"), true); scheduler.forget("cached");
    now += 200; scheduler.request("view", "visible");
  }
  assert.equal(scheduler.allowed("background"), true, "A refreshed but blocked visible request yields after 600ms");
  scheduler.started("scan", "background");
  for (let i = 0; i < 3; i++) {
    scheduler.request("scan", "background"); scheduler.request("view", "visible");
    assert.equal(scheduler.allowed("background"), false); scheduler.started("view", "visible");
  }
  assert.equal(scheduler.allowed("background"), true, "Only real starts use the 3:1 allowance");
});

test("abandoned requests expire, pending intent storage is bounded, and background polling cannot downgrade visibility", () => {
  let now = 1000;
  const scheduler = new PreparationScheduler(() => now);
  scheduler.request("same", "visible"); scheduler.request("same", "background");
  assert.equal(scheduler.allowed("background"), false);
  now += 1500; assert.equal(scheduler.allowed("background"), true);
  scheduler.request("old", "visible");
  for (let i = 0; i < 64; i++) scheduler.request(`scan-${i}`, "background");
  assert.equal(scheduler.allowed("background"), true, "The 64-key cap removes the old abandoned intent");
  scheduler.clear(); assert.equal(scheduler.allowed("visible"), true);
});

function mesh(chunkX: number, chunkZ: number): NativeChunkMesh {
  return { version: 2, chunkX, chunkZ, minY: 0, maxY: 1, groundY: 1, modifiedAt: 1000,
    positions: [0, 1, 0, 1, 1, 0, 0, 1, 1], normals: [0, 1, 0, 0, 1, 0, 0, 1, 0], colors: [.2, .3, .4, .2, .3, .4, .2, .3, .4],
    indices: [0, 1, 2], uvs: [0, 0, 1, 0, 0, 1], atlasRects: [.1, .2, .1, .1, .1, .2, .1, .1, .1, .2, .1, .1], emissive: [0, 0, 0] };
}

test("a real cold visible zone completes ahead of a prebuilder-first stream without starving background or bypassing duty", async t => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "bc-preparation-fairness-"))), directory = path.join(root, "world", "region");
  await mkdir(directory, { recursive: true });
  const file = path.join(directory, "r.0.0.mca"), coordinates = [[0, 0], [1, 0], [0, 1], [1, 1], ...Array.from({ length: 24 }, (_, i) => [i + 8, 0])];
  const region = Buffer.alloc((coordinates.length + 2) * 4096);
  coordinates.forEach(([x, z], i) => {
    const slot = x + z * 32, offset = (i + 2) * 4096;
    region.writeUIntBE(i + 2, slot * 4, 3); region[slot * 4 + 3] = 1;
    region.writeUInt32BE(2, offset); region[offset + 4] = 3; region[offset + 5] = 10;
  });
  await writeFile(file, region);
  let now = Date.now(); t.mock.method(Date, "now", () => now);
  const stores: NativeMapStore[] = [], zoneStores: NativeMapZoneStore[] = [];
  t.after(async () => {
    for (const zones of zoneStores) await zones.close(); for (const store of stores) await store.close();
    const relative = path.relative(await realpath(tmpdir()), root); assert.ok(relative.startsWith("bc-preparation-fairness-") && !relative.includes(path.sep));
    await rm(root, { recursive: true, force: true });
  });
  async function run(arbitration: boolean) {
    const cacheDir = path.join(root, arbitration ? "fair" : "first-caller"), starts: { lane: string; at: number }[] = [];
    const store = new NativeMapStore({ sourceRoot: root, cacheDir, assetsRevision: "a".repeat(64), render: async entry => {
      starts.push({ lane: entry.chunkX < 2 ? "visible" : "background", at: now }); now += 70;
      return mesh(entry.chunkX, entry.chunkZ);
    } }); stores.push(store);
    const probe = store as unknown as { active: Promise<void> | null; preparationScheduler: PreparationScheduler };
    if (!arbitration) probe.preparationScheduler.allowed = () => true;
    const zones = new NativeMapZoneStore({ sourceRoot: root, cacheDir, store, autoStart: false }); zoneStores.push(zones);
    await zones.manifest(directory, [{ x: 0, z: 0 }]);
    let nextBackground = 8;
    for (let turn = 0; turn < 45; turn++) {
      // Both production schedulers wake every 200ms; force the scanner to win
      // invocation order, including during cooldown, on every turn.
      const scanned = await store.prepare(file, nextBackground, 0);
      if (scanned.status === "queued") nextBackground = Math.min(31, nextBackground + 1);
      await zones.tick(); await probe.active;
      const descriptor = (await zones.manifest(directory, [{ x: 0, z: 0 }])).zones[0];
      if (descriptor.status === "ready") {
        const page = await zones.page(directory, 0, 0, descriptor.pages![0].revision, "identity"); assert.equal(page.status, "ready");
        if (page.status === "ready") assert.equal(decodeZonePage(Uint8Array.from(page.bytes).buffer).members.length, 4);
        await zones.close(); await store.close(); return { turn, starts, ready: true };
      }
      now += 200;
    }
    await zones.close(); await store.close(); return { turn: 45, starts, ready: false };
  }
  const baseline = await run(false), fair = await run(true);
  assert.equal(fair.ready, true, JSON.stringify(fair));
  assert.ok(!baseline.ready || fair.turn < baseline.turn, JSON.stringify({ baseline, fair }));
  assert.ok(fair.starts.some(start => start.lane === "background"), "The scanner still makes progress");
  assert.equal(fair.starts.filter(start => start.lane === "visible").length, 4);
  for (let i = 1; i < fair.starts.length; i++) assert.ok(fair.starts[i].at - fair.starts[i - 1].at >= 570, "70ms work plus the original 500ms gap remains enforced");
});
