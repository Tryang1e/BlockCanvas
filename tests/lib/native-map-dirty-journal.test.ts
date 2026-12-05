import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { MapDirtyJournal } from "../../src/lib/native-map/dirty-journal.ts";
import { parseMapDirtySnapshot, type MapDirtySnapshot } from "../../src/lib/native-map/dirty-chunks.ts";

const snapshot = (sequence = 1): MapDirtySnapshot => ({ server_id: "main", epoch: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", startedAt: 1000, sequence, sentAt: 2000,
  changes: [{ world: "void", x: 1, z: -1, revision: sequence, changedAt: 1500, reason: "block" }], overflow: false });
async function fixture(t: { after(fn: () => Promise<void>): void }) {
  const dir = await mkdtemp(path.join(tmpdir(), "bc-dirty-"));
  t.after(async () => { assert.equal(path.dirname(dir), tmpdir()); assert.match(path.basename(dir), /^bc-dirty-/); await rm(dir, { recursive: true }); });
  return path.join(dir, "journal.json");
}
test("dirty parser bounds plugin input and never accepts arbitrary source paths", () => {
  assert.ok(parseMapDirtySnapshot(snapshot(), 2000));
  for (const bad of [{ ...snapshot(), changes: [...snapshot().changes, ...snapshot().changes] }, { ...snapshot(), changes: [{ ...snapshot().changes[0], world: "../private" }] },
    { ...snapshot(), changes: [{ ...snapshot().changes[0], x: 1_875_001 }] }, { ...snapshot(), sequence: Number.MAX_SAFE_INTEGER + 1 }, { ...snapshot(), startedAt: 3000 }]) assert.equal(parseMapDirtySnapshot(bad, 2000), null);
});
test("dirty journal acknowledges only durable exact duplicates and rejects replay/conflicts across restarts", async t => {
  const file = await fixture(t), first = new MapDirtyJournal(file, () => 2000);
  assert.deepEqual(await first.accept(snapshot()), { accepted: true, duplicate: false });
  await first.close();
  const second = new MapDirtyJournal(file, () => 2000);
  assert.deepEqual(await second.accept(snapshot()), { accepted: true, duplicate: true });
  await assert.rejects(second.accept({ ...snapshot(), overflow: true }), { code: "DIRTY_CONFLICT" });
  await second.accept(snapshot(2)); await assert.rejects(second.accept(snapshot(1)), { code: "DIRTY_CONFLICT" });
  await second.accept({ ...snapshot(), startedAt: 1900, epoch: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb" });
  await assert.rejects(second.accept(snapshot(3)), { code: "DIRTY_CONFLICT" }); await second.close();
});
test("pre-save hints are delayed, coalesced, retried after save and do bounded work", async t => {
  const file = await fixture(t); let now = 2000, calls = 0, overflow = 0;
  const journal = new MapDirtyJournal(file, () => now);
  await journal.accept({ ...snapshot(), overflow: true });
  const tick = () => journal.tick(() => { calls++; return true; }, () => overflow++);
  await tick(); assert.equal(calls, 0); assert.equal(overflow, 1);
  now = 4000; await tick(); assert.equal(calls, 1); assert.equal(journal.pending, 1);
  now = 33_999; await tick(); assert.equal(calls, 1);
  now = 34_000; await tick(); assert.equal(calls, 2);
  now = 154_000; await tick(); assert.equal(calls, 3); assert.equal(journal.pending, 0);
  await journal.close();
});
test("dirty overflow is durable and bounded instead of accumulating unlimited chunk work", async t => {
  const file = await fixture(t), journal = new MapDirtyJournal(file, () => 2000);
  for (let seq = 1; seq <= 17; seq++) await journal.accept({ ...snapshot(seq), changes: Array.from({ length: 256 }, (_, i) => ({ ...snapshot().changes[0], x: (seq - 1) * 256 + i })) });
  assert.equal(journal.pending, 4096);
  const disk = JSON.parse(await readFile(file, "utf8")); assert.equal(disk.pending.length, 4096); assert.equal(disk.overflow, true);
  await journal.close();
});
