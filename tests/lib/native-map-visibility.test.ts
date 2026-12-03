import test from "node:test";
import assert from "node:assert/strict";
import { mapExplorerVisibility, type MapSnapshot, type MapExplorerWorld } from "../../src/lib/map-explorer.ts";

const world = (name: string, title = name): MapExplorerWorld => ({ name, title, maps: [], center: { x: 0, y: 64, z: 0 } });
const player = (name: string, world: string) => ({ name, account: name, world, x: 0, y: 64, z: 0 });
const snapshot = (worlds: MapExplorerWorld[], players = [player("visitor", "active"), player("departed", "archived")]): MapSnapshot => ({ worlds, players, updatedAt: 1, playersAvailable: true });

test("a new catalog immediately hides removed worlds, players and bookmarks despite a stale renderer selection", () => {
  const places = [{ id: "a", world: "active" }, { id: "b", world: "archived" }, { id: "c", world: "deleted" }];
  const oldCatalog = snapshot([world("active"), world("archived"), world("deleted")]);
  assert.equal(mapExplorerVisibility(oldCatalog, "archived", places).currentWorld?.name, "archived");
  const visible = mapExplorerVisibility(snapshot([world("active")]), "archived", places);
  assert.deepEqual(visible.worlds.map(item => item.name), ["active"]);
  assert.equal(visible.currentWorld, undefined);
  assert.deepEqual(visible.players.map(item => item.name), ["visitor"]);
  assert.deepEqual(visible.places.map(item => item.id), ["a"]);
  // Filtering is display-only: users retain bookmarks when an archived world is restored.
  assert.deepEqual(places.map(item => item.id), ["a", "b", "c"]);
  const restored = mapExplorerVisibility(oldCatalog, "archived", places);
  assert.deepEqual(restored.places.map(item => item.id), ["a", "b", "c"]);
});

test("missing or empty authorization snapshots expose no stale map UI entries", () => {
  const places = [{ world: "archived" }];
  for (const catalog of [null, snapshot([])]) {
    assert.deepEqual(mapExplorerVisibility(catalog, "archived", places), { worlds: [], players: [], places: [], currentWorld: undefined });
  }
});

test("latest catalog metadata and player locations replace older renderer metadata", () => {
  const active = world("active", "Renamed map");
  const catalog = snapshot([active], [player("visitor", "active"), player("hidden", "removed")]);
  const visible = mapExplorerVisibility(catalog, "active", [{ world: "active", label: "home" }]);
  assert.equal(visible.currentWorld, active);
  assert.equal(visible.currentWorld.title, "Renamed map");
  assert.deepEqual(visible.players, [catalog.players[0]]);
  assert.equal(visible.places[0].label, "home");
});
