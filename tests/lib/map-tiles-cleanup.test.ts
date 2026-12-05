import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { removeWorldMapFiles } from "../../src/lib/map-tiles/cleanup.ts";

/** A tiles root holding the maps of two worlds, each with a manifest, a region pack and a LOD pack. */
async function tilesRoot() {
  const root = await mkdtemp(path.join(os.tmpdir(), "bc-map-cleanup-"));
  for (const world of ["w_gone", "w_other"]) {
    await mkdir(path.join(root, world, "lod", "0"), { recursive: true });
    await writeFile(path.join(root, world, "manifest.json"), "{}");
    await writeFile(path.join(root, world, "r.0.0.bctp"), "pack");
    await writeFile(path.join(root, world, "lod", "0", "0.0.bclp"), "lod");
  }
  return root;
}

test("a deleted world's map folder goes, other worlds stay, and a tombstone is left for the refresh pass", async () => {
  const root = await tilesRoot();
  try {
    assert.equal(await removeWorldMapFiles("w_gone", root), "removed");
    assert.equal(existsSync(path.join(root, "w_gone")), false);
    assert.equal(existsSync(path.join(root, "w_other", "lod", "0", "0.0.bclp")), true);
    const tombstone = JSON.parse(await readFile(path.join(root, ".removed", "w_gone"), "utf8"));
    assert.ok(Number.isFinite(Date.parse(tombstone.at)), "the tombstone says when");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("a world without a map yet still gets a tombstone, in case an extraction is about to write one", async () => {
  const root = await tilesRoot();
  try {
    assert.equal(await removeWorldMapFiles("w_never", root), "removed");
    assert.equal(existsSync(path.join(root, ".removed", "w_never")), true);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("a world an extraction is writing right now (its lock was touched lately) is left to the refresh pass", async () => {
  const root = await tilesRoot();
  try {
    await writeFile(path.join(root, "w_gone", ".map-world.lock"), JSON.stringify({ token: "t", pid: process.pid }));
    assert.equal(await removeWorldMapFiles("w_gone", root), "deferred");
    assert.equal(existsSync(path.join(root, "w_gone", "manifest.json")), true, "not pulled from under the extractor");
    assert.equal(existsSync(path.join(root, ".removed", "w_gone")), true);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("a world lock nobody has touched for over two minutes does not hold the deletion back", async () => {
  const root = await tilesRoot();
  try {
    const lock = path.join(root, "w_gone", ".map-world.lock");
    await writeFile(lock, JSON.stringify({ token: "t", pid: process.pid }));
    const old = new Date(Date.now() - 10 * 60_000);
    await utimes(lock, old, old);
    assert.equal(await removeWorldMapFiles("w_gone", root), "removed");
    assert.equal(existsSync(path.join(root, "w_gone")), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("names that are not world folders delete nothing and leave no tombstone", async () => {
  const root = await tilesRoot();
  try {
    await mkdir(path.join(root, "client"));
    await writeFile(path.join(root, "client", "client.json"), "{}"); // the renderer's assets, beside the worlds
    for (const name of ["", ".", "..", "../w_other", "w_other/..", "w_other\\..", ".removed", "w gone", "a".repeat(129), "client"]) {
      assert.equal(await removeWorldMapFiles(name, root), "invalid", JSON.stringify(name));
    }
    assert.equal(existsSync(path.join(root, "w_other", "manifest.json")), true);
    assert.equal(existsSync(path.join(root, "w_gone", "manifest.json")), true);
    assert.equal(existsSync(path.join(root, "client", "client.json")), true);
    assert.equal(existsSync(path.join(root, ".removed")), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});
