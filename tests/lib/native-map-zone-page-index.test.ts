import test from "node:test";
import assert from "node:assert/strict";
import { ZonePageIndex } from "../../src/lib/native-map/zone-page-index.ts";
import type { BuiltZonePage } from "../../src/lib/native-map/zone-worker-runtime.ts";

const page = (revision: string, compressed = false): BuiltZonePage => ({ revision, slots: [0],
  identity: { bytes: 4096, hash: "a".repeat(64) }, gzip: { bytes: 128, hash: "b".repeat(64) }, br: { bytes: 96, hash: "c".repeat(64) },
  ...(compressed ? { storage: "compressed" } : {}) });

test("page accounting retains the union of shared raw and compressed world references", () => {
  const index = new ZonePageIndex(), raw = page("1"), compressed = page("1", true);
  index.add([raw]); index.add([compressed]); index.add([raw]);
  assert.equal(index.size, 1); assert.equal(index.bytes, 4096 + 128 + 96);
  assert.equal(index.get("1")?.references, 3); assert.equal(index.get("1")?.identityReferences, 2);
  index.remove([raw]); assert.equal(index.bytes, 4320);
  index.remove([raw]); assert.equal(index.bytes, 224); assert.equal(index.get("1")?.identityReferences, 0);
  index.remove([compressed]); assert.equal(index.bytes, 0); assert.equal(index.size, 0);
});

test("incremental quota accounting matches a full reference census through replacements and migration", () => {
  const index = new ZonePageIndex(), records = new Map<number, BuiltZonePage[]>();
  for (let turn = 0; turn < 1024; turn++) {
    const slot = turn * 17 % 73, previous = records.get(slot);
    if (previous) index.remove(previous);
    if (turn % 7 === 0) records.delete(slot);
    else {
      const pages = [page(String(turn % 31), turn % 3 !== 0), page(String(50 + turn % 13), turn % 5 !== 0)];
      records.set(slot, pages); index.add(pages);
    }
    const census = new Map<string, { count: number; raw: number }>();
    for (const pages of records.values()) for (const value of pages) {
      const entry = census.get(value.revision) || { count: 0, raw: 0 };
      entry.count++; if (value.storage !== "compressed") entry.raw++; census.set(value.revision, entry);
    }
    assert.equal(index.size, census.size);
    assert.equal(index.bytes, [...census.values()].reduce((bytes, entry) => bytes + 224 + (entry.raw ? 4096 : 0), 0));
    for (const [revision, entry] of census) {
      assert.equal(index.get(revision)?.references, entry.count); assert.equal(index.get(revision)?.identityReferences, entry.raw);
    }
  }
  index.clear(); assert.equal(index.size, 0); assert.equal(index.bytes, 0); assert.equal(index.has("1"), false);
  index.add([page("1", true)]); assert.equal(index.bytes, 224);
});
