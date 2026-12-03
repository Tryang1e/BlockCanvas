import test from "node:test";
import assert from "node:assert/strict";
import { MapViewSession } from "../../src/lib/native-map/view-session.ts";

function storage() {
  const data = new Map<string, string>();
  return { data, get length() { return data.size; }, key(i: number) { return [...data.keys()][i] ?? null; },
    getItem(k: string) { return data.get(k) ?? null; }, setItem(k: string, v: string) { data.set(k, v); },
    removeItem(k: string) { data.delete(k); }, clear() { data.clear(); } };
}
const view = { world: "void", x: 1535.5, y: 64, z: 759.5, zoom: -8, yaw: 45, pitch: 55, map: "isometric" as const, players: true, lighting: "day" as const };
const scope = "a".repeat(64), initial = { world: "void", x: 100, z: 200 };

test("reload restores the last viewport only for the same authorized viewer, world and entry link", () => {
  const store = storage();
  new MapViewSession(scope, "void", initial, store).write(view, true);
  assert.deepEqual(new MapViewSession(scope, "void", initial, store).read("void"), view);
  assert.deepEqual(new MapViewSession(scope, "void", initial, store).read("void", "back_forward"), view);
  assert.equal(new MapViewSession(scope, "void", initial, store).read("void", "navigate"), undefined, "Opening a shared link must respect that link's coordinates");
  assert.equal(new MapViewSession("b".repeat(64), "void", initial, store).read("void"), undefined);
  assert.equal(new MapViewSession(undefined, "void", initial, store).read("void"), undefined);
  assert.equal(new MapViewSession(scope, "void", { ...initial, x: 999 }, store).read("void"), undefined);
  assert.equal(new MapViewSession(scope, "void", initial, store).read("removed"), undefined);
});

test("camera cache is bounded and cannot restore malformed or oversized storage", () => {
  const store = storage();
  for (let i = 0; i < 12; i++) new MapViewSession(scope, "void", { i }, store).write(view, true);
  assert.equal(JSON.parse([...store.data.values()][0]).length, 8);
  store.setItem("blockcanvas-map-view-v1", "x".repeat(16_385));
  assert.equal(new MapViewSession(scope, "void", initial, store).read("void"), undefined);
  store.clear();
  const session = new MapViewSession(scope, "void", initial, store);
  session.write({ ...view, x: Infinity }, true);
  assert.equal(store.length, 0);
  store.setItem("blockcanvas-map-view-v1", '{bad');
  assert.equal(session.read("void"), undefined);
});

test("storage failures do not prevent map loading and pagehide flush bypasses the write throttle", () => {
  const store = storage(), session = new MapViewSession(scope, "void", initial, store);
  session.write(view, false, 2000);
  session.write({ ...view, yaw: 90 }, false, 2100);
  assert.equal(session.read("void")?.yaw, 45);
  session.write({ ...view, yaw: 90 }, true, 2100);
  assert.equal(session.read("void")?.yaw, 90);
  store.setItem = () => { throw new Error("Quota exceeded"); };
  assert.doesNotThrow(() => session.write(view, true));
  store.getItem = () => { throw new Error("Storage disabled"); };
  assert.equal(session.read("void"), undefined);
});
