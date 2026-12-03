import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/**
 * A game worlds folder and a tiles root: "a" is mapped, "b" is not, "gone" is mapped but its folder was
 * deleted, "noregions" has no region folder and "bad.name" is not a name the tile server serves.
 */
async function setup() {
  const base = await mkdtemp(path.join(os.tmpdir(), "bc-map-refresh-"));
  const worlds = path.join(base, "worlds"), tiles = path.join(base, "tiles");
  for (const name of ["a", "b", "bad.name"]) {
    await mkdir(path.join(worlds, name, "region"), { recursive: true });
    await writeFile(path.join(worlds, name, "region", "r.0.0.mca"), "");
  }
  await mkdir(path.join(worlds, "noregions"), { recursive: true });
  for (const name of ["a", "gone"]) {
    await mkdir(path.join(tiles, name), { recursive: true });
    await writeFile(path.join(tiles, name, "manifest.json"), "{}");
  }
  await mkdir(path.join(tiles, "client"), { recursive: true });
  return { base, worlds, tiles, lock: path.join(tiles, ".map-refresh.lock") };
}

function refresh(env, ...extra) {
  const run = spawnSync(process.execPath, ["scripts/map-refresh.mjs", "--root", env.tiles, "--worlds-dir", env.worlds, ...extra], { encoding: "utf8", timeout: 60_000 });
  return { status: run.status, stderr: run.stderr, lines: run.stdout.trim().split("\n").filter(Boolean).map(line => JSON.parse(line)) };
}

test("a pass takes the mapped worlds, adds unmapped ones only with --all, and names mapped worlds whose folder is gone", async () => {
  const env = await setup();
  try {
    const plan = (...extra) => { const run = refresh(env, "--dry-run", ...extra); assert.equal(run.status, 0, run.stderr); return run.lines[0]; };
    assert.deepEqual(plan().worlds, [{ name: "a", new: false }]);
    assert.deepEqual(plan().missing, ["gone"]);
    assert.deepEqual(plan("--all").worlds, [{ name: "a", new: false }, { name: "b", new: true }], "no folder without regions, no unservable name");
    assert.deepEqual(plan("--worlds", "b,a").worlds, [{ name: "b", new: true }, { name: "a", new: false }], "--worlds keeps its order");
    assert.deepEqual(plan("--worlds", "bad.name,noregions").missing, ["bad.name", "noregions"]);
  } finally { await rm(env.base, { recursive: true, force: true }); }
});

test("one pass at a time: a live holder makes a pass step aside, a dead one is replaced, and the lock goes when the pass ends", async () => {
  const env = await setup();
  try {
    const mine = JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() });
    await writeFile(env.lock, mine);
    const busy = refresh(env);
    assert.equal(busy.status, 0, busy.stderr);
    assert.deepEqual(busy.lines, [{ pass: "busy", holder: process.pid }]);
    assert.equal(await readFile(env.lock, "utf8"), mine, "the holder's lock is left alone");

    const dead = spawnSync(process.execPath, ["-e", ""]).pid; // has exited by now
    await writeFile(env.lock, JSON.stringify({ pid: dead, startedAt: new Date().toISOString() }));
    const log = path.join(env.base, "logs", "refresh.log");
    const run = refresh(env, "--budget-minutes", "0", "--log", log); // takes the lock but starts no world
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(run.lines.map(({ seconds, ...rest }) => rest), [{ pass: "done", worlds: 1, changed: 0, failed: 0, notStarted: ["a"], missing: ["gone"] }]);
    assert.equal(existsSync(env.lock), false, "released");
    assert.match(await readFile(log, "utf8"), /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d \[map\] \{"pass":"done"/, "logged with a time");
  } finally { await rm(env.base, { recursive: true, force: true }); }
});

test("a world whose extraction fails is reported with the extractor's error, and the pass exits with 1", async () => {
  const env = await setup(); // the tiles root has no block registry, so the extractor stops at once
  try {
    const run = refresh(env, "--worlds", "a");
    assert.equal(run.status, 1);
    const [world, pass] = run.lines;
    assert.equal(world.world, "a");
    assert.equal(world.status, "failed");
    assert.match(world.error, /^Error: Registry missing/);
    assert.deepEqual([pass.pass, pass.failed], ["done", 1]);
    assert.equal(existsSync(env.lock), false);
  } finally { await rm(env.base, { recursive: true, force: true }); }
});

test("a world another run is extracting waits for the next pass (busy, not failed); a pass holding the lock for hours is stuck", async () => {
  const env = await setup();
  try {
    // Far enough for the extractor to reach the world lock: a registry in the tiles root (the WASM core is in the repository).
    await writeFile(path.join(env.tiles, "registry.json"), JSON.stringify({ registryHash: "0011223344556677" }));
    const worldLock = path.join(env.tiles, "a", ".map-world.lock");
    const held = JSON.stringify({ token: "manual", pid: process.pid, startedAt: new Date().toISOString(), by: "map-extract" });
    await writeFile(worldLock, held);
    const run = refresh(env, "--worlds", "a");
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(run.lines.map(({ seconds, ...rest }) => rest), [{ pass: "done", worlds: 1, changed: 0, failed: 0, busy: ["a"] }]);
    assert.equal(await readFile(worldLock, "utf8"), held, "the other run's lock is left alone");

    const since = new Date(Date.now() - 4 * 3600_000).toISOString();
    await writeFile(env.lock, JSON.stringify({ pid: process.pid, startedAt: since }));
    const stuck = refresh(env);
    assert.equal(stuck.status, 1, "a pass that has held the lock this long is not making progress");
    assert.deepEqual(stuck.lines, [{ pass: "stuck", holder: process.pid, since }]);
  } finally { await rm(env.base, { recursive: true, force: true }); }
});

test("a world running longer than --world-timeout-minutes is stopped and reported as failed", async () => {
  const env = await setup();
  try {
    // A registry and a region file the extractor reads very slowly would be needed for a real hang; instead
    // the timeout is so short that the extractor is stopped while it starts up.
    await writeFile(path.join(env.tiles, "registry.json"), JSON.stringify({ registryHash: "0011223344556677" }));
    const run = refresh(env, "--worlds", "a", "--world-timeout-minutes", "0.0005");
    assert.equal(run.status, 1, run.stderr);
    const [world, pass] = run.lines;
    assert.deepEqual([world.world, world.status, world.error], ["a", "failed", "stopped after 0.0005 minutes"]);
    assert.deepEqual([pass.pass, pass.failed], ["done", 1]);
    // Stopped by force, the extractor cannot release its lock if it took one; a dead holder is replaced by the next run.
    const left = path.join(env.tiles, "a", ".map-world.lock");
    if (existsSync(left)) assert.throws(() => process.kill(JSON.parse(readFileSync(left, "utf8")).pid, 0), "its holder is gone");
  } finally { await rm(env.base, { recursive: true, force: true }); }
});
