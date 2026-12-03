import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, rm, writeFile, rename, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { WorldSourceProofCache, type WorldSourceProof, type WorldSourceProofResult } from "../../src/lib/native-map/world-source-proof.ts";

async function fixture(options: { maxFiles?: number; maxWorlds?: number; leaseMs?: number } = {}) {
  const temporary = await mkdtemp(path.join(tmpdir(), "bc-source-proof-")), root = await realpath(temporary);
  const directory = path.join(root, "void", "region"); await mkdir(directory, { recursive: true });
  let now = 1000;
  const cache = new WorldSourceProofCache({ sourceRoot: root, now: () => now, refreshMs: 10, idleMs: 1, ...options });
  return { root, directory, cache, advance: (ms: number) => now += ms, write: (name: string, body = "deliberately not valid compressed NBT") => writeFile(path.join(directory, name), body),
    cleanup: async () => { await cache.close(); assert.equal(path.dirname(temporary), tmpdir()); assert.match(path.basename(temporary), /^bc-source-proof-/); await rm(temporary, { recursive: true }); } };
}
const pause = () => new Promise(resolve => setTimeout(resolve, 2));
async function until(cache: WorldSourceProofCache, directory: string, predicate: (value: WorldSourceProofResult) => boolean) {
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) { const value = await cache.get(directory); if (predicate(value)) return value; await pause(); }
  throw new Error("Source proof did not reach expected bounded state");
}
async function ready(cache: WorldSourceProofCache, directory: string, changedFrom?: string): Promise<WorldSourceProof> {
  const result = await until(cache, directory, value => value.status === "ready" && (!changedFrom || value.proof.sourceRevision !== changedFrom));
  assert.equal(result.status, "ready"); return result.proof;
}

test("stat-only complete source lease includes region bounds and external-file metadata without decoding bytes", async () => {
  const h = await fixture();
  try {
    await h.write("r.-2.3.mca"); await h.write("r.4.-1.mca"); await h.write("c.12.4.mcc");
    assert.equal((await h.cache.get(h.directory)).status, "pending");
    const proof = await ready(h.cache, h.directory);
    assert.equal(h.cache.matches(h.directory, proof.sourceRevision), true);
    assert.equal(h.cache.matches(h.directory, "f".repeat(64)), false);
    assert.match(proof.sourceRevision, /^[a-f0-9]{64}$/); assert.equal(proof.checkedAt, 1000); assert.equal(proof.expiresAt, 91000);
    assert.deepEqual(proof.regionBounds, { minX: -64, maxX: 159, minZ: -32, maxZ: 127 }); assert.equal(proof.fileCount, 3);
    const same = await Promise.all(Array.from({ length: 16 }, () => h.cache.get(h.directory)));
    assert.ok(same.every(value => value.status === "ready" && value.proof.sourceRevision === proof.sourceRevision));
    h.advance(20); const checking = await h.cache.get(h.directory);
    assert.equal(checking.status, "ready"); assert.equal(checking.proof.rechecking, true); assert.equal(checking.proof.expiresAt, proof.expiresAt, "Starting a check cannot extend the old lease");
    const refreshed = await until(h.cache, h.directory, value => value.status === "ready" && !value.proof.rechecking);
    assert.equal(refreshed.status, "ready"); assert.equal(refreshed.proof.checkedAt, 1020); assert.equal(refreshed.proof.sourceRevision, proof.sourceRevision);
  } finally { await h.cleanup(); }
});

test("MCA and external MCC mutations, additions and deletions change the revision and verified bounds", async () => {
  const h = await fixture();
  try {
    await h.write("r.0.0.mca"); let proof = await ready(h.cache, h.directory);
    await h.write("c.0.0.mcc", "external-one"); h.advance(20); let next = await ready(h.cache, h.directory, proof.sourceRevision);
    assert.equal(next.fileCount, 2); assert.deepEqual(next.regionBounds, proof.regionBounds); proof = next;
    await h.write("c.0.0.mcc", "external-two-and-a-longer-length"); h.advance(20); next = await ready(h.cache, h.directory, proof.sourceRevision); proof = next;
    await h.write("r.-3.1.mca"); h.advance(20); next = await ready(h.cache, h.directory, proof.sourceRevision);
    assert.deepEqual(next.regionBounds, { minX: -96, maxX: 31, minZ: 0, maxZ: 63 }); proof = next;
    await rename(path.join(h.directory, "r.-3.1.mca"), path.join(h.directory, "ignored.backup")); h.advance(20);
    next = await ready(h.cache, h.directory, proof.sourceRevision); assert.deepEqual(next.regionBounds, { minX: 0, maxX: 31, minZ: 0, maxZ: 31 });
  } finally { await h.cleanup(); }
});

test("expired or failed source proofs never extend old pixels and recover with a fresh revision", async () => {
  const h = await fixture({ maxFiles: 1, leaseMs: 30 });
  try {
    await h.write("r.0.0.mca"); const proof = await ready(h.cache, h.directory);
    h.advance(31); assert.equal(h.cache.matches(h.directory, proof.sourceRevision), false); assert.notEqual((await h.cache.get(h.directory)).status, "ready");
    const recovered = await ready(h.cache, h.directory, proof.sourceRevision);
    await h.write("c.0.0.mcc"); h.advance(20);
    const failed = await until(h.cache, h.directory, value => value.status === "unavailable"); assert.equal(failed.status, "unavailable");
    await rename(path.join(h.directory, "c.0.0.mcc"), path.join(h.directory, "ignored.backup")); h.advance(1001);
    const repaired = await ready(h.cache, h.directory, recovered.sourceRevision); assert.equal(repaired.fileCount, 1);
  } finally { await h.cleanup(); }
});

test("empty directories have null bounds, world-border regions are clamped, and invalid coordinates fail closed", async () => {
  const h = await fixture();
  try {
    const empty = await ready(h.cache, h.directory); assert.equal(empty.regionBounds, null); assert.equal(empty.fileCount, 0);
    await h.write("r.-58594.58593.mca"); h.advance(20);
    const edge = await ready(h.cache, h.directory, empty.sourceRevision);
    assert.deepEqual(edge.regionBounds, { minX: -1875000, maxX: -1874977, minZ: 1874976, maxZ: 1875000 });
    await h.write("r.58594.0.mca"); h.advance(20);
    assert.equal((await until(h.cache, h.directory, value => value.status === "unavailable")).status, "unavailable");
  } finally { await h.cleanup(); }
});

test("world cache eviction and compiler restart cannot resurrect an old lease epoch", async () => {
  const h = await fixture({ maxWorlds: 1 });
  const other = path.join(h.root, "other", "region"); await mkdir(other, { recursive: true });
  try {
    const original = await ready(h.cache, h.directory); await ready(h.cache, other);
    const returned = await ready(h.cache, h.directory); assert.notEqual(returned.sourceRevision, original.sourceRevision);
    const restarted = new WorldSourceProofCache({ sourceRoot: h.root, idleMs: 1 });
    try { assert.notEqual((await ready(restarted, h.directory)).sourceRevision, returned.sourceRevision); } finally { await restarted.close(); }
  } finally { await h.cleanup(); }
});

test("noncanonical and linked source directories are rejected before any lease", async () => {
  const h = await fixture();
  try {
    await assert.rejects(h.cache.get(path.join(h.root, "unapproved")));
    await assert.rejects(h.cache.get(h.directory + path.sep + ".."));
    const linked = path.join(h.root, "linked", "region"); await mkdir(path.dirname(linked));
    await symlink(h.directory, linked, process.platform === "win32" ? "junction" : "dir");
    await assert.rejects(h.cache.get(linked), /Noncanonical/);
  } finally { await h.cleanup(); }
});
