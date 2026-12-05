import test from "node:test";
import assert from "node:assert/strict";
import { MAX_SAVED_WORLDS, SAVED_VIEWS_KEY, SavedViews, type SavedView } from "../../src/lib/map-tiles/client/saved-views.ts";

/** localStorage as far as SavedViews uses it, recording what was written. */
function memoryStorage(initial: Record<string, string> = {}) {
  const items = new Map(Object.entries(initial));
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => { items.set(key, String(value)); },
  };
}
const view = (x: number, extra: Partial<SavedView> = {}): SavedView => ({ x, z: -x, scale: 2, rotation: 1, yaw: 90, pitch: 30, ...extra });

test("a world's view is kept, and comes back from storage on the next visit once persisted", () => {
  const storage = memoryStorage();
  const page = new SavedViews(storage);
  assert.equal(page.get("w_a"), null);
  page.set("w_a", view(10, { rotation: 0, yaw: 37.5, pitch: 55 }));
  assert.deepEqual(page.get("w_a"), view(10, { rotation: 0, yaw: 37.5, pitch: 55 }));
  assert.equal(storage.items.size, 0, "written only when persisted");
  page.persist();
  assert.deepEqual(new SavedViews(storage).get("w_a"), view(10, { rotation: 0, yaw: 37.5, pitch: 55 }));
});

test("only the most recently left worlds are kept", () => {
  const storage = memoryStorage();
  const page = new SavedViews(storage);
  for (let i = 0; i < MAX_SAVED_WORLDS; i++) page.set(`w_${i}`, view(i));
  page.set("w_0", view(100)); // left again: now the most recent
  page.set("w_new", view(200));
  page.persist();
  const next = new SavedViews(storage);
  assert.equal(next.get("w_1"), null, "the oldest went");
  assert.deepEqual(next.get("w_0"), view(100));
  assert.deepEqual(next.get("w_new"), view(200));
  assert.equal(Object.keys(JSON.parse(storage.items.get(SAVED_VIEWS_KEY)!).views).length, MAX_SAVED_WORLDS);
});

test("what storage holds is checked: unreadable text and broken entries are left out", () => {
  const good = view(5);
  const stored = {
    views: {
      w_good: good,
      w_nan: { ...good, x: "12" },
      w_rotation: { ...good, rotation: 5 },
      w_scale: { ...good, scale: 0 },
      w_missing: { x: 1, z: 2 },
      "../w_bad": good,
    },
    plotWorld: "plot_500",
  };
  const page = new SavedViews(memoryStorage({ [SAVED_VIEWS_KEY]: JSON.stringify(stored) }));
  assert.deepEqual(page.get("w_good"), good);
  for (const name of ["w_nan", "w_rotation", "w_scale", "w_missing", "../w_bad"]) assert.equal(page.get(name), null, name);
  assert.equal(page.plotWorld, "plot_500");
  for (const text of ["{", "null", "[]", JSON.stringify({ views: [good], plotWorld: "../x" })]) {
    const broken = new SavedViews(memoryStorage({ [SAVED_VIEWS_KEY]: text }));
    assert.equal(broken.get("0"), null, text);
    assert.equal(broken.plotWorld, null, text);
  }
});

test("without storage (blocked, full, or not a browser) views are kept for the page only", () => {
  const throwing = { getItem: () => { throw new Error("SecurityError"); }, setItem: () => { throw new Error("QuotaExceededError"); } };
  for (const storage of [throwing, null]) {
    const page = new SavedViews(storage);
    page.set("w_a", view(1));
    page.plotWorld = "plot_300";
    assert.doesNotThrow(() => page.persist());
    assert.deepEqual(page.get("w_a"), view(1));
    assert.equal(page.plotWorld, "plot_300");
  }
});

test("the plot map's hand-picked world is kept with the views; a name that is not a world is not", () => {
  const storage = memoryStorage();
  const page = new SavedViews(storage);
  assert.equal(page.plotWorld, null);
  page.plotWorld = "plot_1000";
  page.persist();
  assert.equal(new SavedViews(storage).plotWorld, "plot_1000");
  page.plotWorld = "bad name";
  assert.equal(page.plotWorld, null);
  page.plotWorld = null;
  page.persist();
  assert.equal(new SavedViews(storage).plotWorld, null);
});
