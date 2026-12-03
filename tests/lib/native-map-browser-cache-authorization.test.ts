import test from "node:test";
import assert from "node:assert/strict";
import { purgeRemovedMapWorlds } from "../../src/lib/native-map/browser-cache-authorization.ts";

const scope = "a".repeat(64), otherScope = "b".repeat(64);
const catalog = (names: string[], cacheScope: string | undefined = scope) => ({ cacheScope, worlds: names.map(name => ({ name })) });

function recorder() {
  const calls: [string, string][] = [];
  let opened = 0, closed = 0;
  return { calls, get opened() { return opened; }, get closed() { return closed; },
    factory: () => { opened++; return { async deleteWorld(scope: string, world: string) { calls.push([scope, world]); }, close() { closed++; } }; } };
}

test("a replacement catalog purges only removed worlds in the previously authorized scope", async () => {
  const cache = recorder();
  await purgeRemovedMapWorlds(catalog(["void", "deleted", "deleted", "plotworld"]), catalog(["void", "plotworld", "new"]), cache.factory);
  assert.deepEqual(cache.calls, [[scope, "deleted"]]);
  assert.equal(cache.opened, 1); assert.equal(cache.closed, 1);
});

test("scope changes and explicit denial purge every prior world without touching the new viewer", async () => {
  for (const next of [null, catalog(["void"], otherScope), { worlds: [{ name: "void" }] }, catalog([])]) {
    const cache = recorder();
    await purgeRemovedMapWorlds(catalog(["void", "plotworld"]), next, cache.factory);
    assert.deepEqual(cache.calls, [[scope, "void"], [scope, "plotworld"]]);
    assert.equal(cache.closed, 1);
  }
});

test("initial, unchanged, and invalid prior authority require no cache connection", async () => {
  const cache = recorder();
  await purgeRemovedMapWorlds(null, catalog(["void"]), cache.factory);
  await purgeRemovedMapWorlds(catalog(["void"]), catalog(["void", "new"]), cache.factory);
  await purgeRemovedMapWorlds(catalog(["void"], "invalid"), null, cache.factory);
  await purgeRemovedMapWorlds({ worlds: [{ name: "void" }] }, null, cache.factory);
  assert.equal(cache.opened, 0);
});

test("world removals are sequential and isolated from a catalog mutated while deletion is pending", async () => {
  const previous = catalog(["void", "removed"]), next = catalog([]), calls: string[] = [];
  let release: (() => void) | undefined, active = 0, maximumActive = 0, closed = false;
  const completion = purgeRemovedMapWorlds(previous, next, () => ({
    async deleteWorld(actualScope, world) {
      assert.equal(actualScope, scope); calls.push(world); maximumActive = Math.max(maximumActive, ++active);
      if (calls.length === 1) await new Promise<void>(resolve => { release = resolve; });
      active--;
    }, close() { closed = true; },
  }));
  assert.deepEqual(calls, ["void"]); assert.equal(closed, false);
  previous.cacheScope = otherScope; previous.worlds.push({ name: "unrelated" }); next.worlds.push({ name: "removed" });
  release!(); await completion;
  assert.deepEqual(calls, ["void", "removed"]); assert.equal(maximumActive, 1); assert.equal(closed, true);
});

test("storage failures still attempt remaining removals and close without rejecting permission updates", async () => {
  const calls: string[] = []; let closed = false;
  await assert.doesNotReject(purgeRemovedMapWorlds(catalog(["void", "removed"]), null, () => ({
    async deleteWorld(_scope, world) { calls.push(world); if (world === "void") throw new Error("storage unavailable"); },
    close() { closed = true; throw new Error("already closed"); },
  })));
  assert.deepEqual(calls, ["void", "removed"]); assert.equal(closed, true);
  await assert.doesNotReject(purgeRemovedMapWorlds(catalog(["void"]), null, () => { throw new Error("storage unavailable"); }));
});
